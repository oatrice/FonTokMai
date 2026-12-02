"""
Tests for rain alert history persistence and admin visibility (Issues #348, #349).

RED phase: these tests describe the RainAlertLog model, the isolated GCS
snapshot service, and the admin history endpoint that mints fresh signed URLs
at read time (never storing expiring URLs in the database).
"""

from datetime import datetime, timedelta, timezone

import pytest
import pytest_asyncio
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine
from sqlalchemy.pool import StaticPool

from app.database import Base
from app.models import RainAlertLog


def _engine():
    return create_async_engine(
        "sqlite+aiosqlite:///:memory:",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
        echo=False,
    )


@pytest_asyncio.fixture
async def session_factory():
    engine = _engine()
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)

    factory = async_sessionmaker(engine, expire_on_commit=False, class_=AsyncSession)
    yield factory
    await engine.dispose()


# ─── Model ────────────────────────────────────────────────────────────────────


@pytest.mark.asyncio
async def test_rain_alert_log_persists_all_fields(session_factory):
    triggered_at = datetime(2026, 12, 2, 7, 30, 0)

    async with session_factory() as session:
        session.add(
            RainAlertLog(
                station_id="kkn120",
                triggered_at=triggered_at,
                rain_level=12.5,
                storage_path="radar_snapshots/kkn120_1764663000.webp",
                evaluation_json='{"max_rain": 12.5}',
            )
        )
        await session.commit()

        stored = (await session.get(RainAlertLog, 1))

    assert stored is not None
    assert stored.station_id == "kkn120"
    assert stored.triggered_at == triggered_at
    assert stored.rain_level == 12.5
    assert stored.storage_path == "radar_snapshots/kkn120_1764663000.webp"
    assert stored.evaluation_json == '{"max_rain": 12.5}'


@pytest.mark.asyncio
async def test_rain_alert_log_allows_missing_snapshot(session_factory):
    async with session_factory() as session:
        session.add(
            RainAlertLog(
                station_id="svp240",
                triggered_at=datetime(2026, 12, 2, 8, 0, 0),
                rain_level=3.0,
                storage_path=None,
            )
        )
        await session.commit()
        stored = await session.get(RainAlertLog, 1)

    assert stored.storage_path is None


# ─── Snapshot service ─────────────────────────────────────────────────────────


@pytest.mark.asyncio
async def test_save_radar_snapshot_returns_storage_path(monkeypatch):
    from app.services import radar_snapshot_service as svc

    uploaded = {}

    class FakeBlob:
        def upload_from_string(self, data, content_type=None):
            uploaded["data"] = data
            uploaded["content_type"] = content_type

    class FakeBucket:
        def blob(self, name):
            uploaded["name"] = name
            return FakeBlob()

    class FakeClient:
        def bucket(self, name):
            uploaded["bucket"] = name
            return FakeBucket()

    monkeypatch.setattr(svc, "_get_storage_client", lambda: FakeClient())

    path = await svc.save_radar_snapshot("kkn120", b"webp-bytes", triggered_at=datetime(2026, 12, 2, 9, 0, 0))

    assert path is not None
    assert path.startswith("radar_snapshots/kkn120_")
    assert path.endswith(".webp")
    assert uploaded["data"] == b"webp-bytes"
    assert uploaded["content_type"] == "image/webp"


@pytest.mark.asyncio
async def test_save_radar_snapshot_swallows_storage_errors(monkeypatch):
    from app.services import radar_snapshot_service as svc

    def _boom():
        raise RuntimeError("no credentials")

    monkeypatch.setattr(svc, "_get_storage_client", _boom)

    assert await svc.save_radar_snapshot("kkn120", b"webp-bytes") is None


@pytest.mark.asyncio
async def test_generate_signed_url_returns_none_on_failure(monkeypatch):
    from app.services import radar_snapshot_service as svc

    def _boom():
        raise RuntimeError("signing unavailable")

    monkeypatch.setattr(svc, "_get_storage_client", _boom)

    assert await svc.generate_signed_url("radar_snapshots/kkn120_1.webp") is None


# ─── Admin endpoint ───────────────────────────────────────────────────────────


@pytest_asyncio.fixture
async def client(session_factory, monkeypatch):
    from app.routers import admin_rain_alerts
    from app.routers.admin_rain_alerts import router as alerts_router

    app = FastAPI()
    app.include_router(alerts_router, prefix="/api/admin")

    async def override_get_db():
        async with session_factory() as session:
            yield session

    from app.core.admin_auth import require_admin_secret

    app.dependency_overrides[admin_rain_alerts.get_async_db] = override_get_db
    app.dependency_overrides[require_admin_secret] = lambda: None

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as ac:
        yield ac

    app.dependency_overrides.clear()


@pytest.mark.asyncio
async def test_admin_history_returns_fresh_signed_urls(client, session_factory, monkeypatch):
    from app.routers import admin_rain_alerts

    now = datetime.now(timezone.utc).replace(tzinfo=None)
    async with session_factory() as session:
        session.add_all(
            [
                RainAlertLog(
                    station_id="kkn120",
                    triggered_at=now - timedelta(hours=2),
                    rain_level=18.0,
                    storage_path="radar_snapshots/kkn120_a.webp",
                    evaluation_json='{"max_rain": 18.0}',
                ),
                RainAlertLog(
                    station_id="svp240",
                    triggered_at=now - timedelta(hours=1),
                    rain_level=4.5,
                    storage_path=None,
                ),
            ]
        )
        await session.commit()

    async def fake_signer(path, ttl_seconds=3600):
        return f"https://storage.example/{path}?ttl={ttl_seconds}"

    monkeypatch.setattr(admin_rain_alerts, "generate_signed_url", fake_signer)

    response = await client.get("/api/admin/rain-alert-log")

    assert response.status_code == 200
    items = response.json()["items"]
    assert len(items) == 2
    # Newest first
    assert items[0]["station_id"] == "svp240"
    assert items[0]["snapshot_url"] is None
    assert items[1]["station_id"] == "kkn120"
    assert items[1]["snapshot_url"].startswith("https://storage.example/radar_snapshots/kkn120_a.webp")
    assert items[1]["rain_level"] == 18.0
    assert items[1]["evaluation"] == {"max_rain": 18.0}


@pytest.mark.asyncio
async def test_admin_history_filters_by_station_and_limit(client, session_factory, monkeypatch):
    from app.routers import admin_rain_alerts

    now = datetime.now(timezone.utc).replace(tzinfo=None)
    async with session_factory() as session:
        for idx in range(3):
            session.add(
                RainAlertLog(
                    station_id="kkn120",
                    triggered_at=now - timedelta(minutes=idx),
                    rain_level=5.0 + idx,
                )
            )
        session.add(
            RainAlertLog(
                station_id="svp240",
                triggered_at=now,
                rain_level=9.0,
            )
        )
        await session.commit()

    monkeypatch.setattr(admin_rain_alerts, "generate_signed_url", lambda path, ttl_seconds=3600: None)

    response = await client.get("/api/admin/rain-alert-log", params={"station_id": "kkn120", "limit": 2})

    assert response.status_code == 200
    items = response.json()["items"]
    assert len(items) == 2
    assert {item["station_id"] for item in items} == {"kkn120"}


# ─── Alert path integration (non-fatal) ───────────────────────────────────────


@pytest.mark.asyncio
async def test_persist_rain_alert_snapshot_never_raises(monkeypatch):
    from app import scheduler_tasks

    class FakeLoc:
        latitude = 16.43
        longitude = 102.83
        name = "home"

    async def _boom(*args, **kwargs):
        raise RuntimeError("gcs down")

    monkeypatch.setattr(
        "app.services.radar_snapshot_service.capture_snapshot_for_location", _boom
    )

    await scheduler_tasks._persist_rain_alert_snapshot(
        FakeLoc(), {"endpoint": "tomorrow"}, 5.0, datetime(2026, 12, 2, 10, 0, 0)
    )


@pytest.mark.asyncio
async def test_persist_rain_alert_snapshot_writes_log(monkeypatch):
    from app import scheduler_tasks
    from unittest.mock import AsyncMock, MagicMock, patch

    class FakeLoc:
        latitude = 16.43
        longitude = 102.83
        name = "home"

    async def _capture(lat, lng, triggered_at=None):
        return "kkn120", "radar_snapshots/kkn120_1.webp"

    monkeypatch.setattr(
        "app.services.radar_snapshot_service.capture_snapshot_for_location", _capture
    )

    session = MagicMock()
    session.add = MagicMock()
    session.commit = AsyncMock()
    repo = MagicMock()
    repo.session = session

    from contextlib import asynccontextmanager

    @asynccontextmanager
    async def fake_context():
        yield repo

    monkeypatch.setattr(scheduler_tasks, "get_repo_context", fake_context)

    await scheduler_tasks._persist_rain_alert_snapshot(
        FakeLoc(), {"endpoint": "tomorrow"}, 6.5, datetime(2026, 12, 2, 11, 0, 0)
    )

    assert session.add.call_count == 1
    logged = session.add.call_args.args[0]
    assert isinstance(logged, RainAlertLog)
    assert logged.station_id == "kkn120"
    assert logged.storage_path == "radar_snapshots/kkn120_1.webp"
    assert logged.rain_level == 6.5
    session.commit.assert_awaited_once()
