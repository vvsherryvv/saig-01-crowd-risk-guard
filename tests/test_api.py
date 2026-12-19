"""End-to-end automated verification for #01 大客流风险识别与预警."""

import json

from fastapi.testclient import TestClient

from backend.app.algorithms.forecast import forecast_10min
from backend.app.algorithms.gates import evaluate_gates
from backend.app.algorithms.risk import classify_alert
from backend.app.main import app


def test_four_level_alert_thresholds():
    th = {"blue": 0.3, "yellow": 1.0, "orange": 2.0, "red": 3.0}
    assert classify_alert(0.1, th)["code"] == "normal"
    assert classify_alert(0.5, th)["code"] == "blue"
    assert classify_alert(1.2, th)["code"] == "yellow"
    assert classify_alert(2.4, th)["code"] == "orange"
    assert classify_alert(3.1, th)["code"] == "red"
    assert classify_alert(3.1, th)["is_advisory_only"] is True
    assert classify_alert(3.1, th)["requires_human_review"] is True


def test_gate_line_crossing_in_and_out():
    gates = [
        {
            "id": "g1",
            "name": "南入口",
            "p1": [0.1, 0.5],
            "p2": [0.9, 0.5],
            "in_side": "up",
        }
    ]
    # Point 1 crosses from y=0.58 -> y=0.44 (IN), Point 2 crosses from y=0.45 -> y=0.56 (OUT)
    prev_pts = [[0.30, 0.58], [0.70, 0.45]]
    curr_pts = [[0.31, 0.44], [0.71, 0.56]]
    res = evaluate_gates(gates, curr_pts, prev_pts)
    assert res[0]["mode"] == "cross_frame"
    assert res[0]["in_count"] == 1
    assert res[0]["out_count"] == 1
    assert res[0]["net_flow"] == 0


def test_forecast_10min_rising_eta():
    history = [
        {"t_min": 0, "count": 40},
        {"t_min": 2, "count": 56},
        {"t_min": 4, "count": 72},
        {"t_min": 6, "count": 88},
    ]
    th = {"blue": 0.3, "yellow": 1.0, "orange": 2.0, "red": 3.0}
    fc = forecast_10min(
        history,
        current_count=88,
        total_area_m2=50.0,
        thresholds=th,
        metric_mode="density",
    )
    assert fc["mode"] == "timeseries_fit"
    assert fc["slope_per_min"] > 5.0
    assert len(fc["points"]) == 5
    assert fc["eta_orange_min"] is not None
    assert fc["eta_red_min"] is not None


def test_api_end_to_end_accuracy_speed_and_compliance(isolate_history):
    with TestClient(app) as client:
        st = client.get("/api/status").json()
        assert st["offline_mode"] is True
        assert st["face_recognition"] is False
        assert st["auto_enforcement"] is False

        scenarios = client.get("/api/scenarios").json()["scenarios"]
        assert len(scenarios) >= 3

        # Verify curated street crowd frames: <=10% error and <=1s latency
        shb_sc = scenarios[0]
        checked = 0
        for fr in shb_sc["frames"][:3]:
            resp = client.post(
                "/api/analyze",
                data={
                    "sample_file": fr["file"],
                    "model_id": "dm_shb",
                    "metric_mode": "density",
                    "zones_json": json.dumps(shb_sc["default_zones"]),
                    "gates_json": json.dumps(shb_sc["default_gates"]),
                    "thresholds_json": json.dumps(
                        {"blue": 0.3, "yellow": 1.0, "orange": 2.0, "red": 3.0}
                    ),
                    "ground_truth": str(fr["ground_truth"]),
                },
            )
            assert resp.status_code == 200
            data = resp.json()
            assert data["timing"]["total_ms"] < 1000.0
            assert data["ground_truth_eval"]["within_10pct"] is True
            assert data["heatmap_b64"].startswith("data:image/png;base64,")
            assert data["compliance"]["face_recognition"] is False
            checked += 1
        assert checked == 3

        # Verify instant threshold reconfiguration switches alert to red
        aid = data["analysis_id"]
        recalc = client.post(
            "/api/recalculate",
            json={
                "analysis_id": aid,
                "metric_mode": "density",
                "zones": shb_sc["default_zones"],
                "gates": shb_sc["default_gates"],
                "thresholds": {"blue": 0.1, "yellow": 0.2, "orange": 0.3, "red": 0.5},
            },
        )
        assert recalc.status_code == 200
        assert recalc.json()["overall_alert"]["code"] == "red"

        # Invalid non-monotonic thresholds must be rejected
        bad = client.post(
            "/api/recalculate",
            json={
                "analysis_id": aid,
                "metric_mode": "density",
                "zones": shb_sc["default_zones"],
                "gates": [],
                "thresholds": {"blue": 2.0, "yellow": 1.0, "orange": 2.0, "red": 3.0},
            },
        )
        assert bad.status_code == 400

        # Human-in-the-loop review submission
        rev = client.post(
            "/api/reviews",
            json={
                "analysis_id": aid,
                "source_name": "test_frame.jpg",
                "alert_code": "red",
                "alert_label": "红色预警 · 极高风险提示",
                "total_count": data["total_count"],
                "max_zone_density": data["max_zone_density"],
                "decision": "confirmed",
                "reviewer": "验收自测员",
                "note": "人工复核确认测试",
            },
        )
        assert rev.status_code == 200
        assert rev.json()["ok"] is True
