from __future__ import annotations

import math
from typing import Any

import numpy as np

from backend.app.algorithms.risk import classify_alert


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
        slope = (
            float(np.sum(weights * (xs - x_mean) * (ys - y_mean)) / denom)
            if denom > 1e-6
            else 0.0
        )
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
        cum_step += (damp**idx) * 2.0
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

        points.append(
            {
                "offset_min": h,
                "t_min": round(t_now + h, 1),
                "label": f"+{h}分钟",
                "pred_count": round(pred_count, 1),
                "low_count": round(low_c, 1),
                "high_count": round(high_c, 1),
                "pred_density": round(pred_density, 2),
                "alert_code": alert["code"],
                "alert_color": alert["color"],
            }
        )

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
