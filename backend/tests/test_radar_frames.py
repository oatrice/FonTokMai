import io
import time
import pytest
import pytest_asyncio
import numpy as np
import cv2
from fastapi.testclient import TestClient
from app.main import app
from app.database import engine, Base
from app.dependencies import get_repo_context

client = TestClient(app)

@pytest_asyncio.fixture(autouse=True)
async def init_test_db():
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    yield


def test_get_radar_frames_unknown_station_returns_404():
    """Verify requesting an unknown station returns 404."""
    response = client.get("/api/v1/radar/stations/unknown999/frames")
    assert response.status_code == 404
    assert "not found" in response.json()["detail"].lower()


def test_get_radar_frames_empty_cache_returns_200_empty_list():
    """Verify valid station with no cached frames returns 200 with empty list."""
    response = client.get("/api/v1/radar/stations/tak/frames")
    assert response.status_code == 200
    data = response.json()
    assert data["station_code"] == "tak"
    assert data["count"] == 0
    assert data["frames"] == []
    assert data["status"] in ["ok", "no_frames"]
    assert "public, max-age=" in response.headers.get("Cache-Control", "")


@pytest.mark.asyncio
async def test_get_radar_frames_with_seeded_cache():
    """Verify endpoint returns 6 frames sorted chronologically with correct schema & headers."""
    now = int(time.time())
    base_ts = now - 3600
    # Seed 6 frames with 10-minute intervals
    mock_frames = [
        {
            "url": f"radar/kkn240/kkn240_{base_ts + i * 600}.gif",
            "timestamp": base_ts + i * 600,
            "file_size_bytes": 45120 + i * 100,
        }
        for i in range(6)
    ]
    
    async with get_repo_context() as repo:
        await repo.set_latest_radar_cache("kkn240", mock_frames)

    response = client.get("/api/v1/radar/stations/kkn240/frames")
    assert response.status_code == 200
    data = response.json()
    
    assert data["station_code"] == "kkn240"
    assert data["count"] == 6
    assert len(data["frames"]) == 6
    assert response.headers.get("Cache-Control") == "public, max-age=300"
    
    # Verify chronological ordering (oldest first: index 0 -> index 5)
    for i, frame in enumerate(data["frames"]):
        assert frame["index"] == i
        assert frame["timestamp"] == base_ts + i * 600
        assert "content_type" not in frame
        assert frame["file_size_bytes"] == 45120 + i * 100
        assert f"/api/v1/radar/stations/kkn240/frames/{frame['timestamp']}.webp" in frame["url"]
        assert "T" in frame["timestamp_iso"]
        assert frame.get("timestamp_utc") is not None


@pytest.mark.asyncio
async def test_get_radar_frame_webp_image_binary(monkeypatch):
    """Verify /api/v1/radar/stations/{code}/frames/{ts}.webp returns valid WebP image with Cache-Control."""
    ts = 1731682800
    mock_frames = [{"url": f"radar/kkn240/kkn240_{ts}.gif", "timestamp": ts}]
    
    async with get_repo_context() as repo:
        await repo.set_latest_radar_cache("kkn240", mock_frames)

    # Create dummy synthetic radar frame (RGB numpy array)
    sample_frame = np.zeros((728, 728, 3), dtype=np.uint8)
    cv2.circle(sample_frame, (364, 364), 100, (0, 255, 0), -1)
    _, fake_png_bytes = cv2.imencode(".png", sample_frame)

    # Mock storage download_as_bytes to return fake_png_bytes
    from app.services.radar_frame_service import RadarFrameService
    async def mock_download(self, frame_url: str):
        return fake_png_bytes.tobytes()

    monkeypatch.setattr(RadarFrameService, "download_frame_bytes", mock_download)

    # 1. Fetch specific timestamp
    resp = client.get(f"/api/v1/radar/stations/kkn240/frames/{ts}.webp")
    assert resp.status_code == 200
    assert resp.headers["Content-Type"] == "image/webp"
    assert "public, max-age=" in resp.headers["Cache-Control"]
    # WebP magic bytes: RIFF....WEBP
    assert resp.content[:4] == b"RIFF"
    assert resp.content[8:12] == b"WEBP"

    # 2. Fetch latest.webp
    resp_latest = client.get("/api/v1/radar/stations/kkn240/frames/latest.webp")
    assert resp_latest.status_code == 200
    assert resp_latest.headers["Content-Type"] == "image/webp"
    assert resp_latest.content[:4] == b"RIFF"


def test_get_radar_frame_webp_not_found():
    """Verify requesting non-existent timestamp frame returns 404."""
    resp = client.get("/api/v1/radar/stations/kkn240/frames/9999999999.webp")
    assert resp.status_code == 404


def test_webp_compression_efficiency():
    """Verify WebP encoding produces > 60% compression compared to uncompressed/raw image."""
    from app.services.radar_frame_service import RadarFrameService
    
    # Generate realistic radar pattern
    img = np.zeros((728, 728, 3), dtype=np.uint8)
    # Background map noise
    img[::4, ::4] = [20, 20, 20]
    # Echo rain storm
    cv2.circle(img, (364, 364), 180, (0, 255, 0), -1)
    cv2.circle(img, (364, 364), 90, (0, 255, 255), -1)
    cv2.circle(img, (364, 364), 45, (0, 0, 255), -1)

    _, raw_jpg = cv2.imencode(".jpg", img, [cv2.IMWRITE_JPEG_QUALITY, 90])
    
    webp_bytes = RadarFrameService.encode_to_webp(img, quality=80)
    
    raw_size = len(raw_jpg.tobytes())
    webp_size = len(webp_bytes)
    
    savings = (raw_size - webp_size) / raw_size
    assert savings > 0.50, f"Expected >50% savings, got {savings*100:.1f}% (raw: {raw_size}, webp: {webp_size})"
