from __future__ import annotations

from pathlib import Path

BASE_DIR = Path(__file__).resolve().parents[3]
MODELS_DIR = BASE_DIR / "models"

ADVISORY_DISCLAIMER = "本结果仅为 AI 辅助风险提示，须经值守人员人工复核；系统不做自动定性、不做自动处置，且不做任何人像/身份识别。"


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
    "normal": {
        "code": "normal",
        "label": "常态低密",
        "color": "#10b981",
        "rank": 0,
        "hint": "人群分布稀疏，维持常规巡检即可（人工复核）",
    },
    "blue": {
        "code": "blue",
        "label": "蓝色预警 · 关注提示",
        "color": "#3b82f6",
        "rank": 1,
        "hint": "客流开始聚集，建议值守人员关注重点点位变化（待人工复核）",
    },
    "yellow": {
        "code": "yellow",
        "label": "黄色预警 · 一般风险提示",
        "color": "#eab308",
        "rank": 2,
        "hint": "区域密度上升，提示人工核查出入口通行效率并准备引导（待人工复核）",
    },
    "orange": {
        "code": "orange",
        "label": "橙色预警 · 较高风险提示",
        "color": "#f97316",
        "rank": 3,
        "hint": "区域明显拥挤，提示值守人员复核现场并评估单向导流预案（待人工复核）",
    },
    "red": {
        "code": "red",
        "label": "红色预警 · 极高风险提示",
        "color": "#ef4444",
        "rank": 4,
        "hint": "局部密度逼近或超出安全阈值，请立即人工复核现场态势（待人工复核）",
    },
}
