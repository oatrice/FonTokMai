"""Issue #27 — proactive alerts must not use the coarse global model."""

from contextlib import asynccontextmanager

import pytest

from app.services.weather_manager import WeatherManager


class _FakeRepo:
    def __init__(self, reliabilities):
        self._reliabilities = reliabilities

    async def get_all_api_reliability(self):
        return self._reliabilities

    async def record_api_query_success(self, endpoint):
        return None


def _patch_repo(monkeypatch, reliabilities):
    @asynccontextmanager
    async def fake_repo_context():
        yield _FakeRepo(reliabilities)

    monkeypatch.setattr(
        "app.services.weather_manager.get_repo_context", fake_repo_context
    )


@pytest.mark.asyncio
async def test_predict_rain_skips_blocked_global_endpoint(monkeypatch):
    """rainbow-global has the best score, but the alert path excludes it."""
    _patch_repo(monkeypatch, {"rainbow-global": 2.0, "tmd-radar": 1.0})

    manager = WeatherManager()

    async def fake_global(lat, lng, **kwargs):
        return {"max_rain": 25.0, "endpoint": "global"}

    async def fake_radar(lat, lng, **kwargs):
        return {"max_rain": 0.0, "endpoint": "tmd-radar"}

    manager.rainbow_svc.predict_rain_by_location = fake_global
    manager._get_tmd_prediction = fake_radar

    result = await manager.predict_rain(
        13.75, 100.5, excluded_endpoints={"rainbow-global"}
    )

    assert result["endpoint"] == "tmd-radar"
    assert result["max_rain"] == 0.0


@pytest.mark.asyncio
async def test_predict_rain_keeps_global_when_not_excluded(monkeypatch):
    """User-triggered lookups still use the global model."""
    _patch_repo(monkeypatch, {"rainbow-global": 2.0, "tmd-radar": 1.0})

    manager = WeatherManager()

    async def fake_global(lat, lng, **kwargs):
        return {"max_rain": 25.0, "endpoint": "global"}

    async def fake_radar(lat, lng, **kwargs):
        return {"max_rain": 0.0, "endpoint": "tmd-radar"}

    manager.rainbow_svc.predict_rain_by_location = fake_global
    manager._get_tmd_prediction = fake_radar

    result = await manager.predict_rain(13.75, 100.5)

    assert result["endpoint"] == "global"
    assert result["max_rain"] == 25.0
