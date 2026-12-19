from __future__ import annotations

from typing import Any

from backend.app.core.config import ALERT_META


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
