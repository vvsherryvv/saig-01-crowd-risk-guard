"""Keep test reviews and alerts out of the operator's local history."""

import pytest


@pytest.fixture
def isolate_history(tmp_path, monkeypatch):
    from backend.app.api import routes

    monkeypatch.setattr(routes, "RUNTIME_DIR", tmp_path)
    for name in ("REVIEW_LOG_PATH", "ALERT_HISTORY_PATH"):
        if hasattr(routes, name):
            monkeypatch.setattr(routes, name, tmp_path / getattr(routes, name).name)
