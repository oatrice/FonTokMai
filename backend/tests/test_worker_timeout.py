"""
Tests for the worker timeout guard (Issue #351).

Cloud Tasks retry storms happen when a worker request runs past the Cloud Run
request timeout (300s). Each worker endpoint wraps its routine in
``asyncio.wait_for`` and returns HTTP 200 with a skipped status instead of
letting the platform time out and retry.
"""

import asyncio
from contextlib import asynccontextmanager
from unittest.mock import AsyncMock, patch

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.routers import worker as worker_module
from app.routers.worker import WORKER_SECRET, router as worker_router


@pytest.fixture
def client():
    _app = FastAPI()
    _app.include_router(worker_router)
    return TestClient(_app)


@pytest.fixture
def allowed_repo():
    """Patch the shutdown check so the request reaches the routine."""
    mock_repo = AsyncMock()
    mock_repo.get_system_settings.return_value = {"emergency_shutdown": False}

    @asynccontextmanager
    async def mock_context():
        yield mock_repo

    with patch("app.dependencies.get_repo_context", side_effect=mock_context):
        yield mock_repo


def _headers():
    return {"X-Worker-Secret": WORKER_SECRET}


async def _hang():
    await asyncio.sleep(10)


@pytest.mark.asyncio
async def test_check_rain_returns_skipped_when_routine_times_out(client, allowed_repo, monkeypatch):
    monkeypatch.setattr(worker_module, "WORKER_TASK_TIMEOUT_SECONDS", 0.05)

    with patch("app.routers.worker.check_rain_and_alert", new=_hang):
        response = client.post("/worker/check-rain", headers=_headers())

    assert response.status_code == 200
    assert response.json() == {"status": "skipped", "reason": "timeout"}


@pytest.mark.asyncio
async def test_fetch_tmd_radar_returns_skipped_when_routine_times_out(client, allowed_repo, monkeypatch):
    monkeypatch.setattr(worker_module, "WORKER_TASK_TIMEOUT_SECONDS", 0.05)

    with patch("app.routers.worker.fetch_tmd_radar_routine", new=_hang):
        response = client.post("/worker/fetch-tmd-radar", headers=_headers())

    assert response.status_code == 200
    assert response.json() == {"status": "skipped", "reason": "timeout"}


@pytest.mark.asyncio
async def test_check_rain_returns_ok_when_routine_finishes_in_time(client, allowed_repo, monkeypatch):
    monkeypatch.setattr(worker_module, "WORKER_TASK_TIMEOUT_SECONDS", 5.0)

    with patch("app.routers.worker.check_rain_and_alert", new_callable=AsyncMock) as routine:
        response = client.post("/worker/check-rain", headers=_headers())

    assert response.status_code == 200
    assert response.json() == {"status": "ok"}
    routine.assert_awaited_once()


@pytest.mark.asyncio
async def test_timeout_does_not_mask_real_errors(client, allowed_repo, monkeypatch):
    monkeypatch.setattr(worker_module, "WORKER_TASK_TIMEOUT_SECONDS", 5.0)

    async def _boom():
        raise RuntimeError("station exploded")

    with patch("app.routers.worker.check_rain_and_alert", new=_boom):
        response = client.post("/worker/check-rain", headers=_headers())

    assert response.status_code == 200
    body = response.json()
    assert body["status"] == "error"
    assert "station exploded" in body["message"]
