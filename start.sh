#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"

export ULTRALYTICS_OFFLINE=1
export YOLO_OFFLINE=1

PORT="${PORT:-8010}"
echo "=================================================="
echo "  江岸大客流风险识别与预警辅助平台 (#01 · 本地离线版)"
echo "  访问地址: http://127.0.0.1:${PORT}"
echo "  合规声明: 100%本地离线 | 零人脸识别 | 人工复核提示制"
echo "=================================================="

exec .venv/bin/uvicorn backend.app.main:app --host 127.0.0.1 --port "${PORT}"
