from __future__ import annotations

import base64
import io
import time
import uuid
from collections import OrderedDict
from dataclasses import dataclass
from typing import Any

import cv2
import numpy as np
import torch
from PIL import Image
from scipy.ndimage import gaussian_filter, maximum_filter
from torchvision import transforms
from ultralytics import YOLO

from backend.app.algorithms.dm_count import DMCountVGG
from backend.app.algorithms.forecast import forecast_10min
from backend.app.algorithms.gates import evaluate_gates
from backend.app.algorithms.risk import classify_alert
from backend.app.core.config import (
    ADVISORY_DISCLAIMER,
    DEFAULT_COUNT_THRESHOLDS,
    DEFAULT_THRESHOLDS,
    MODEL_REGISTRY,
    MODELS_DIR,
)
from backend.app.infrastructure.device import detect_device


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
        self.norm = transforms.Compose(
            [
                transforms.ToTensor(),
                transforms.Normalize([0.485, 0.456, 0.406], [0.229, 0.224, 0.225]),
            ]
        )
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

    def _run_dm(
        self, model: DMCountVGG, img: Image.Image, max_side: int = 1280
    ) -> tuple[np.ndarray, float]:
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
        res = yolo.predict(
            img,
            classes=[0],
            conf=0.22,
            imgsz=640,
            device=str(self.device),
            verbose=False,
        )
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
    def _extract_density_peaks(
        dmap: np.ndarray, max_peaks: int = 350
    ) -> list[list[float]]:
        """Extract anonymous local-maximum coordinates from density map when crowd is dense."""
        dh, dw = dmap.shape
        if dh < 4 or dw < 4 or dmap.max() <= 1e-5:
            return []
        smooth = gaussian_filter(dmap, sigma=1.0)
        local_max = (smooth == maximum_filter(smooth, size=3)) & (
            smooth > smooth.max() * 0.14
        )
        ys, xs = np.where(local_max)
        if len(xs) == 0:
            return []
        vals = smooth[ys, xs]
        order = np.argsort(vals)[::-1][:max_peaks]
        return [
            [round(float((xs[i] + 0.5) / dw), 4), round(float((ys[i] + 0.5) / dh), 4)]
            for i in order
        ]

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
        alpha = np.where(
            vis < 0.12, 0.0, np.clip((vis - 0.12) / 0.88, 0.0, 1.0) * 238.0
        ).astype(np.uint8)
        rgba = np.dstack([rgb, alpha])

        buf = io.BytesIO()
        Image.fromarray(rgba, mode="RGBA").save(buf, format="PNG", optimize=False)
        return "data:image/png;base64," + base64.b64encode(buf.getvalue()).decode(
            "ascii"
        )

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
                poly = np.array(
                    [
                        [int(round(p[0] * (uw - 1))), int(round(p[1] * (uh - 1)))]
                        for p in pts
                    ],
                    dtype=np.int32,
                )
                mask = np.zeros((uh, uw), dtype=np.uint8)
                cv2.fillPoly(mask, [poly], 1)
                count = float(dmap_hi[mask == 1].sum())
            else:
                count = raw_sum

            density = count / area_m2
            metric_val = density if metric_mode == "density" else count
            alert = classify_alert(metric_val, thresholds)
            results.append(
                {
                    "id": z.get("id", f"z{idx + 1}"),
                    "name": z.get("name", f"监测区域 {idx + 1}"),
                    "area_m2": round(area_m2, 1),
                    "points": pts,
                    "count": round(count, 1),
                    "count_int": int(round(count)),
                    "density": round(density, 2),
                    "alert": alert,
                }
            )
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
                from backend.app.algorithms.weather import restore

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
            history = [
                *(history or []),
                {"t_min": frame_min, "count": round(total_count, 1)},
            ]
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
        th = thresholds or (
            DEFAULT_THRESHOLDS if metric_mode == "density" else DEFAULT_COUNT_THRESHOLDS
        )
        zone_list = (
            zones
            if zones
            else [
                {
                    "id": "z_all",
                    "name": "全画面监测区",
                    "area_m2": 100.0,
                    "points": [[0.04, 0.12], [0.96, 0.12], [0.96, 0.96], [0.04, 0.96]],
                }
            ]
        )
        zone_results = self.compute_zones(cached.dmap, zone_list, th, metric_mode)
        gate_results = evaluate_gates(gates or [], cached.points, prev_points)

        # Overall alert = highest severity across all zones
        highest_zone = max(
            zone_results, key=lambda z: (z["alert"]["rank"], z["density"])
        )
        total_area = sum(z["area_m2"] for z in zone_results)
        avg_density = cached.total_count / max(total_area, 1.0)
        net_flow_sum = sum(g["net_flow"] for g in gate_results)

        # Append current frame to history copy if not already last point
        hist = list(history or [])
        if (
            not hist
            or abs(float(hist[-1].get("count", -1)) - round(cached.total_count, 1))
            > 1e-3
        ):
            next_t = (
                float(hist[-1]["t_min"]) + 2.0 if hist and "t_min" in hist[-1] else 0.0
            )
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
