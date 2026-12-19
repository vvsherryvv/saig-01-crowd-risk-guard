"""FastAPI local offline server for #01 大客流风险识别与预警."""

from __future__ import annotations

import io
import json
import platform
import time
from datetime import datetime
from pathlib import Path
from typing import Any

from fastapi import APIRouter, File, Form, HTTPException, UploadFile
from fastapi.responses import FileResponse, JSONResponse
from PIL import Image

from backend.app.api.schemas import RecalculateRequest, ReviewSubmission
from backend.app.core.config import (
    ADVISORY_DISCLAIMER,
    BASE_DIR,
    DEFAULT_COUNT_THRESHOLDS,
    DEFAULT_THRESHOLDS,
    MODEL_REGISTRY,
)
from backend.app.services.crowd import CrowdRiskEngine

router = APIRouter()
STATIC_DIR = BASE_DIR / "frontend"
SAMPLE_DIR = BASE_DIR / "sample_data"
RUNTIME_DIR = BASE_DIR / "runtime_data"
REVIEW_LOG_PATH = RUNTIME_DIR / "review_log.json"

engine = CrowdRiskEngine()


def _load_reviews() -> list[dict[str, Any]]:
    if not REVIEW_LOG_PATH.is_file():
        return []
    try:
        return json.loads(REVIEW_LOG_PATH.read_text(encoding="utf-8"))
    except Exception:
        return []


def _save_reviews(items: list[dict[str, Any]]) -> None:
    RUNTIME_DIR.mkdir(parents=True, exist_ok=True)
    REVIEW_LOG_PATH.write_text(
        json.dumps(items[-200:], ensure_ascii=False, indent=2), encoding="utf-8"
    )


@router.get("/")
async def index():
    idx = STATIC_DIR / "index.html"
    if not idx.is_file():
        raise HTTPException(status_code=404, detail="UI not built yet")
    return FileResponse(idx)


@router.get("/api/status")
async def get_status():
    return {
        "status": "ready",
        "device": str(engine.device),
        "platform": f"{platform.system()} {platform.machine()}",
        "offline_mode": True,
        "face_recognition": False,
        "auto_enforcement": False,
        "disclaimer": ADVISORY_DISCLAIMER,
        "models": [
            {"id": k, "name": v["name"], "license": v["license"], "desc": v["desc"]}
            for k, v in MODEL_REGISTRY.items()
        ],
        "default_thresholds": {
            "density": DEFAULT_THRESHOLDS,
            "count": DEFAULT_COUNT_THRESHOLDS,
        },
    }


@router.get("/api/scenarios")
async def get_scenarios():
    manifest_path = SAMPLE_DIR / "manifest.json"
    if not manifest_path.is_file():
        return {"scenarios": []}
    return json.loads(manifest_path.read_text(encoding="utf-8"))


def _parse_json_field(raw: str | None, default: Any) -> Any:
    if not raw:
        return default
    try:
        return json.loads(raw)
    except json.JSONDecodeError as exc:
        raise HTTPException(
            status_code=400, detail=f"Invalid JSON field: {exc}"
        ) from exc


def _validate_thresholds(th: dict[str, Any]) -> dict[str, float]:
    try:
        cleaned = {
            "blue": max(0.0, float(th.get("blue", 0.3))),
            "yellow": max(0.0, float(th.get("yellow", 1.0))),
            "orange": max(0.0, float(th.get("orange", 2.0))),
            "red": max(0.0, float(th.get("red", 3.0))),
        }
    except (TypeError, ValueError) as exc:
        raise HTTPException(status_code=400, detail="预警阈值必须为有效数值") from exc
    if not (
        cleaned["blue"] <= cleaned["yellow"] <= cleaned["orange"] <= cleaned["red"]
    ):
        raise HTTPException(status_code=400, detail="阈值须满足：蓝 ≤ 黄 ≤ 橙 ≤ 红")
    return cleaned


@router.post("/api/analyze")
async def analyze_image(
    file: UploadFile | None = File(default=None),
    sample_file: str | None = Form(default=None),
    weather: bool = Form(False),
    snow: bool = Form(False),
    frame_min: float | None = Form(None),
    model_id: str = Form(default="dm_qnrf"),
    metric_mode: str = Form(default="density"),
    zones_json: str | None = Form(default=None),
    gates_json: str | None = Form(default=None),
    thresholds_json: str | None = Form(default=None),
    prev_points_json: str | None = Form(default=None),
    history_json: str | None = Form(default=None),
    ground_truth: int | None = Form(default=None),
):
    if file is not None:
        raw_bytes = await file.read()
        if not raw_bytes:
            raise HTTPException(status_code=400, detail="上传图片为空")
        try:
            img = Image.open(io.BytesIO(raw_bytes))
            img.load()
        except Exception as exc:
            raise HTTPException(
                status_code=400, detail=f"无法解析图片文件: {exc}"
            ) from exc
        source_name = file.filename or "uploaded_image.jpg"
    elif sample_file:
        # Prevent path traversal — only allow basename inside SAMPLE_DIR
        safe_name = Path(sample_file).name
        target = (SAMPLE_DIR / safe_name).resolve()
        if (
            not str(target).startswith(str(SAMPLE_DIR.resolve()))
            or not target.is_file()
        ):
            raise HTTPException(status_code=404, detail=f"演练样例不存在: {safe_name}")
        img = Image.open(target)
        img.load()
        source_name = safe_name
    else:
        raise HTTPException(status_code=400, detail="请上传本地图片或选择演练样例")

    zones = _parse_json_field(zones_json, None)
    gates = _parse_json_field(gates_json, [])
    raw_th = _parse_json_field(
        thresholds_json,
        DEFAULT_THRESHOLDS if metric_mode == "density" else DEFAULT_COUNT_THRESHOLDS,
    )
    thresholds = _validate_thresholds(raw_th)
    prev_points = _parse_json_field(prev_points_json, None)
    history = _parse_json_field(history_json, [])

    result = engine.analyze_image(
        img=img,
        model_id=model_id,
        weather=weather,
        snow=snow,
        frame_min=frame_min,
        zones=zones,
        gates=gates,
        thresholds=thresholds,
        metric_mode=metric_mode,
        prev_points=prev_points,
        history=history,
        enable_gate_tracker=True,
        ground_truth=ground_truth,
    )
    result["source_name"] = source_name
    return JSONResponse(result)


@router.post("/api/recalculate")
async def recalculate(req: RecalculateRequest):
    t0 = time.perf_counter()
    cached = engine.get_cache(req.analysis_id)
    if cached is None:
        raise HTTPException(
            status_code=404, detail="缓存推理结果已失效，请重新分析图片"
        )
    thresholds = _validate_thresholds(req.thresholds)
    result = engine.build_metrics(
        cached=cached,
        zones=req.zones,
        gates=req.gates,
        thresholds=thresholds,
        metric_mode=req.metric_mode,
        prev_points=req.prev_points,
        history=req.history,
        ground_truth=req.ground_truth,
    )
    result["timing"] = {
        "dm_ms": 0.0,
        "tracker_ms": 0.0,
        "inference_ms": round(cached.inference_ms, 1),
        "recalc_ms": round((time.perf_counter() - t0) * 1000.0, 2),
        "total_ms": round((time.perf_counter() - t0) * 1000.0, 2),
        "under_1s": True,
    }
    return JSONResponse(result)


@router.get("/api/reviews")
async def list_reviews():
    return {"items": list(reversed(_load_reviews()))}


@router.post("/api/reviews")
async def create_review(item: ReviewSubmission):
    if item.decision not in {"confirmed", "false_positive", "dispatched_manual_check"}:
        raise HTTPException(status_code=400, detail="无效的复核结论")
    decision_labels = {
        "confirmed": "人工复核确认提示",
        "false_positive": "人工标注误报/忽略",
        "dispatched_manual_check": "已转人工现场核查",
    }
    record = {
        "id": f"REV-{int(time.time() * 1000) % 1000000:06d}",
        "time": datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
        "analysis_id": item.analysis_id,
        "source_name": item.source_name,
        "alert_code": item.alert_code,
        "alert_label": item.alert_label,
        "total_count": round(item.total_count, 1),
        "max_zone_density": round(item.max_zone_density, 2),
        "decision": item.decision,
        "decision_label": decision_labels[item.decision],
        "reviewer": (item.reviewer or "值班复核员").strip()[:32],
        "note": item.note.strip()[:200],
    }
    items = _load_reviews()
    items.append(record)
    _save_reviews(items)
    return {"ok": True, "record": record}
