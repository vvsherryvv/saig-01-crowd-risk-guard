"""FastAPI local offline server for #01 大客流风险识别与预警."""

from __future__ import annotations

from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.staticfiles import StaticFiles
from PIL import Image

from .api.routes import SAMPLE_DIR, STATIC_DIR, engine, router


@asynccontextmanager
async def lifespan(app: FastAPI):
    engine.warmup()
    demo = SAMPLE_DIR / "ai_rain.jpg"
    if demo.is_file():
        with Image.open(demo) as image:
            engine.analyze_image(
                image,
                weather=True,
                model_id="dm_shb",
                gates=[{"id": "warm", "p1": [0, 0], "p2": [1, 1]}],
            )
    yield


app = FastAPI(
    title="江岸大客流风险识别与预警辅助平台",
    description="100% 本地离线运行 · 零人脸识别 · 辅助风险提示（人工复核制）",
    version="1.0.0",
    lifespan=lifespan,
)

STATIC_DIR.mkdir(parents=True, exist_ok=True)
SAMPLE_DIR.mkdir(parents=True, exist_ok=True)
app.mount("/static", StaticFiles(directory=str(STATIC_DIR)), name="static")
app.mount("/samples", StaticFiles(directory=str(SAMPLE_DIR)), name="samples")


app.include_router(router)
