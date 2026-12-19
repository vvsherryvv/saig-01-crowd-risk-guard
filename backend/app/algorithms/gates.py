from __future__ import annotations

import math
from typing import Any

import numpy as np
from scipy.optimize import linear_sum_assignment


def _side_of_line(px: float, py: float, p1: list[float], p2: list[float]) -> float:
    """Signed cross product indicating which side of directed segment p1->p2 point (px, py) lies on."""
    return (p2[0] - p1[0]) * (py - p1[1]) - (p2[1] - p1[1]) * (px - p1[0])


def _point_to_segment_dist(
    px: float, py: float, p1: list[float], p2: list[float]
) -> tuple[float, float]:
    """Return (perpendicular distance, projection t along segment)."""
    vx, vy = p2[0] - p1[0], p2[1] - p1[1]
    wx, wy = px - p1[0], py - p1[1]
    seg_len_sq = vx * vx + vy * vy
    if seg_len_sq < 1e-9:
        return math.hypot(wx, wy), 0.0
    t = max(0.0, min(1.0, (wx * vx + wy * vy) / seg_len_sq))
    proj_x, proj_y = p1[0] + t * vx, p1[1] + t * vy
    return math.hypot(px - proj_x, py - proj_y), t


def _segments_intersect(
    a1: list[float], a2: list[float], b1: list[float], b2: list[float]
) -> bool:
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
            if (
                dist_mat[r, c] <= 0.18
            ):  # max normalized displacement between consecutive frames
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

        results.append(
            {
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
            }
        )
    return results
