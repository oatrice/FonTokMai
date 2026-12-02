"""Tests for the shared x-cron-secret guard on admin routers."""

import pytest
from fastapi import FastAPI, HTTPException
from httpx import ASGITransport, AsyncClient

from app.core.admin_auth import require_admin_secret
from app.routers.admin_radar import router as admin_radar_router
from app.routers.admin_rain_alerts import router as admin_rain_alerts_router
from app.routers.locations import router as locations_router

SECRET = "test-admin-secret-xyz"


@pytest.fixture(autouse=True)
def admin_secret_env(monkeypatch):
    monkeypatch.setenv("CRON_SECRET", SECRET)


def test_rejects_when_server_secret_is_unset(monkeypatch):
    monkeypatch.delenv("CRON_SECRET", raising=False)
    with pytest.raises(HTTPException) as exc:
        require_admin_secret("anything")
    assert exc.value.status_code == 401


@pytest.mark.parametrize("header", [None, "", "wrong-secret"])
def test_rejects_missing_or_wrong_header(header):
    with pytest.raises(HTTPException) as exc:
        require_admin_secret(header)
    assert exc.value.status_code == 401


def test_accepts_matching_header():
    assert require_admin_secret(SECRET) is None


def _app_with_router(router, prefix: str) -> FastAPI:
    app = FastAPI()
    app.include_router(router, prefix=prefix)
    return app


@pytest.mark.asyncio
async def test_admin_radar_requires_secret():
    app = _app_with_router(admin_radar_router, "/api/v1/admin/radar")
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        unauthenticated = await client.get("/api/v1/admin/radar/presets")
        assert unauthenticated.status_code == 401

        authenticated = await client.get(
            "/api/v1/admin/radar/presets",
            headers={"x-cron-secret": SECRET},
        )
        assert authenticated.status_code == 200


@pytest.mark.asyncio
async def test_admin_radar_health_timeline_requires_secret():
    app = _app_with_router(admin_radar_router, "/api/v1/admin/radar")
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        response = await client.get("/api/v1/admin/radar/health-timeline")
        assert response.status_code == 401


@pytest.mark.asyncio
async def test_rain_alert_log_requires_secret():
    app = _app_with_router(admin_rain_alerts_router, "/api/v1/admin")
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        response = await client.get("/api/v1/admin/rain-alert-log")
        assert response.status_code == 401


@pytest.mark.asyncio
async def test_locations_requires_secret():
    app = _app_with_router(locations_router, "")
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        response = await client.get("/api/locations")
        assert response.status_code == 401
