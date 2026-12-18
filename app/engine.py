"""Local offline crowd counting, ROI density, heatmap, gate-line flow, and 10-min trend engine.

Compliance guardrails:
- 100% local offline inference (zero external API or cloud calls).
- Zero face detection, zero face recognition, zero ReID/identity extraction.
- All risk classifications are strictly advisory hints pending human review.
"""
from __future__ import annotations

import base64
import io
import math
import os
import time
import uuid
from collections import OrderedDict
from dataclasses import dataclass
from pathlib import Path
from typing import Any

# Force offline mode for Ultralytics / PyTorch Hub
os.environ.setdefault("ULTRALYTICS_OFFLINE", "1")
os.environ.setdefault("YOLO_OFFLINE", "1")

import cv2
import numpy as np
import torch
import torch.nn as nn
from PIL import Image
from scipy.ndimage import gaussian_filter, maximum_filter
from scipy.optimize import linear_sum_assignment
from torchvision import transforms
from ultralytics import YOLO

BASE_DIR = Path(__file__).resolve().parent.parent
MODELS_DIR = BASE_DIR / "models"

ADVISORY_DISCLAIMER = (
    "本结果仅为 AI 辅助风险提示，须经值守人员人工复核；系统不做自动定性、不做自动处置，且不做任何人像/身份识别。"
)


def detect_device() -> torch.device:
    if torch.cuda.is_available():
        return torch.device("cuda")
    if torch.backends.mps.is_available():
        return torch.device("mps")
    return torch.device("cpu")


class DMCountVGG(nn.Module):
    """VGG-19 density regression backbone from DM-Count (NeurIPS 2020)."""

    def __init__(self) -> None:
        super().__init__()
        cfg = [
            64, 64, "M",
            128, 128, "M",
            256, 256, 256, 256, "M",
            512, 512, 512, 512, "M",
            512, 512, 512, 512,
        ]
        layers: list[nn.Module] = []
        in_c = 3
        for v in cfg:
            if v == "M":
                layers.append(nn.MaxPool2d(kernel_size=2, stride=2))
            else:
                layers.append(nn.Conv2d(in_c, v, kernel_size=3, padding=1))
                layers.append(nn.ReLU(inplace=True))
                in_c = v
        self.features = nn.Sequential(*layers)
        self.reg_layer = nn.Sequential(
            nn.Conv2d(512, 256, kernel_size=3, padding=1),
            nn.ReLU(inplace=True),
            nn.Conv2d(256, 128, kernel_size=3, padding=1),
            nn.ReLU(inplace=True),
        )
        self.density_layer = nn.Sequential(nn.Conv2d(128, 1, 1), nn.ReLU())

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        x = self.features(x)
        x = nn.functional.interpolate(x, scale_factor=2, mode="bilinear", align_corners=True)
        x = self.reg_layer(x)
        return self.density_layer(x)


MODEL_REGISTRY = {
    "dm_qnrf": {
        "name": "DM-Count (UCF-QNRF 通用多尺度)",
        "file": "DM-Count_QNRF.pth",
        "license": "MIT (LWCC) / Academic Research (DM-Count)",
        "desc": "跨场景泛化最强，兼顾街区、通道与高密聚集（默认推荐）",
    },
    "dm_shb": {
        "name": "DM-Count (ShanghaiTech-B 街景专精)",
        "file": "DM-Count_SHB.pth",
        "license": "MIT (LWCC) / Academic Research (DM-Count)",
        "desc": "室外步行街/广场街景精度最高（实测 MAPE 6.28%）",
    },
    "dm_sha": {
        "name": "DM-Count (ShanghaiTech-A 极密人群)",
        "file": "DM-Count_SHA.pth",
        "license": "MIT (LWCC) / Academic Research (DM-Count)",
        "desc": "适用于大型活动、跨年/节假日极高密度集会场景",
    },
}

DEFAULT_THRESHOLDS = {
    "blue": 0.3,
    "yellow": 1.0,
    "orange": 2.0,
    "red": 3.0,
}

DEFAULT_COUNT_THRESHOLDS = {
    "blue": 15.0,
    "yellow": 60.0,
    "orange": 140.0,
    "red": 220.0,
}

ALERT_META = {
    "normal": {"code": "normal", "label": "常态低密", "color": "#10b981", "rank": 0, "hint": "人群分布稀疏，维持常规巡检即可（人工复核）"},
    "blue": {"code": "blue", "label": "蓝色预警 · 关注提示", "color": "#3b82f6", "rank": 1, "hint": "客流开始聚集，建议值守人员关注重点点位变化（待人工复核）"},
    "yellow": {"code": "yellow", "label": "黄色预警 · 一般风险提示", "color": "#eab308", "rank": 2, "hint": "区域密度上升，提示人工核查出入口通行效率并准备引导（待人工复核）"},
    "orange": {"code": "orange", "label": "橙色预警 · 较高风险提示", "color": "#f97316", "rank": 3, "hint": "区域明显拥挤，提示值守人员复核现场并评估单向导流预案（待人工复核）"},
    "red": {"code": "red", "label": "红色预警 · 极高风险提示", "color": "#ef4444", "rank": 4, "hint": "局部密度逼近或超出安全阈值，请立即人工复核现场态势（待人工复核）"},
}


def classify_alert(value: float, thresholds: dict[str, float]) -> dict[str, Any]:
    """Classify numeric density or count into 4-level (blue/yellow/orange/red) advisory alert."""
    b = float(thresholds.get("blue", 0.3))
    y = float(thresholds.get("yellow", 1.0))
    o = float(thresholds.get("orange", 2.0))
    r = float(thresholds.get("red", 3.0))

    if value >= r:
        meta = ALERT_META["red"]
    elif value >= o:
        meta = ALERT_META["orange"]
    elif value >= y:
        meta = ALERT_META["yellow"]
    elif value >= b:
        meta = ALERT_META["blue"]
    else:
        meta = ALERT_META["blue"] if b <= 0 else ALERT_META["normal"]
    return {
        **meta,
        "value": round(float(value), 2),
        "is_advisory_only": True,
        "requires_human_review": True,
    }


def _side_of_line(px: float, py: float, p1: list[float], p2: list[float]) -> float:
    """Signed cross product indicating which side of directed segment p1->p2 point (px, py) lies on."""
    return (p2[0] - p1[0]) * (py - p1[1]) - (p2[1] - p1[1]) * (px - p1[0])


def _point_to_segment_dist(px: float, py: float, p1: list[float], p2: list[float]) -> tuple[float, float]:
    """Return (perpendicular distance, projection t along segment)."""
    vx, vy = p2[0] - p1[0], p2[1] - p1[1]
    wx, wy = px - p1[0], py - p1[1]
    seg_len_sq = vx * vx + vy * vy
    if seg_len_sq < 1e-9:
        return math.hypot(wx, wy), 0.0
    t = max(0.0, min(1.0, (wx * vx + wy * vy) / seg_len_sq))
    proj_x, proj_y = p1[0] + t * vx, p1[1] + t * vy
    return math.hypot(px - proj_x, py - proj_y), t


def _segments_intersect(a1: list[float], a2: list[float], b1: list[float], b2: list[float]) -> bool:
    """Return True if segment a1-a2 properly intersects segment b1-b2."""
    def ccw(p, q, r):
        return (r[1] - p[1]) * (q[0] - p[0]) > (q[1] - p[1]) * (r[0] - p[0])
    return (ccw(a1, b1, b2) != ccw(a2, b1, b2)) and (ccw(a1, a2, b1) != ccw(a1, a2, b2))


def _in_direction_sign(p1: list[float], p2: list[float], in_side: str) -> float:
    """Return the sign (+1 or -1) of _side_of_line corresponding to the 'in' side."""
    mx, my = (p1[0] + p2[0]) * 0.5, (p1[1] + p2[1]) * 0.5
    offsets = {
        "up": (0.0, -0.05),
        "down": (0.0, 0.05),
        "left": (-0.05, 0.0),
        "right": (0.05, 0.0),
    }
    dx, dy = offsets.get(in_side, (0.0, -0.05))
    s = _side_of_line(mx + dx, my + dy, p1, p2)
    return 1.0 if s >= 0 else -1.0


def evaluate_gates(
    gates: list[dict[str, Any]],
    curr_points: list[list[float]],
    prev_points: list[list[float]] | None,
) -> list[dict[str, Any]]:
    """Count anonymous gate-line crossings between consecutive frames + single-frame buffer counts.

    Uses pure 2D Euclidean Hungarian assignment (zero biometric/ReID features).
    """
    matched_pairs: list[tuple[list[float], list[float]]] = []
    has_prev = bool(prev_points) and len(prev_points) > 0 and len(curr_points) > 0

    if has_prev and prev_points is not None:
        p_arr = np.array(prev_points, dtype=np.float32)
        c_arr = np.array(curr_points, dtype=np.float32)
        dist_mat = np.linalg.norm(p_arr[:, None, :] - c_arr[None, :, :], axis=2)
        row_ind, col_ind = linear_sum_assignment(dist_mat)
        for r, c in zip(row_ind, col_ind):
            if dist_mat[r, c] <= 0.18:  # max normalized displacement between consecutive frames
                matched_pairs.append((prev_points[r], curr_points[c]))

    results = []
    for g in gates:
        p1 = g.get("p1", [0.2, 0.6])
        p2 = g.get("p2", [0.8, 0.6])
        in_side = g.get("in_side", "up")
        in_sign = _in_direction_sign(p1, p2, in_side)

        in_cross = 0
        out_cross = 0
        if has_prev:
            for prev_pt, curr_pt in matched_pairs:
                if _segments_intersect(prev_pt, curr_pt, p1, p2):
                    s_curr = _side_of_line(curr_pt[0], curr_pt[1], p1, p2)
                    if s_curr * in_sign > 0:
                        in_cross += 1
                    else:
                        out_cross += 1

        # Single-frame buffer count around the gate line (within 0.08 normalized distance)
        buf_in = 0
        buf_out = 0
        for pt in curr_points:
            d, t = _point_to_segment_dist(pt[0], pt[1], p1, p2)
            if d <= 0.09 and 0.0 <= t <= 1.0:
                s = _side_of_line(pt[0], pt[1], p1, p2)
                if s * in_sign > 0:
                    buf_in += 1
                else:
                    buf_out += 1

        results.append({
            "id": g.get("id", "g1"),
            "name": g.get("name", "出入口检测线"),
            "p1": p1,
            "p2": p2,
            "in_side": in_side,
            "mode": "cross_frame" if has_prev else "single_frame_buffer",
            "in_count": in_cross,
            "out_count": out_cross,
            "net_flow": in_cross - out_cross,
            "buffer_in_side": buf_in,
            "buffer_out_side": buf_out,
            "buffer_total": buf_in + buf_out,
        })
    return results


def forecast_10min(
    history: list[dict[str, Any]],
    current_count: float,
    total_area_m2: float,
    thresholds: dict[str, float],
    metric_mode: str = "density",
    gate_net_flow: int = 0,
) -> dict[str, Any]:
    """Predict crowd count & density for the next 10 minutes (+2, +4, +6, +8, +10 min)."""
    area = max(float(total_area_m2), 1.0)
    horizons = [2, 4, 6, 8, 10]

    # Build clean time series [(t_min, count), ...]
    pts: list[tuple[float, float]] = []
    for item in history or []:
        if "t_min" in item and "count" in item:
            pts.append((float(item["t_min"]), float(item["count"])))

    # Avoid projecting second-scale detection noise across ten minutes.
    short_clip = len(pts) >= 2 and 0 < pts[-1][0] - pts[0][0] < 1
    if len(pts) >= 2 and not short_clip:
        mode = "timeseries_fit"
        xs = np.array([p[0] for p in pts], dtype=np.float64)
        ys = np.array([p[1] for p in pts], dtype=np.float64)
        # Exponentially higher weight on recent frames
        weights = np.exp(np.linspace(-1.0, 0.0, len(xs)))
        if np.ptp(xs) < 1e-6:
            xs = np.arange(len(xs), dtype=np.float64) * 2.0
        # Weighted linear slope (people per minute)
        x_mean = np.average(xs, weights=weights)
        y_mean = np.average(ys, weights=weights)
        denom = float(np.sum(weights * (xs - x_mean) ** 2))
        slope = float(np.sum(weights * (xs - x_mean) * (ys - y_mean)) / denom) if denom > 1e-6 else 0.0
        # Blend lightly with recent gate net flow if available
        if gate_net_flow != 0:
            slope = 0.8 * slope + 0.2 * (gate_net_flow * 0.5)
        # Residual std for uncertainty band
        fitted = y_mean + slope * (xs - x_mean)
        resid_std = float(np.sqrt(np.mean((ys - fitted) ** 2)))
        resid_std = max(resid_std, current_count * 0.04, 1.5)
        t_now = float(xs[-1])
        base_val = float(current_count)
    else:
        mode = "single_frame_estimate"
        # Conservative drift estimate from single frame + gate flow
        slope = 0.0 if short_clip else float(gate_net_flow) * 0.4
        resid_std = max(current_count * 0.08, 2.5)
        t_now = float(pts[-1][0]) if pts else 0.0
        base_val = float(current_count)

    # Damped trend so 10-min projection doesn't explode unrealistically
    damp = 0.88
    points = []
    eta_orange: int | None = None
    eta_red: int | None = None

    curr_metric = base_val / area if metric_mode == "density" else base_val
    o_th = float(thresholds.get("orange", 2.0))
    r_th = float(thresholds.get("red", 3.0))

    cum_step = 0.0
    for idx, h in enumerate(horizons):
        cum_step += (damp ** idx) * 2.0
        pred_count = max(0.0, base_val + slope * cum_step)
        band = resid_std * math.sqrt(1.0 + 0.25 * (idx + 1))
        low_c = max(0.0, pred_count - band)
        high_c = pred_count + band
        pred_density = pred_count / area
        metric_val = pred_density if metric_mode == "density" else pred_count
        alert = classify_alert(metric_val, thresholds)

        if eta_orange is None and curr_metric < o_th and metric_val >= o_th:
            eta_orange = h
        if eta_red is None and curr_metric < r_th and metric_val >= r_th:
            eta_red = h

        points.append({
            "offset_min": h,
            "t_min": round(t_now + h, 1),
            "label": f"+{h}分钟",
            "pred_count": round(pred_count, 1),
            "low_count": round(low_c, 1),
            "high_count": round(high_c, 1),
            "pred_density": round(pred_density, 2),
            "alert_code": alert["code"],
            "alert_color": alert["color"],
        })

    if slope > 0.35:
        trend_label = "上升趋势"
    elif slope < -0.35:
        trend_label = "回落趋势"
    else:
        trend_label = "平稳波动"

    if eta_red is not None:
        summary = f"按当前增速（{slope:+.1f} 人/分），预计约 {eta_red} 分钟后触达红色预警阈值，建议提前人工复核疏导预案。"
    elif eta_orange is not None:
        summary = f"按当前增速（{slope:+.1f} 人/分），预计约 {eta_orange} 分钟后触达橙色预警阈值，提示关注通道通行状态。"
    elif mode == "single_frame_estimate":
        summary = "当前为单帧基准推演；继续上传多帧图像或运行连续演练序列可启用实测时序趋势拟合。"
    else:
        summary = f"未来 10 分钟预计维持{trend_label}（约 {points[-1]['pred_count']:.0f} 人），请结合现场人工复核判断。"

    if short_clip:
        trend_label = "样本时长不足"
        summary = "观测不足 1 分钟，暂以当前人数作为基线，不推算增长速度。"
    return {
        "mode": mode,
        "slope_per_min": round(slope, 2),
        "trend_label": trend_label,
        "eta_orange_min": eta_orange,
        "eta_red_min": eta_red,
        "summary": summary,
        "points": points,
    }


@dataclass
class CachedInference:
    analysis_id: str
    width: int
    height: int
    model_id: str
    dmap: np.ndarray  # raw 2D density map, sum == total count
    total_count: float
    points: list[list[float]]  # normalized anonymous [x, y] centroids
    inference_ms: float
    heatmap_b64: str


class CrowdRiskEngine:
    """Offline local inference engine managing DM-Count models + YOLO11m anonymous centroid detector."""

    def __init__(self) -> None:
        self.device = detect_device()
        self.dm_models: dict[str, DMCountVGG] = {}
        self.yolo_model: YOLO | None = None
        self.norm = transforms.Compose([
            transforms.ToTensor(),
            transforms.Normalize([0.485, 0.456, 0.406], [0.229, 0.224, 0.225]),
        ])
        self._cache: OrderedDict[str, CachedInference] = OrderedDict()
        self._cache_limit = 20

    def warmup(self) -> None:
        """Preload default models and warm up MPS/CPU kernels so first user upload is <150ms."""
        self.get_dm_model("dm_qnrf")
        self.get_dm_model("dm_shb")
        self.get_yolo_model()
        dummy = Image.fromarray(np.zeros((480, 640, 3), dtype=np.uint8))
        self._run_dm(self.dm_models["dm_qnrf"], dummy)
        self._run_yolo_points(dummy)

    def get_dm_model(self, model_id: str) -> DMCountVGG:
        if model_id not in MODEL_REGISTRY:
            model_id = "dm_qnrf"
        if model_id not in self.dm_models:
            weight_path = MODELS_DIR / MODEL_REGISTRY[model_id]["file"]
            if not weight_path.is_file():
                raise FileNotFoundError(f"Missing local model weights: {weight_path}")
            model = DMCountVGG()
            state = torch.load(weight_path, map_location="cpu", weights_only=False)
            model.load_state_dict(state["model"] if "model" in state else state)
            model.eval().to(self.device)
            self.dm_models[model_id] = model
        return self.dm_models[model_id]

    def get_yolo_model(self) -> YOLO | None:
        weight_path = MODELS_DIR / "yolo11m.pt"
        if not weight_path.is_file():
            return None
        if self.yolo_model is None:
            self.yolo_model = YOLO(str(weight_path))
        return self.yolo_model

    def _sync(self) -> None:
        if self.device.type == "mps":
            torch.mps.synchronize()
        elif self.device.type == "cuda":
            torch.cuda.synchronize()

    def _run_dm(self, model: DMCountVGG, img: Image.Image, max_side: int = 1280) -> tuple[np.ndarray, float]:
        w, h = img.size
        if max(w, h) > max_side:
            scale = max_side / max(w, h)
            inp_img = img.resize((int(w * scale), int(h * scale)), Image.BILINEAR)
        else:
            inp_img = img
        tensor = self.norm(inp_img).unsqueeze(0).to(self.device)
        self._sync()
        t0 = time.perf_counter()
        with torch.no_grad():
            out = model(tensor)
        self._sync()
        ms = (time.perf_counter() - t0) * 1000.0
        dmap = out[0, 0].detach().cpu().numpy().astype(np.float32)
        dmap = np.maximum(dmap, 0.0)
        return dmap, ms

    def _run_yolo_points(self, img: Image.Image) -> tuple[list[list[float]], float]:
        """Return ONLY anonymous normalized [cx, cy] centroids of class 0 (person). No faces/IDs."""
        yolo = self.get_yolo_model()
        if yolo is None:
            return [], 0.0
        w, h = img.size
        self._sync()
        t0 = time.perf_counter()
        res = yolo.predict(img, classes=[0], conf=0.22, imgsz=640, device=str(self.device), verbose=False)
        self._sync()
        ms = (time.perf_counter() - t0) * 1000.0
        pts: list[list[float]] = []
        boxes = res[0].boxes
        if boxes is not None and len(boxes) > 0:
            xyxy = boxes.xyxy.cpu().numpy()
            for x1, y1, x2, y2 in xyxy:
                # Upper-body / shoulder-head anchor (anonymous coordinate only)
                cx = float((x1 + x2) * 0.5 / max(w, 1))
                cy = float((y1 + (y2 - y1) * 0.35) / max(h, 1))
                pts.append([round(cx, 4), round(cy, 4)])
        return pts, ms

    @staticmethod
    def _extract_density_peaks(dmap: np.ndarray, max_peaks: int = 350) -> list[list[float]]:
        """Extract anonymous local-maximum coordinates from density map when crowd is dense."""
        dh, dw = dmap.shape
        if dh < 4 or dw < 4 or dmap.max() <= 1e-5:
            return []
        smooth = gaussian_filter(dmap, sigma=1.0)
        local_max = (smooth == maximum_filter(smooth, size=3)) & (smooth > smooth.max() * 0.14)
        ys, xs = np.where(local_max)
        if len(xs) == 0:
            return []
        vals = smooth[ys, xs]
        order = np.argsort(vals)[::-1][:max_peaks]
        return [[round(float((xs[i] + 0.5) / dw), 4), round(float((ys[i] + 0.5) / dh), 4)] for i in order]

    @staticmethod
    def render_heatmap_b64(dmap: np.ndarray, out_w: int = 640, out_h: int = 480) -> str:
        """Render transparent RGBA crowd density heatmap PNG (base64)."""
        # Keep aspect ratio reasonable for fast crisp overlay
        max_dim = 768
        scale = min(1.0, max_dim / max(out_w, out_h, 1))
        tw = max(64, int(out_w * scale))
        th = max(64, int(out_h * scale))

        smooth = gaussian_filter(dmap, sigma=2.4)
        up = cv2.resize(smooth, (tw, th), interpolation=cv2.INTER_CUBIC)
        up = np.maximum(up, 0.0)

        pos = up[up > up.max() * 0.02]
        p95 = float(np.percentile(pos, 95.0)) if pos.size > 0 else 1.0
        vmax = max(p95, float(up.max()) * 0.48, 1e-5)
        norm = np.clip(up / vmax, 0.0, 1.0)
        # Perceptual gamma lift so moderate and dense crowd pockets clearly pop
        vis = np.power(norm, 0.62)

        u8 = (vis * 255.0).astype(np.uint8)
        bgr = cv2.applyColorMap(u8, cv2.COLORMAP_TURBO)
        rgb = cv2.cvtColor(bgr, cv2.COLOR_BGR2RGB)

        # Transparent where density is near zero, bold alpha ramp over real crowd pockets
        alpha = np.where(vis < 0.12, 0.0, np.clip((vis - 0.12) / 0.88, 0.0, 1.0) * 238.0).astype(np.uint8)
        rgba = np.dstack([rgb, alpha])

        buf = io.BytesIO()
        Image.fromarray(rgba, mode="RGBA").save(buf, format="PNG", optimize=False)
        return "data:image/png;base64," + base64.b64encode(buf.getvalue()).decode("ascii")

    @staticmethod
    def compute_zones(
        dmap: np.ndarray,
        zones: list[dict[str, Any]],
        thresholds: dict[str, float],
        metric_mode: str,
    ) -> list[dict[str, Any]]:
        """Integrate exact crowd count inside each user-defined polygon ROI."""
        dh, dw = dmap.shape
        # 4x upsampled density map preserving exact integral sum for sharp polygon edges
        uh, uw = max(dh * 4, 64), max(dw * 4, 64)
        raw_sum = float(dmap.sum())
        dmap_hi = cv2.resize(dmap, (uw, uh), interpolation=cv2.INTER_LINEAR)
        hi_sum = float(dmap_hi.sum())
        if hi_sum > 1e-6:
            dmap_hi *= raw_sum / hi_sum

        results = []
        for idx, z in enumerate(zones):
            pts = z.get("points", [])
            area_m2 = max(float(z.get("area_m2", 50.0)), 1.0)
            if len(pts) >= 3:
                poly = np.array([[int(round(p[0] * (uw - 1))), int(round(p[1] * (uh - 1)))] for p in pts], dtype=np.int32)
                mask = np.zeros((uh, uw), dtype=np.uint8)
                cv2.fillPoly(mask, [poly], 1)
                count = float(dmap_hi[mask == 1].sum())
            else:
                count = raw_sum

            density = count / area_m2
            metric_val = density if metric_mode == "density" else count
            alert = classify_alert(metric_val, thresholds)
            results.append({
                "id": z.get("id", f"z{idx+1}"),
                "name": z.get("name", f"监测区域 {idx+1}"),
                "area_m2": round(area_m2, 1),
                "points": pts,
                "count": round(count, 1),
                "count_int": int(round(count)),
                "density": round(density, 2),
                "alert": alert,
            })
        return results

    def _put_cache(self, entry: CachedInference) -> None:
        self._cache[entry.analysis_id] = entry
        self._cache.move_to_end(entry.analysis_id)
        while len(self._cache) > self._cache_limit:
            self._cache.popitem(last=False)

    def get_cache(self, analysis_id: str) -> CachedInference | None:
        return self._cache.get(analysis_id)

    def analyze_image(
        self,
        img: Image.Image,
        model_id: str = "dm_qnrf",
        zones: list[dict[str, Any]] | None = None,
        gates: list[dict[str, Any]] | None = None,
        thresholds: dict[str, float] | None = None,
        metric_mode: str = "density",
        prev_points: list[list[float]] | None = None,
        history: list[dict[str, Any]] | None = None,
        enable_gate_tracker: bool = True,
        weather: bool = False,
        snow: bool = False,
        frame_min: float | None = None,
        ground_truth: int | None = None,
    ) -> dict[str, Any]:
        """Run full offline inference + ROI/gate/heatmap/alert/forecast pipeline."""
        t_start = time.perf_counter()
        rgb = img.convert("RGB")
        w, h = rgb.size

        dm = self.get_dm_model(model_id)
        dmap, dm_ms = self._run_dm(dm, rgb)
        baseline = float(dmap.sum())
        if weather or snow:
            # Avoid amplifying flakes and bright pavement with contrast stretching.
            if not snow:
                from .weather import restore
                rgb = restore(rgb)
            limit = 800 if snow else 1280
            recovered, extra = self._run_dm(dm, rgb, max_side=limit)
            flipped, flip_ms = self._run_dm(
                dm, rgb.transpose(Image.Transpose.FLIP_LEFT_RIGHT), max_side=limit
            )
            dmap = (recovered + flipped[:, ::-1]) * 0.5
            dm_ms += extra + flip_ms
        total_count = float(dmap.sum())

        yolo_ms = 0.0
        points: list[list[float]] = []
        if enable_gate_tracker and gates:
            points, yolo_ms = self._run_yolo_points(rgb)
        if len(points) < max(3, int(total_count * 0.25)):
            # Supplement with anonymous density peaks for dense crowds
            peaks = self._extract_density_peaks(dmap)
            if len(peaks) > len(points):
                points = peaks

        heatmap_b64 = self.render_heatmap_b64(dmap, w, h)
        analysis_id = uuid.uuid4().hex[:12]
        infer_ms = dm_ms + yolo_ms

        cached = CachedInference(
            analysis_id=analysis_id,
            width=w,
            height=h,
            model_id=model_id if model_id in MODEL_REGISTRY else "dm_qnrf",
            dmap=dmap,
            total_count=total_count,
            points=points,
            inference_ms=infer_ms,
            heatmap_b64=heatmap_b64,
        )
        self._put_cache(cached)

        if frame_min is not None:
            history = [*(history or []), {"t_min": frame_min, "count": round(total_count, 1)}]
        payload = self.build_metrics(
            cached=cached,
            zones=zones,
            gates=gates,
            thresholds=thresholds,
            metric_mode=metric_mode,
            prev_points=prev_points,
            history=history,
            ground_truth=ground_truth,
        )
        payload["baseline"] = round(baseline, 1)
        payload["timing"] = {
            "dm_ms": round(dm_ms, 1),
            "tracker_ms": round(yolo_ms, 1),
            "inference_ms": round(infer_ms, 1),
            "total_ms": round((time.perf_counter() - t_start) * 1000.0, 1),
            "under_1s": (time.perf_counter() - t_start) < 1.0,
        }
        return payload

    def build_metrics(
        self,
        cached: CachedInference,
        zones: list[dict[str, Any]] | None = None,
        gates: list[dict[str, Any]] | None = None,
        thresholds: dict[str, float] | None = None,
        metric_mode: str = "density",
        prev_points: list[list[float]] | None = None,
        history: list[dict[str, Any]] | None = None,
        ground_truth: int | None = None,
    ) -> dict[str, Any]:
        """Compute ROI counts, gate flow, 4-level alert, and 10-min forecast from cached dmap."""
        th = thresholds or (DEFAULT_THRESHOLDS if metric_mode == "density" else DEFAULT_COUNT_THRESHOLDS)
        zone_list = zones if zones else [
            {"id": "z_all", "name": "全画面监测区", "area_m2": 100.0, "points": [[0.04, 0.12], [0.96, 0.12], [0.96, 0.96], [0.04, 0.96]]}
        ]
        zone_results = self.compute_zones(cached.dmap, zone_list, th, metric_mode)
        gate_results = evaluate_gates(gates or [], cached.points, prev_points)

        # Overall alert = highest severity across all zones
        highest_zone = max(zone_results, key=lambda z: (z["alert"]["rank"], z["density"]))
        total_area = sum(z["area_m2"] for z in zone_results)
        avg_density = cached.total_count / max(total_area, 1.0)
        net_flow_sum = sum(g["net_flow"] for g in gate_results)

        # Append current frame to history copy if not already last point
        hist = list(history or [])
        if not hist or abs(float(hist[-1].get("count", -1)) - round(cached.total_count, 1)) > 1e-3:
            next_t = float(hist[-1]["t_min"]) + 2.0 if hist and "t_min" in hist[-1] else 0.0
            hist.append({"t_min": next_t, "count": round(cached.total_count, 1)})

        forecast = forecast_10min(
            history=hist,
            current_count=cached.total_count,
            total_area_m2=total_area,
            thresholds=th,
            metric_mode=metric_mode,
            gate_net_flow=net_flow_sum,
        )

        gt_eval = None
        if ground_truth is not None and ground_truth > 0:
            abs_err = abs(cached.total_count - ground_truth)
            pct_err = abs_err / ground_truth * 100.0
            gt_eval = {
                "ground_truth": int(ground_truth),
                "abs_error": round(abs_err, 1),
                "pct_error": round(pct_err, 2),
                "within_10pct": pct_err <= 10.0,
            }

        return {
            "analysis_id": cached.analysis_id,
            "model_id": cached.model_id,
            "model_name": MODEL_REGISTRY[cached.model_id]["name"],
            "device": str(self.device),
            "image_size": {"width": cached.width, "height": cached.height},
            "total_count": round(cached.total_count, 1),
            "total_count_int": int(round(cached.total_count)),
            "avg_density": round(avg_density, 2),
            "max_zone_density": highest_zone["density"],
            "overall_alert": highest_zone["alert"],
            "zones": zone_results,
            "gates": gate_results,
            "anonymous_points": cached.points,
            "heatmap_b64": cached.heatmap_b64,
            "forecast_10min": forecast,
            "thresholds": th,
            "metric_mode": metric_mode,
            "ground_truth_eval": gt_eval,
            "compliance": {
                "offline_only": True,
                "face_recognition": False,
                "identity_matching": False,
                "auto_enforcement": False,
                "disclaimer": ADVISORY_DISCLAIMER,
            },
        }
