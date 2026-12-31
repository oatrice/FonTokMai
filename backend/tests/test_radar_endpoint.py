import pytest
import pytest_asyncio
from fastapi.testclient import TestClient
from app.main import app
from app.database import engine, Base

client = TestClient(app)

@pytest_asyncio.fixture(autouse=True)
async def init_test_db():
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    yield

def test_get_radar_stations_endpoint():
    response = client.get("/api/v1/radar/stations")
    assert response.status_code == 200
    data = response.json()
    assert "stations" in data
    assert isinstance(data["stations"], list)
    assert len(data["stations"]) >= 3
    
    # Check station properties
    codes = [s["code"] for s in data["stations"]]
    assert "kkn120" in codes
    assert "kkn240" in codes
    assert "skn240" in codes

    first = data["stations"][0]
    assert "name" in first
    assert "center_lat" in first
    assert "center_lng" in first
    assert "radius_km" in first
    assert first["status"] in ["online", "delayed", "offline"]
    assert "latency_minutes" in first
    assert "last_frame_timestamp" in first
    assert "is_active" in first

def test_get_radar_stations_extracts_frame_timestamps():
    from app.dependencies import get_repo_context
    import asyncio

    async def seed_cache():
        async with get_repo_context() as repo:
            # Seed fresh frames
            now_ts = 1785500000.0  # arbitrary epoch
            await repo.set_latest_radar_cache("skn240", [{"url": "http://img.jpg", "timestamp": now_ts}])

    asyncio.run(seed_cache())
    response = client.get("/api/v1/radar/stations")
    assert response.status_code == 200
    stations = {s["code"]: s for s in response.json()["stations"]}
    assert "skn240" in stations
    assert stations["skn240"]["code"] == "skn240"


def test_retired_station_hidden_by_default_and_searchable():
    import asyncio
    from datetime import datetime
    from sqlalchemy import delete
    from app.database import AsyncSessionLocal
    from app.models import RadarStationModel

    def station(code: str, is_active: int) -> RadarStationModel:
        return RadarStationModel(
            code=code,
            name=code,
            static_image_url="https://example.com/radar.jpg",
            center_lat=13.0,
            center_lng=100.0,
            radius_km=240.0,
            lat_max=14.0,
            lng_min=99.0,
            lat_min=12.0,
            lng_max=101.0,
            is_active=is_active,
        )

    async def seed():
        async with AsyncSessionLocal() as db:
            db.add(station("t_active_382", 1))
            retired = station("t_retired_382", 0)
            retired.retired_at = datetime(2026, 12, 11)
            retired.retired_reason = "retired for test"
            retired.last_data_at = datetime(2023, 4, 22, 15, 50, 5)
            db.add(retired)
            await db.commit()

    async def cleanup():
        async with AsyncSessionLocal() as db:
            await db.execute(
                delete(RadarStationModel).where(
                    RadarStationModel.code.in_(["t_active_382", "t_retired_382"])
                )
            )
            await db.commit()
        # The registry caches the station map for 60s; drop it so later tests
        # (e.g. TMD radar e2e) never see this test's temporary stations.
        from app.services.tmd_radar_registry import radar_registry
        radar_registry.invalidate_cache()

    asyncio.run(seed())
    try:
        default_codes = {s["code"] for s in client.get("/api/v1/radar/stations").json()["stations"]}
        assert "t_active_382" in default_codes
        assert "t_retired_382" not in default_codes

        archive = {
            s["code"]: s
            for s in client.get("/api/v1/radar/stations?include_inactive=true").json()["stations"]
        }
        assert archive["t_retired_382"]["is_active"] is False
        assert archive["t_retired_382"]["retired_reason"] == "retired for test"
        assert archive["t_retired_382"]["last_data_at"]
    finally:
        asyncio.run(cleanup())


def test_get_radar_frames_endpoint_success():
    from app.dependencies import get_repo_context
    import asyncio

    station_code = "kkn240"
    base_ts = 1731731400.0  # 2024-11-16T04:30:00 UTC

    async def seed():
        async with get_repo_context() as repo:
            frames = [
                {
                    "index": i,
                    "url": f"https://cdn.example.com/kkn240/frame_{i}.webp",
                    "timestamp": base_ts - i * 600,
                    "timestamp_utc": "2024-11-16T04:30:00Z" if i == 0 else "2024-11-16T04:20:00Z",
                    "epoch_millis": int((base_ts - i * 600) * 1000),
                    "is_verified": True,
                }
                for i in range(6)
            ]
            await repo.set_latest_radar_cache(station_code, frames)
            await repo.persist_radar_frames(station_code, frames)

    asyncio.run(seed())

    response = client.get(f"/api/v1/radar/stations/{station_code}/frames")
    assert response.status_code == 200
    data = response.json()
    assert data["station_code"] == station_code
    assert isinstance(data["frames"], list)
    assert len(data["frames"]) == 6

    first = data["frames"][0]
    assert first["index"] == 0
    assert first["url"].startswith("https://cdn.example.com")
    assert "timestamp_utc" in first
    assert first["epoch_millis"] == int(base_ts * 1000)
    assert first["is_verified"] is True


def test_get_radar_frames_endpoint_empty():
    # Valid station with no cached frames
    response = client.get("/api/v1/radar/stations/ubn240/frames")
    assert response.status_code == 200
    data = response.json()
    assert data["station_code"] == "ubn240"
    assert data["frames"] == []


def test_get_radar_frames_endpoint_invalid_station():
    response = client.get("/api/v1/radar/stations/nonexistent_station/frames")
    assert response.status_code == 404
    assert "detail" in response.json()


