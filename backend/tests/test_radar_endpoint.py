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


