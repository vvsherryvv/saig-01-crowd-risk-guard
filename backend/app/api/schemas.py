from __future__ import annotations

from typing import Any

from pydantic import BaseModel, Field


class RecalculateRequest(BaseModel):
    analysis_id: str
    metric_mode: str = "density"
    zones: list[dict[str, Any]] | None = None
    gates: list[dict[str, Any]] = Field(default_factory=list)
    thresholds: dict[str, float]
    prev_points: list[list[float]] | None = None
    history: list[dict[str, Any]] = Field(default_factory=list)
    ground_truth: int | None = None


class ReviewSubmission(BaseModel):
    analysis_id: str
    source_name: str
    alert_code: str
    alert_label: str
    total_count: float
    max_zone_density: float
    decision: str  # "confirmed" | "false_positive" | "dispatched_manual_check"
    reviewer: str = "值班复核员"
    note: str = ""
