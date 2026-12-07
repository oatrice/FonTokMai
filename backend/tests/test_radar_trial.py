"""Tests for the radar trial auto-stop (RADAR_TRIAL_UNTIL)."""

from datetime import datetime, timedelta, timezone
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from starlette.background import BackgroundTasks

from app.routers import scheduler
from app.services import trial_window


@pytest.fixture(autouse=True)
def _clean_trial_state(monkeypatch):
    trial_window._reset_state_for_tests()
    monkeypatch.delenv("RADAR_TRIAL_UNTIL", raising=False)
    yield
    trial_window._reset_state_for_tests()


def _in(days: float) -> str:
    return (datetime.now(timezone.utc) + timedelta(days=days)).isoformat()


def test_unset_means_no_expiry():
    state = trial_window.trial_state()
    assert state["configured"] is False
    assert state["expired"] is False


def test_future_date_is_not_expired(monkeypatch):
    monkeypatch.setenv("RADAR_TRIAL_UNTIL", _in(3))
    state = trial_window.trial_state()
    assert state["configured"] is True
    assert state["expired"] is False
    assert state["warn"] is False


def test_within_24h_warns(monkeypatch):
    monkeypatch.setenv("RADAR_TRIAL_UNTIL", _in(0.5))
    assert trial_window.trial_state()["warn"] is True


def test_past_date_is_expired(monkeypatch):
    monkeypatch.setenv("RADAR_TRIAL_UNTIL", _in(-0.1))
    assert trial_window.trial_state()["expired"] is True


def test_bare_date_uses_bangkok_midnight(monkeypatch):
    monkeypatch.setenv("RADAR_TRIAL_UNTIL", "2026-12-21")
    until = trial_window.trial_until()
    # 2026-12-21 00:00 +07:00 == 2026-12-20 17:00 UTC
    assert until.isoformat() == "2026-12-20T17:00:00+00:00"


@pytest.mark.asyncio
async def test_expired_skips_without_enqueue_or_work(monkeypatch):
    monkeypatch.setenv("RADAR_TRIAL_UNTIL", _in(-0.1))
    tasks = BackgroundTasks()

    with patch("app.services.trial_window.pause_radar_scheduler_jobs",
               return_value={"fonmayang-fetch-radar": "PAUSED"}) as pause, \
         patch("app.services.trial_window.send_trial_notification",
               new=AsyncMock()) as notify, \
         patch("app.routers.scheduler.CloudTasksService") as cloud_tasks:
        result = await scheduler.trigger_rain_check(
            background_tasks=tasks, x_cron_secret=scheduler.CRON_SECRET
        )

    assert result["status"] == "skipped"
    assert result["reason"] == "radar_trial_expired"
    cloud_tasks.return_value.enqueue_task.assert_not_called()
    assert len(tasks.tasks) == 0  # no fallback background worker either
    pause.assert_called_once()
    notify.assert_awaited_once()


@pytest.mark.asyncio
async def test_expired_fetch_radar_skips(monkeypatch):
    monkeypatch.setenv("RADAR_TRIAL_UNTIL", _in(-0.1))
    with patch("app.services.trial_window.pause_radar_scheduler_jobs", return_value={}), \
         patch("app.services.trial_window.send_trial_notification", new=AsyncMock()), \
         patch("app.routers.scheduler.CloudTasksService") as cloud_tasks:
        result = await scheduler.trigger_fetch_tmd_radar(
            background_tasks=BackgroundTasks(), x_cron_secret=scheduler.CRON_SECRET
        )
    assert result["status"] == "skipped"
    cloud_tasks.return_value.enqueue_task.assert_not_called()


@pytest.mark.asyncio
async def test_before_expiry_runs_normally(monkeypatch):
    monkeypatch.setenv("RADAR_TRIAL_UNTIL", _in(3))
    with patch("app.routers.scheduler.CloudTasksService") as cloud_tasks:
        cloud_tasks.return_value.enqueue_task = AsyncMock(return_value="task-1")
        result = await scheduler.trigger_rain_check(
            background_tasks=BackgroundTasks(), x_cron_secret=scheduler.CRON_SECRET
        )
    assert result["status"] == "ok"
    cloud_tasks.return_value.enqueue_task.assert_awaited_once_with("worker/check-rain", {})


@pytest.mark.asyncio
async def test_warning_window_runs_and_notifies_once(monkeypatch):
    monkeypatch.setenv("RADAR_TRIAL_UNTIL", _in(0.5))
    notify = AsyncMock()
    with patch("app.services.trial_window.send_trial_notification", new=notify), \
         patch("app.routers.scheduler.CloudTasksService") as cloud_tasks:
        cloud_tasks.return_value.enqueue_task = AsyncMock(return_value="task-1")
        for _ in range(2):
            result = await scheduler.trigger_rain_check(
                background_tasks=BackgroundTasks(), x_cron_secret=scheduler.CRON_SECRET
            )
    assert result["status"] == "ok"
    assert notify.await_count == 1  # warned once per Bangkok day, work still runs


@pytest.mark.asyncio
async def test_expired_pauses_scheduler_at_most_hourly(monkeypatch):
    monkeypatch.setenv("RADAR_TRIAL_UNTIL", _in(-1))
    pause = MagicMock(return_value={})
    with patch("app.services.trial_window.pause_radar_scheduler_jobs", pause), \
         patch("app.services.trial_window.send_trial_notification", new=AsyncMock()), \
         patch("app.routers.scheduler.CloudTasksService") as cloud_tasks:
        for _ in range(3):
            await scheduler.trigger_rain_check(
                background_tasks=BackgroundTasks(), x_cron_secret=scheduler.CRON_SECRET
            )
    assert pause.call_count == 1
    cloud_tasks.return_value.enqueue_task.assert_not_called()
