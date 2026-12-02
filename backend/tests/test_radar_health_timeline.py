# backend/tests/test_radar_health_timeline.py

import pytest
import pytest_asyncio
from datetime import datetime, timezone, timedelta
from fastapi import FastAPI
from httpx import AsyncClient, ASGITransport
from sqlalchemy.ext.asyncio import create_async_engine, AsyncSession, async_sessionmaker
from sqlalchemy.pool import StaticPool

from app.models import Base, RadarStationHealth, RadarStationModel
from app.routers.admin_radar import router as admin_radar_router
from app.routers.admin_radar_health import compute_status
from app.repositories.sqlite import SQLiteLocationRepository
from app.dependencies import get_repo_context


app = FastAPI()
app.include_router(admin_radar_router, prefix="/api/v1/admin/radar")


@pytest_asyncio.fixture
async def test_session():
    engine = create_async_engine(
        "sqlite+aiosqlite:///:memory:",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
        echo=False
    )
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)

    session_factory = async_sessionmaker(engine, expire_on_commit=False, class_=AsyncSession)
    async with session_factory() as session:
        yield session

    await engine.dispose()


@pytest_asyncio.fixture
async def client():
    engine = create_async_engine(
        "sqlite+aiosqlite:///:memory:",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
        echo=False
    )
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)

    session_factory = async_sessionmaker(engine, expire_on_commit=False, class_=AsyncSession)

    async def override_get_db():
        async with session_factory() as session:
            yield session

    from app.core.admin_auth import require_admin_secret
    from app.routers.admin_radar import get_async_db as admin_get_db
    from app.routers.admin_radar_health import get_async_db as health_get_db
    from app.dependencies import get_location_repo
    app.dependency_overrides[admin_get_db] = override_get_db
    app.dependency_overrides[health_get_db] = override_get_db
    app.dependency_overrides[require_admin_secret] = lambda: None

    async def override_get_location_repo():
        async with session_factory() as session:
            yield SQLiteLocationRepository(session)

    app.dependency_overrides[get_location_repo] = override_get_location_repo

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as ac:
        yield ac, session_factory

    app.dependency_overrides.clear()
    await engine.dispose()


def test_status_thresholds():
    """Verify online/delayed/offline/no_data cutoffs."""
    # <= 30m -> online
    assert compute_status(0) == "online"
    assert compute_status(15) == "online"
    assert compute_status(30) == "online"

    # 31-60m -> delayed
    assert compute_status(31) == "delayed"
    assert compute_status(45) == "delayed"
    assert compute_status(60) == "delayed"

    # > 60m -> offline
    assert compute_status(61) == "offline"
    assert compute_status(120) == "offline"
    assert compute_status(999) == "offline"

    # missing/None -> no_data
    assert compute_status(None) == "no_data"


@pytest.mark.asyncio
async def test_persist_health_record(test_session):
    """Insert and retrieve a RadarStationHealth record via repository."""
    repo = SQLiteLocationRepository(test_session)
    now = datetime.now(timezone.utc)

    await repo.persist_health_record(
        station_code="kkn240",
        polled_at=now,
        latency_minutes=18,
        status="online"
    )

    records = await repo.get_health_timeline(station_code="kkn240", hours=24)
    assert len(records) == 1
    assert records[0]["station_code"] == "kkn240"
    assert records[0]["latency_minutes"] == 18
    assert records[0]["status"] == "online"


@pytest.mark.asyncio
async def test_health_timeline_endpoint_returns_96_buckets(client):
    """GET /api/v1/admin/radar/health-timeline returns 96 15-minute bucket slots per station over 24h."""
    ac, session_factory = client

    # Seed one station
    async with session_factory() as session:
        station = RadarStationModel(
            code="kkn240",
            name="Khon Kaen (240km)",
            static_image_url="http://example.com/kkn240.png",
            center_lat=16.43,
            center_lng=102.83,
            lat_max=18.5,
            lat_min=14.3,
            lng_min=100.7,
            lng_max=104.9,
            is_active=1
        )
        session.add(station)
        await session.commit()

    res = await ac.get("/api/v1/admin/radar/health-timeline")
    assert res.status_code == 200
    data = res.json()
    assert data["status"] == "ok"
    assert data["total_buckets"] == 96
    assert data["bucket_minutes"] == 15
    assert len(data["stations"]) >= 1

    kkn = next((s for s in data["stations"] if s["code"] == "kkn240"), None)
    assert kkn is not None
    assert len(kkn["segments"]) == 96
    assert kkn["segments"][0]["bucket_index"] == 0
    assert kkn["segments"][95]["bucket_index"] == 95


@pytest.mark.asyncio
async def test_no_data_bucket(client):
    """Station with no polls returns 'no_data' for all segments."""
    ac, session_factory = client

    async with session_factory() as session:
        station = RadarStationModel(
            code="skn240",
            name="Sakon Nakhon (240km)",
            static_image_url="http://example.com/skn240.png",
            center_lat=17.15,
            center_lng=104.13,
            lat_max=19.2,
            lat_min=15.0,
            lng_min=102.0,
            lng_max=106.2,
            is_active=1
        )
        session.add(station)
        await session.commit()

    res = await ac.get("/api/v1/admin/radar/health-timeline?station_code=skn240")
    assert res.status_code == 200
    data = res.json()
    assert len(data["stations"]) == 1
    skn = data["stations"][0]
    assert len(skn["segments"]) == 96
    for seg in skn["segments"]:
        assert seg["status"] == "no_data"
        assert seg["latency_minutes"] is None
        assert seg["polled_at"] is None


@pytest.mark.asyncio
async def test_health_timeline_segmented_statuses(client):
    """Verify that persisted records map to correct bucket slots and statuses in timeline."""
    ac, session_factory = client
    now = datetime.now(timezone.utc)

    # Align with current 15-minute window bucket to ensure rec1 is deterministically in index 95
    minute_base = now.replace(minute=(now.minute // 15) * 15, second=0, microsecond=0)

    async with session_factory() as session:
        station = RadarStationModel(
            code="kkn240",
            name="Khon Kaen (240km)",
            static_image_url="http://example.com/kkn240.png",
            center_lat=16.43,
            center_lng=102.83,
            lat_max=18.5,
            lat_min=14.3,
            lng_min=100.7,
            lng_max=104.9,
            is_active=1
        )
        session.add(station)

        # 1. Online record in current bucket (index 95)
        rec1 = RadarStationHealth(
            station_code="kkn240",
            polled_at=(minute_base + timedelta(minutes=2)).replace(tzinfo=None),
            latency_minutes=15,
            status="online"
        )
        # 2. Delayed record 1 hour ago
        rec2 = RadarStationHealth(
            station_code="kkn240",
            polled_at=(minute_base - timedelta(hours=1) + timedelta(minutes=2)).replace(tzinfo=None),
            latency_minutes=45,
            status="delayed"
        )
        # 3. Offline record 3 hours ago
        rec3 = RadarStationHealth(
            station_code="kkn240",
            polled_at=(minute_base - timedelta(hours=3) + timedelta(minutes=2)).replace(tzinfo=None),
            latency_minutes=90,
            status="offline"
        )
        session.add_all([rec1, rec2, rec3])
        await session.commit()

    res = await ac.get("/api/v1/admin/radar/health-timeline?station_code=kkn240")
    assert res.status_code == 200
    data = res.json()
    kkn = data["stations"][0]

    # Verify latest bucket (index 95) contains online status
    latest_seg = kkn["segments"][-1]
    assert latest_seg["status"] == "online"
    assert latest_seg["latency_minutes"] == 15

    statuses = [s["status"] for s in kkn["segments"]]
    assert "online" in statuses
    assert "delayed" in statuses
    assert "offline" in statuses
    assert "no_data" in statuses
    assert kkn["uptime_percentage"] is not None


@pytest.mark.asyncio
async def test_health_timeline_reconciles_stale_cache_as_offline(client):
    """If cache is stale (>60m), current bucket and subsequent segments evaluate to offline, avoiding 100% false uptime."""
    ac, session_factory = client
    now = datetime.now(timezone.utc)
    stale_ts = (now - timedelta(hours=5)).timestamp()

    async with session_factory() as session:
        station = RadarStationModel(
            code="cmp",
            name="Chumphon (240km)",
            static_image_url="http://example.com/cmp.png",
            center_lat=10.5,
            center_lng=99.1,
            lat_max=12.5,
            lat_min=8.5,
            lng_min=97.0,
            lng_max=101.0,
            is_active=1
        )
        session.add(station)

        repo = SQLiteLocationRepository(session)
        # Put 1 old health record from 5 hours ago (when it was online)
        await repo.persist_health_record(
            station_code="cmp",
            polled_at=now - timedelta(hours=5),
            latency_minutes=5,
            status="online"
        )
        # Put stale cache from 5 hours ago
        await repo.set_latest_radar_cache(
            station_code="cmp",
            frames=[{"url": "http://example.com/frame.png", "timestamp": stale_ts}],
            last_gif_fallback_time=0.0
        )
        await session.commit()

    res = await ac.get("/api/v1/admin/radar/health-timeline?station_code=cmp")
    assert res.status_code == 200
    data = res.json()
    cmp_st = data["stations"][0]

    # Present bucket (index 95) MUST be offline because frame is 5h old (>60m)
    assert cmp_st["segments"][-1]["status"] == "offline"
    # Uptime percentage MUST NOT be 100%
    assert cmp_st["uptime_percentage"] < 50.0


@pytest.mark.asyncio
async def test_health_timeline_disabled_cmi240(client):
    """cmi240 is permanently disabled by TMD and should evaluate to offline with 0% uptime."""
    ac, session_factory = client

    async with session_factory() as session:
        station = RadarStationModel(
            code="cmi240",
            name="Chiang Mai (240km)",
            static_image_url="http://example.com/cmi.png",
            center_lat=18.8,
            center_lng=98.9,
            lat_max=20.0,
            lat_min=17.0,
            lng_min=97.0,
            lng_max=100.0,
            is_active=1
        )
        session.add(station)
        await session.commit()

    res = await ac.get("/api/v1/admin/radar/health-timeline?station_code=cmi240")
    assert res.status_code == 200
    data = res.json()
    cmi = data["stations"][0]

    assert cmi["segments"][-1]["status"] == "offline"
    assert cmi["uptime_percentage"] == 0.0


@pytest.mark.asyncio
async def test_health_timeline_evaluates_delayed_cache_as_delayed(client):
    """If cache latency is 45m (31-60m), current bucket MUST evaluate to delayed (amber), NOT offline (red)."""
    ac, session_factory = client
    now = datetime.now(timezone.utc)
    delayed_ts = (now - timedelta(minutes=45)).timestamp()

    async with session_factory() as session:
        station = RadarStationModel(
            code="hyi",
            name="Hat Yai (240km)",
            static_image_url="http://example.com/hyi.png",
            center_lat=7.0,
            center_lng=100.5,
            lat_max=9.0,
            lat_min=5.0,
            lng_min=98.0,
            lng_max=102.0,
            is_active=1
        )
        session.add(station)

        repo = SQLiteLocationRepository(session)
        # Put cache from 45 min ago
        await repo.set_latest_radar_cache(
            station_code="hyi",
            frames=[{"url": "http://example.com/hyi.png", "timestamp": delayed_ts}],
            last_gif_fallback_time=0.0
        )
        await session.commit()

    res = await ac.get("/api/v1/admin/radar/health-timeline?station_code=hyi")
    assert res.status_code == 200
    data = res.json()
    hyi = data["stations"][0]

    # Present bucket MUST evaluate to "delayed", not "offline"
    assert hyi["segments"][-1]["status"] == "delayed"


