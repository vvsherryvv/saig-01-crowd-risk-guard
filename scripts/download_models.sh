#!/usr/bin/env bash
# 首次部署时下载离线权重至本地 models/ 目录；下载完成后运行时 100% 离线，无需外网。
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p models

download_if_missing() {
  local target="models/$1"
  local url="$2"
  if [ ! -f "$target" ]; then
    echo "Downloading $1 ..."
    curl -L --fail -o "$target" "$url"
  else
    echo "Already exists: $target"
  fi
}

download_if_missing "DM-Count_QNRF.pth" "https://github.com/tersekmatija/lwcc_weights/releases/download/v0.1/DM-Count_QNRF.pth"
download_if_missing "DM-Count_SHB.pth"  "https://github.com/tersekmatija/lwcc_weights/releases/download/v0.1/DM-Count_SHB.pth"
download_if_missing "DM-Count_SHA.pth"  "https://github.com/tersekmatija/lwcc_weights/releases/download/v0.1/DM-Count_SHA.pth"
download_if_missing "yolo11m.pt"        "https://github.com/ultralytics/assets/releases/download/v8.3.0/yolo11m.pt"
echo "All local offline weights are ready in models/."
