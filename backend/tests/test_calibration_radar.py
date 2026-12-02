# backend/tests/test_calibration_radar.py
#
# TDD tests for FonMaYang #344: Web Radar Calibration Fine-Tune
# Tests cover:
#   1. GET /stations/{code} — returns single station with calibration fields
#   2. POST /stations — saves calibration fields (quad_offset_lat/lng, quad_scale_lat/lng)
#   3. Schema migration — new columns exist on RadarStationModel after create_all
#   4. Kotlin snippet generator — pure function, correct format and Android code mapping

import pytest
import pytest_asyncio
from fastapi import FastAPI
from httpx import AsyncClient, ASGITransport
from app.models import Base, RadarStationModel
from sqlalchemy.ext.asyncio import create_async_engine, AsyncSession, async_sessionmaker
from sqlalchemy.pool import StaticPool

app = FastAPI()
from app.routers.admin_radar import router as admin_radar_router, get_async_db
app.include_router(admin_radar_router, prefix="/api/v1/admin/radar")


@pytest_asyncio.fixture
async def client():
    engine = create_async_engine(
        "sqlite+aiosqlite:///:memory:",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
        echo=False,
    )
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)

    session_factory = async_sessionmaker(engine, expire_on_commit=False, class_=AsyncSession)

    async def override_get_db():
        async with session_factory() as session:
            yield session

    from app.core.admin_auth import require_admin_secret

    app.dependency_overrides[get_async_db] = override_get_db
    app.dependency_overrides[require_admin_secret] = lambda: None

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as ac:
        yield ac

    app.dependency_overrides.clear()
    await engine.dispose()


# ── Schema tests ────────────────────────────────────────────────────────────────

def test_radar_station_model_has_calibration_columns():
    """RadarStationModel must have the 4 new calibration Float columns."""
    cols = {c.name for c in RadarStationModel.__table__.columns}
    assert "quad_offset_lat" in cols, "Missing column: quad_offset_lat"
    assert "quad_offset_lng" in cols, "Missing column: quad_offset_lng"
    assert "quad_scale_lat" in cols, "Missing column: quad_scale_lat"
    assert "quad_scale_lng" in cols, "Missing column: quad_scale_lng"


# ── GET /stations/{code} tests ───────────────────────────────────────────────

@pytest.mark.asyncio
async def test_get_station_by_code_not_found(client):
    """GET /stations/{code} returns 404 when station does not exist."""
    resp = await client.get("/api/v1/admin/radar/stations/nonexistent_code")
    assert resp.status_code == 404


@pytest.mark.asyncio
async def test_get_station_by_code_returns_station(client):
    """GET /stations/{code} returns station data including calibration fields."""
    # First seed the station via POST /stations
    payload = {
        "code": "kkn240",
        "name": "Khon Kaen (240km) / ขอนแก่น",
        "static_image_url": "https://weather.tmd.go.th/kkn/kkn240_latest.gif",
        "loop_page_url": "https://weather.tmd.go.th/kknLoop.php",
        "loop_gif_url": "https://weather.tmd.go.th/kkn/kknloop.gif",
        "center_lat": 16.43,
        "center_lng": 102.83,
        "radius_km": 240.0,
        "lat_max": 18.59, "lng_min": 100.67, "lat_min": 14.27, "lng_max": 104.99,
        "static_crop_x": 71, "static_crop_y": 29, "static_crop_width": 724, "static_crop_height": 724,
        "loop_crop_x": 71, "loop_crop_y": 29, "loop_crop_width": 724, "loop_crop_height": 724,
        "quad_offset_lat": -0.0540,
        "quad_offset_lng": -0.2260,
        "quad_scale_lat": 1.1020,
        "quad_scale_lng": 1.1400,
    }
    save_resp = await client.post("/api/v1/admin/radar/stations", json=payload)
    assert save_resp.status_code == 200

    # Now fetch by code
    resp = await client.get("/api/v1/admin/radar/stations/kkn240")
    assert resp.status_code == 200
    data = resp.json()
    assert data["code"] == "kkn240"
    assert data["name"] == "Khon Kaen (240km) / ขอนแก่น"
    # Calibration fields present
    assert "calibration" in data
    cal = data["calibration"]
    assert abs(cal["offset_lat"] - (-0.0540)) < 1e-6
    assert abs(cal["offset_lng"] - (-0.2260)) < 1e-6
    assert abs(cal["scale_lat"] - 1.1020) < 1e-6
    assert abs(cal["scale_lng"] - 1.1400) < 1e-6


# ── POST /stations with calibration fields ───────────────────────────────────

@pytest.mark.asyncio
async def test_save_station_with_calibration_fields(client):
    """POST /stations persists calibration fields correctly."""
    payload = {
        "code": "svp240",
        "name": "Bangkok Suvarnabhumi (240km)",
        "static_image_url": "https://weather.tmd.go.th/svp/svp240_latest.jpg",
        "center_lat": 13.6860,
        "center_lng": 100.7486,
        "radius_km": 240.0,
        "lat_max": 15.85, "lng_min": 98.59, "lat_min": 11.53, "lng_max": 102.91,
        "quad_offset_lat": 0.0100,
        "quad_offset_lng": -0.0500,
        "quad_scale_lat": 1.0500,
        "quad_scale_lng": 1.0300,
    }
    resp = await client.post("/api/v1/admin/radar/stations", json=payload)
    assert resp.status_code == 200
    assert resp.json()["status"] == "ok"

    # Verify GET returns the saved calibration
    get_resp = await client.get("/api/v1/admin/radar/stations/svp240")
    assert get_resp.status_code == 200
    cal = get_resp.json()["calibration"]
    assert abs(cal["offset_lat"] - 0.0100) < 1e-6
    assert abs(cal["scale_lng"] - 1.0300) < 1e-6


@pytest.mark.asyncio
async def test_save_station_without_calibration_fields_defaults_to_zero(client):
    """POST /stations without calibration fields → defaults (0.0, 0.0, 1.0, 1.0)."""
    payload = {
        "code": "cmi240",
        "name": "Chiang Mai (240km)",
        "static_image_url": "https://weather.tmd.go.th/cmi/cmi240_latest.jpg",
        "center_lat": 18.77,
        "center_lng": 98.97,
        "radius_km": 240.0,
        "lat_max": 20.93, "lng_min": 96.81, "lat_min": 16.61, "lng_max": 101.13,
        # No calibration fields
    }
    resp = await client.post("/api/v1/admin/radar/stations", json=payload)
    assert resp.status_code == 200

    get_resp = await client.get("/api/v1/admin/radar/stations/cmi240")
    assert get_resp.status_code == 200
    cal = get_resp.json()["calibration"]
    assert cal["offset_lat"] == 0.0
    assert cal["offset_lng"] == 0.0
    assert cal["scale_lat"] == 1.0
    assert cal["scale_lng"] == 1.0


# ── Kotlin snippet generator tests ───────────────────────────────────────────

def _make_snippet(
    backend_code: str,
    name: str,
    lat_max: float, lng_min: float, lat_min: float, lng_max: float,
    center_lat: float, center_lng: float, radius_km: float,
    offset_lat: float, offset_lng: float, scale_lat: float, scale_lng: float,
) -> str:
    """
    Pure function that generates a full RadarStation Kotlin block.
    This is what the frontend snippet generator must produce.
    Imported here for backend-side unit testing of the mapping logic.
    """
    from app.services.calibration_snippet import generate_kotlin_snippet
    return generate_kotlin_snippet(
        backend_code=backend_code, name=name,
        lat_max=lat_max, lng_min=lng_min, lat_min=lat_min, lng_max=lng_max,
        center_lat=center_lat, center_lng=center_lng, radius_km=radius_km,
        offset_lat=offset_lat, offset_lng=offset_lng,
        scale_lat=scale_lat, scale_lng=scale_lng,
    )


def test_kotlin_snippet_maps_hyi_to_hyi240():
    """Backend code 'hyi' must map to Android code 'hyi240' in snippet."""
    snippet = _make_snippet(
        backend_code="hyi", name="Hat Yai / หาดใหญ่",
        lat_max=8.875, lng_min=98.475, lat_min=4.974, lng_max=102.402,
        center_lat=6.9248, center_lng=100.4385, radius_km=240.0,
        offset_lat=0.0, offset_lng=0.0, scale_lat=1.0, scale_lng=1.0,
    )
    assert 'code = "hyi240"' in snippet, f"Expected hyi240 in snippet, got:\n{snippet}"
    assert "hyi\"" not in snippet.replace("hyi240", ""), "Short code 'hyi' must not appear"


def test_kotlin_snippet_kkn240_verified_values():
    """kkn240 snippet must use verified calibration values."""
    snippet = _make_snippet(
        backend_code="kkn240", name="Khon Kaen / ขอนแก่น",
        lat_max=18.59, lng_min=100.67, lat_min=14.27, lng_max=104.99,
        center_lat=16.43, center_lng=102.83, radius_km=240.0,
        offset_lat=-0.0540, offset_lng=-0.2260, scale_lat=1.1020, scale_lng=1.1400,
    )
    assert "offsetLat = -0.0540" in snippet
    assert "offsetLng = -0.2260" in snippet
    assert "scaleLat  = 1.1020" in snippet  # double-space — alignment style in snippet
    assert "scaleLng  = 1.1400" in snippet  # double-space — alignment style in snippet
    assert 'code = "kkn240"' in snippet



def test_kotlin_snippet_maps_chn_to_chn240():
    """Backend code 'chn' (Chainat) must map to Android code 'chn240'."""
    snippet = _make_snippet(
        backend_code="chn", name="Chainat / ชัยนาท",
        lat_max=17.35, lng_min=97.88, lat_min=13.02, lng_max=102.36,
        center_lat=15.1582, center_lng=100.1912, radius_km=240.0,
        offset_lat=0.0, offset_lng=0.0, scale_lat=1.0, scale_lng=1.0,
    )
    assert 'code = "chn240"' in snippet


def test_kotlin_snippet_format_is_full_station_block():
    """Snippet must include full RadarStation block, not just calibration."""
    snippet = _make_snippet(
        backend_code="phs", name="Phitsanulok / พิษณุโลก",
        lat_max=18.94, lng_min=98.11, lat_min=14.62, lng_max=102.43,
        center_lat=16.7828, center_lng=100.2786, radius_km=240.0,
        offset_lat=0.0, offset_lng=0.0, scale_lat=1.0, scale_lng=1.0,
    )
    assert "RadarStation(" in snippet
    assert "BoundingBox(" in snippet
    assert "ProjectionType.AZIMUTHAL" in snippet
    assert "QuadCalibrationOffset(" in snippet
