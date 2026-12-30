"""Regression tests for issue #369 (radar fetch exceeded the 55 s guard).

Covers:
* TMD's ``DD.MM.YYYY HH:MM:SS`` frame timestamp format (OCR parsing)
* ``v= 261202_2230`` page versions with a space after ``=``
* per-station fan-out of ``/worker/fetch-tmd-radar``
* GIF fallback saving frames without the old ``fallback_file_size`` crash
"""

import asyncio
from contextlib import asynccontextmanager
from datetime import datetime, timedelta, timezone
from unittest.mock import AsyncMock, MagicMock, patch

import numpy as np
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.routers import worker as worker_module
from app.routers.worker import WORKER_SECRET, router as worker_router


# --------------------------------------------------------------------------- #
# OCR + page timestamp parsing
# --------------------------------------------------------------------------- #

def test_extract_timestamp_parses_dotted_tmd_date():
    from app.services.ocr_service import OCRService

    svc = OCRService()
    # Format printed on TMD radar frames today.
    ts = svc._extract_timestamp_from_text(
        "1997HAT 02.12.2026 15:15:00 CMax Intensity (Horizontal) Polar"
    )
    assert ts == int(datetime(2026, 12, 2, 15, 15, 0, tzinfo=timezone.utc).timestamp())


def test_extract_timestamp_parses_dotted_seconds():
    from app.services.ocr_service import OCRService

    svc = OCRService()
    # OCR sometimes reads the last colon as a dot.
    ts = svc._extract_timestamp_from_text("1997HAT 02.12.2026 14:30.00 CMax Intensity")
    assert ts == int(datetime(2026, 12, 2, 14, 30, 0, tzinfo=timezone.utc).timestamp())


def test_extract_timestamp_rejects_future_year():
    from app.services.ocr_service import OCRService

    svc = OCRService()
    # Issue #370: a misread year (2036) must not poison the station cache.
    assert svc._extract_timestamp_from_text("1997KKN 01.12.2036 05:00:00 CMax Intensity") is None


def test_parse_html_timestamp_allows_space_after_v_equals():
    from app.services.tmd_radar_processor import TMDRadarProcessor

    html = '<meta property="og:image" content="https://weather.tmd.go.th/hyi/hyi240_edit2.php?v= 261202_2230" />'
    dt = TMDRadarProcessor.parse_html_timestamp(html)
    # 22:30 Bangkok == 15:30 UTC
    assert dt == datetime(2026, 12, 2, 15, 30, tzinfo=timezone.utc)


# --------------------------------------------------------------------------- #
# Worker fan-out
# --------------------------------------------------------------------------- #

@pytest.fixture
def client():
    _app = FastAPI()
    _app.include_router(worker_router)
    return TestClient(_app)


@pytest.fixture
def allowed_repo():
    mock_repo = AsyncMock()
    mock_repo.get_system_settings.return_value = {"emergency_shutdown": False}

    @asynccontextmanager
    async def mock_context():
        yield mock_repo

    with patch("app.dependencies.get_repo_context", side_effect=mock_context):
        yield mock_repo


def _headers():
    return {"X-Worker-Secret": WORKER_SECRET}


@pytest.mark.asyncio
async def test_fetch_tmd_radar_fans_out_one_task_per_station(client, allowed_repo, monkeypatch):
    async def fake_codes():
        return ["hyi", "kkn240", "srt"]

    enqueued_paths = []

    async def fake_enqueue(self, endpoint_path, payload, in_seconds=0):
        enqueued_paths.append(endpoint_path)
        return f"projects/p/locations/l/queues/q/tasks/{endpoint_path}"

    monkeypatch.setattr("app.scheduler_tasks.get_radar_station_codes", fake_codes)
    monkeypatch.setattr(
        "app.services.cloud_tasks.CloudTasksService.enqueue_task", fake_enqueue
    )

    response = client.post("/worker/fetch-tmd-radar", headers=_headers())

    assert response.status_code == 200
    body = response.json()
    assert body["mode"] == "fanout"
    assert body["enqueued"] == 3
    assert body["failed"] == []
    assert enqueued_paths == [
        "worker/fetch-tmd-radar?station=hyi",
        "worker/fetch-tmd-radar?station=kkn240",
        "worker/fetch-tmd-radar?station=srt",
    ]


@pytest.mark.asyncio
async def test_single_station_task_reports_success(client, allowed_repo, monkeypatch):
    async def fake_station(station):
        return {"station": station, "updated": True}

    monkeypatch.setattr("app.scheduler_tasks.fetch_tmd_radar_station", fake_station)

    response = client.post("/worker/fetch-tmd-radar?station=hyi", headers=_headers())

    assert response.status_code == 200
    body = response.json()
    assert body["station"] == "hyi"
    assert body["result"]["updated"] is True


@pytest.mark.asyncio
async def test_single_station_timeout_returns_503_for_retry(client, allowed_repo, monkeypatch):
    monkeypatch.setattr(worker_module, "RADAR_STATION_TIMEOUT_SECONDS", 0.05)

    async def hanging_station(station):
        await asyncio.sleep(10)

    monkeypatch.setattr("app.scheduler_tasks.fetch_tmd_radar_station", hanging_station)

    response = client.post("/worker/fetch-tmd-radar?station=hyi", headers=_headers())

    # 5xx (not 200-skipped) so Cloud Tasks retries this station only.
    assert response.status_code == 503


@pytest.mark.asyncio
async def test_fan_out_falls_back_inline_when_cloud_tasks_missing(
    client, allowed_repo, monkeypatch
):
    async def fake_codes():
        return ["hyi", "srt"]

    async def no_enqueue(self, endpoint_path, payload, in_seconds=0):
        return None

    called = {"count": 0}

    async def fake_batch():
        called["count"] += 1
        return {"total": 2, "succeeded": 2}

    monkeypatch.setattr("app.scheduler_tasks.get_radar_station_codes", fake_codes)
    monkeypatch.setattr(
        "app.services.cloud_tasks.CloudTasksService.enqueue_task", no_enqueue
    )
    # _fan_out_radar_fetch falls back to the module-level routine object.
    monkeypatch.setattr(worker_module, "fetch_tmd_radar_routine", fake_batch)

    response = client.post("/worker/fetch-tmd-radar", headers=_headers())

    assert response.status_code == 200
    assert response.json()["mode"] == "inline"
    assert called["count"] == 1


# --------------------------------------------------------------------------- #
# GIF fallback (regression: UnboundLocalError: fallback_file_size)
# --------------------------------------------------------------------------- #

class _FakeOCR:
    calls = 0

    def __init__(self, *args, **kwargs):
        pass

    async def get_frame_timestamp(self, frame, fallback_ts=None, **kwargs):
        _FakeOCR.calls += 1
        return fallback_ts


@pytest.mark.asyncio
async def test_gif_fallback_saves_frames_and_ocrs_only_newest(monkeypatch):
    from app.services.tmd_radar_processor import TMDRadarProcessor

    processor = TMDRadarProcessor("hyi")

    now = datetime.now(timezone.utc)
    loop_ts = now.replace(minute=(now.minute // 15) * 15, second=0, microsecond=0)
    frames = [np.zeros((800, 800, 3), dtype=np.uint8) for _ in range(6)]

    repo = MagicMock()
    repo.get_latest_radar_cache = AsyncMock(return_value=None)
    repo.get_system_settings = AsyncMock(return_value={"enable_gif_fallback": True})
    repo.set_latest_radar_cache = AsyncMock()
    repo.persist_radar_frames = AsyncMock()
    repo.persist_health_record = AsyncMock()
    repo.get_radar_timestamp_cache = AsyncMock(return_value=None)
    repo.set_radar_timestamp_cache = AsyncMock()

    @asynccontextmanager
    async def fake_repo_context():
        yield repo

    _FakeOCR.calls = 0
    monkeypatch.setattr("app.services.ocr_service.OCRService", _FakeOCR)
    monkeypatch.setattr("app.dependencies.get_repo_context", fake_repo_context)
    monkeypatch.setattr(
        "app.dependencies.get_http_client",
        lambda: MagicMock(get=AsyncMock(side_effect=Exception("offline"))),
    )
    monkeypatch.setattr(processor, "fetch_latest_image_bytes", AsyncMock(return_value=None))
    monkeypatch.setattr(
        processor,
        "fetch_loop_gif_and_extract_frames",
        AsyncMock(return_value=(frames, loop_ts, b"GIF89a")),
    )
    monkeypatch.setattr(
        processor,
        "save_polled_frame",
        AsyncMock(return_value="radar/hyi/frame.webp"),
    )
    monkeypatch.setattr(processor, "cleanup_old_frames", AsyncMock(return_value=0))

    result = await processor.update_radar_cache(force=False)

    assert result["updated"] is True
    repo.set_latest_radar_cache.assert_awaited_once()

    saved_frames = repo.set_latest_radar_cache.await_args.kwargs["frames"]
    assert len(saved_frames) == 6
    # Newest frame uses the page timestamp; older frames step back 15 minutes.
    assert saved_frames[0]["timestamp"] == int(loop_ts.timestamp())
    assert saved_frames[1]["timestamp"] == int(loop_ts.timestamp()) - 900

    # The page timestamp is authoritative: no OCR round-trip in the fallback path.
    assert _FakeOCR.calls == 0
    assert processor.save_polled_frame.await_count == 6


@pytest.mark.asyncio
async def test_future_dated_cache_entry_is_dropped(monkeypatch):
    from app.services.tmd_radar_processor import TMDRadarProcessor

    processor = TMDRadarProcessor("kkn240")

    now_ts = int(datetime.now(timezone.utc).timestamp())
    loop_ts = datetime.fromtimestamp(now_ts, timezone.utc).replace(second=0, microsecond=0)
    frames = [np.zeros((800, 800, 3), dtype=np.uint8) for _ in range(6)]

    poisoned = {"url": "radar/kkn240/old.webp", "timestamp": now_ts + 315_000_000}
    repo = MagicMock()
    repo.get_latest_radar_cache = AsyncMock(
        return_value={"frames": [poisoned], "last_gif_fallback_time": 0.0}
    )
    repo.get_system_settings = AsyncMock(return_value={"enable_gif_fallback": True})
    repo.set_latest_radar_cache = AsyncMock()
    repo.persist_radar_frames = AsyncMock()
    repo.persist_health_record = AsyncMock()
    repo.get_radar_timestamp_cache = AsyncMock(return_value=None)
    repo.set_radar_timestamp_cache = AsyncMock()

    @asynccontextmanager
    async def fake_repo_context():
        yield repo

    monkeypatch.setattr("app.services.ocr_service.OCRService", _FakeOCR)
    monkeypatch.setattr("app.dependencies.get_repo_context", fake_repo_context)
    monkeypatch.setattr(
        "app.dependencies.get_http_client",
        lambda: MagicMock(get=AsyncMock(side_effect=Exception("offline"))),
    )
    monkeypatch.setattr(processor, "fetch_latest_image_bytes", AsyncMock(return_value=None))
    monkeypatch.setattr(
        processor,
        "fetch_loop_gif_and_extract_frames",
        AsyncMock(return_value=(frames, loop_ts, b"GIF89a")),
    )
    monkeypatch.setattr(processor, "save_polled_frame", AsyncMock(return_value="radar/x.webp"))
    monkeypatch.setattr(processor, "cleanup_old_frames", AsyncMock(return_value=0))
    # Ignore any throttle state left by other tests.
    TMDRadarProcessor._last_cleanup_run.clear()

    await processor.update_radar_cache(force=False)

    saved_frames = repo.set_latest_radar_cache.await_args.kwargs["frames"]
    assert saved_frames, "expected frames to be written"
    assert all(f["timestamp"] <= now_ts + 300 for f in saved_frames)
    assert all(f["url"] != poisoned["url"] for f in saved_frames)


@pytest.mark.asyncio
async def test_batch_routine_can_be_limited_to_one_station(monkeypatch):
    from app import scheduler_tasks

    calls = []

    async def fake_station(station):
        calls.append(station)
        return {"station": station, "updated": True}

    repo = MagicMock()
    repo.record_cron_run = AsyncMock()

    @asynccontextmanager
    async def fake_repo_context():
        yield repo

    monkeypatch.setattr(scheduler_tasks, "fetch_tmd_radar_station", fake_station)
    monkeypatch.setattr(scheduler_tasks, "get_repo_context", fake_repo_context)

    result = await scheduler_tasks.fetch_tmd_radar_routine(stations=["hyi"])

    assert calls == ["hyi"]
    assert result["total"] == 1
    assert result["succeeded"] == 1


@pytest.mark.asyncio
async def test_batch_routine_reports_per_station_reason(monkeypatch):
    """#383: legacy stations map stays, station_details carries the reason."""
    from app import scheduler_tasks

    outcomes = {
        "chn": {"station": "chn", "updated": True, "error": None,
                "last_frame_timestamp": "2026-12-11T03:45:00+00:00"},
        "cmp": {"station": "cmp", "updated": False, "error": None, "reason": "fresh",
                "last_frame_timestamp": "2026-12-11T03:45:00+00:00"},
        "hyi": {"station": "hyi", "updated": False, "error": None, "reason": "unchanged",
                "last_frame_timestamp": "2026-12-11T03:30:00+00:00"},
        "tak": {"station": "tak", "updated": False, "error": "boom"},
    }

    async def fake_station(station):
        return outcomes[station]

    repo = MagicMock()
    repo.record_cron_run = AsyncMock()

    @asynccontextmanager
    async def fake_repo_context():
        yield repo

    monkeypatch.setattr(scheduler_tasks, "fetch_tmd_radar_station", fake_station)
    monkeypatch.setattr(scheduler_tasks, "get_repo_context", fake_repo_context)

    result = await scheduler_tasks.fetch_tmd_radar_routine(
        stations=["chn", "cmp", "hyi", "tak"]
    )

    assert result["total"] == 4
    assert result["succeeded"] == 1
    assert result["failed"] == 1
    assert result["skipped"] == 2
    # Legacy map is unchanged for existing consumers.
    assert result["stations"] == {
        "chn": "ok",
        "cmp": "ok",
        "hyi": "ok",
        "tak": "error: boom",
    }
    details = result["station_details"]
    assert details["chn"] == {
        "status": "ok", "reason": "updated", "updated": True, "error": None,
        "last_frame_timestamp": "2026-12-11T03:45:00+00:00",
    }
    assert details["cmp"]["reason"] == "fresh"
    assert details["hyi"]["reason"] == "unchanged"
    assert details["tak"] == {
        "status": "error", "reason": "error", "updated": False, "error": "boom",
        "last_frame_timestamp": None,
    }
