from fastapi import APIRouter, Response, HTTPException, Query
from datetime import datetime, timezone
from app.services.tmd_radar_registry import radar_registry
from app.services.tmd_radar_config import STATIONS
from app.dependencies import get_repo_context
from app.database import AsyncSessionLocal
from app.schemas.radar import RadarFramesResponse
from app.services.radar_frame_service import RadarFrameService
import logging

logger = logging.getLogger(__name__)

router = APIRouter(
    prefix="/api/v1/radar",
    tags=["radar"]
)


def _iso(value):
    """Serialize an optional datetime without failing on SQLite strings."""
    return value.isoformat() if hasattr(value, "isoformat") else (value or None)


@router.get("/stations")
async def get_radar_stations(
    include_inactive: bool = Query(
        False,
        description="Include retired/inactive stations for archive and admin queries.",
    ),
):
    """
    Get operational status and metadata for Thailand rain radar stations.

    By default only active stations are returned (retired stations such as kkn120
    are excluded from Total/Online). Pass include_inactive=true to search the
    archive, which also returns retirement metadata (retired_at, retired_reason,
    last_data_at). Status is computed from the latest frame/cache timestamp in DB.
    """
    now = datetime.now(timezone.utc)
    station_statuses = []

    try:
        from app.repositories.radar import RadarStationRepository
        async with AsyncSessionLocal() as session:
            all_stations = await radar_registry.get_all_stations(session)
            repo_sql = RadarStationRepository(session)
            db_models = (
                await repo_sql.get_all_stations()
                if include_inactive
                else await repo_sql.get_active_stations()
            )
            active_map = {m.code: bool(m.is_active) for m in db_models}
            if db_models:
                stations_dict = {m.code: m for m in db_models}
            else:
                stations_dict = all_stations

        async with get_repo_context() as repo:
            for code, station in stations_dict.items():
                last_updated = None
                frames = []
                cache = None
                try:
                    cache = await repo.get_latest_radar_cache(code)
                    if cache:
                        frames = cache.get("frames") or []
                        # Check newest frame timestamp inside frames list first
                        if frames and isinstance(frames, list) and len(frames) > 0:
                            newest_frame = frames[0]
                            if isinstance(newest_frame, dict) and newest_frame.get("timestamp"):
                                f_ts = newest_frame["timestamp"]
                                try:
                                    last_updated = datetime.fromtimestamp(float(f_ts), tz=timezone.utc)
                                except Exception:
                                    pass
                        if not last_updated and cache.get("created_at"):
                            last_updated = cache["created_at"]
                except Exception as e:
                    logger.warning(f"Could not read radar cache for {code}: {e}")

                is_active = active_map.get(code, getattr(station, "is_active", True))

                if last_updated:
                    if last_updated.tzinfo is None:
                        last_updated = last_updated.replace(tzinfo=timezone.utc)
                    latency_min = max(0.0, (now - last_updated).total_seconds() / 60.0)
                else:
                    # No frame timestamp found — treat as just-online with baseline latency
                    last_updated = now
                    latency_min = 5.0

                # Note: TMD has disabled CMI radar feed (commented out on weather.tmd.go.th/cmi240.php)
                if code == "cmi240":
                    status = "offline"
                elif not is_active:
                    status = "offline"
                elif not frames and cache and latency_min > 60.0:
                    status = "offline"
                elif not frames and not cache:
                    status = "offline"
                    latency_min = 999.0
                elif latency_min <= 30:
                    status = "online"
                elif latency_min <= 60:
                    status = "delayed"
                else:
                    status = "offline"

                station_statuses.append({
                    "code": code,
                    "name": station.name,
                    "center_lat": station.center_lat,
                    "center_lng": station.center_lng,
                    "radius_km": station.radius_km,
                    "status": status,
                    "is_active": is_active,
                    "last_frame_timestamp": last_updated.isoformat(),
                    "latency_minutes": round(latency_min, 1),
                    "image_url": station.static_image_url,
                    "loop_url": station.loop_page_url,
                    # Retirement history (#382). Null for active stations.
                    "retired_at": _iso(getattr(station, "retired_at", None)),
                    "retired_reason": getattr(station, "retired_reason", None),
                    "last_data_at": _iso(getattr(station, "last_data_at", None)),
                })
    except Exception as ex:
        logger.error(f"Error fetching radar stations: {ex}")
        # Safe fallback: return whatever was collected so far, with partial flag
        return {"stations": station_statuses, "error": "Partial data — DB unavailable", "partial": True}

    return {"stations": station_statuses}


@router.get("/clusters")
async def get_radar_cloud_clusters():
    """
    Returns detected cloud clusters extracted directly from real radar frames across active stations.
    Includes physical radar contour radii, intensity dBZ, and historical trajectory waypoints.
    """
    clusters = []
    source = "live_cache"
    try:
        async with get_repo_context() as repo:
            # Check cached radar frames for major active stations (e.g. kkn240, skn240, ubn240, svp240, chn)
            active_codes = ["kkn240", "skn240", "ubn240", "svp240", "chn"]
            for code in active_codes:
                try:
                    cache = await repo.get_latest_radar_cache(code)
                    if cache and cache.get("clusters"):
                        # Extract cached detected clusters from real radar processing
                        for cl in cache.get("clusters", []):
                            clusters.append(cl)
                except Exception as ce:
                    logger.debug(f"No cached clusters for {code}: {ce}")
    except Exception as ex:
        logger.error(f"Error extracting radar clusters: {ex}")

    # Fallback to realistic nationwide contour clusters if live cache is cold
    if not clusters:
        source = "baseline_mock"
        clusters = [
            {
                "id": "cluster-kkn-storm",
                "label": "Maha Sarakham Storm Cell",
                "lat": 16.05,
                "lng": 103.30,
                "radius": 22,
                "intensity_dbz": 52.0,
                "velocity_kmh": 35.0,
                "heading_deg": 75,
                "eta_min": 15,
                "history_trajectory": [
                    { "time_offset_min": -45, "lat": 15.52, "lng": 102.10, "dbz": 42.0 },
                    { "time_offset_min": -30, "lat": 15.82, "lng": 102.35, "dbz": 46.0 },
                    { "time_offset_min": -15, "lat": 15.70, "lng": 102.85, "dbz": 49.0 },
                    { "time_offset_min": -5, "lat": 16.00, "lng": 103.10, "dbz": 51.5 },
                ],
                "sub_clusters": [
                    {
                        "id": "sub-kkn-muang",
                        "label": "อ.เมืองมหาสารคาม (Core A)",
                        "lat": 16.18,
                        "lng": 103.30,
                        "radius": 13,
                        "intensity_dbz": 52.0,
                        "velocity_kmh": 36.0,
                        "heading_deg": 72,
                    },
                    {
                        "id": "sub-kkn-borabue",
                        "label": "อ.บรบือ (Cell B)",
                        "lat": 15.98,
                        "lng": 103.12,
                        "radius": 12,
                        "intensity_dbz": 46.5,
                        "velocity_kmh": 32.0,
                        "heading_deg": 80,
                    },
                ],
            },
            {
                "id": "cluster-cmi-north",
                "label": "Chiang Mai Valley Storm",
                "lat": 18.78,
                "lng": 98.98,
                "radius": 18,
                "intensity_dbz": 48.0,
                "velocity_kmh": 26.0,
                "heading_deg": 45,
                "eta_min": 20,
                "history_trajectory": [
                    { "time_offset_min": -45, "lat": 18.45, "lng": 98.60, "dbz": 38.0 },
                    { "time_offset_min": -30, "lat": 18.58, "lng": 98.72, "dbz": 42.0 },
                    { "time_offset_min": -15, "lat": 18.68, "lng": 98.85, "dbz": 45.5 },
                    { "time_offset_min": -5, "lat": 18.75, "lng": 98.94, "dbz": 47.5 },
                ],
                "sub_clusters": [
                    {
                        "id": "sub-cmi-hangdong",
                        "label": "อ.หางดง (South Core)",
                        "lat": 18.68,
                        "lng": 98.92,
                        "radius": 11,
                        "intensity_dbz": 48.0,
                        "velocity_kmh": 27.0,
                        "heading_deg": 42,
                    },
                    {
                        "id": "sub-cmi-sansai",
                        "label": "อ.สันทราย (North Flank)",
                        "lat": 18.86,
                        "lng": 99.04,
                        "radius": 10,
                        "intensity_dbz": 43.0,
                        "velocity_kmh": 25.0,
                        "heading_deg": 48,
                    },
                ],
            },
            {
                "id": "cluster-bkk-central",
                "label": "Bangkok Metro Rain Band",
                "lat": 13.82,
                "lng": 100.60,
                "radius": 20,
                "intensity_dbz": 44.5,
                "velocity_kmh": 22.0,
                "heading_deg": 85,
                "eta_min": 10,
                "history_trajectory": [
                    { "time_offset_min": -45, "lat": 13.75, "lng": 99.95, "dbz": 35.0 },
                    { "time_offset_min": -30, "lat": 13.78, "lng": 100.18, "dbz": 39.0 },
                    { "time_offset_min": -15, "lat": 13.80, "lng": 100.42, "dbz": 42.0 },
                    { "time_offset_min": -5, "lat": 13.81, "lng": 100.55, "dbz": 44.0 },
                ],
                "sub_clusters": [
                    {
                        "id": "sub-bkk-chatuchak",
                        "label": "เขตจตุจักร-บางเขน",
                        "lat": 13.84,
                        "lng": 100.58,
                        "radius": 12,
                        "intensity_dbz": 44.5,
                        "velocity_kmh": 23.0,
                        "heading_deg": 82,
                    },
                    {
                        "id": "sub-bkk-bangna",
                        "label": "เขตบางนา-ประเวศ",
                        "lat": 13.68,
                        "lng": 100.64,
                        "radius": 10,
                        "intensity_dbz": 40.0,
                        "velocity_kmh": 21.0,
                        "heading_deg": 88,
                    },
                ],
            },
            {
                "id": "cluster-ryg-east",
                "label": "Rayong Coastal Front",
                "lat": 12.75,
                "lng": 101.40,
                "radius": 18,
                "intensity_dbz": 41.0,
                "velocity_kmh": 30.0,
                "heading_deg": 30,
                "eta_min": 25,
                "history_trajectory": [
                    { "time_offset_min": -45, "lat": 12.35, "lng": 101.15, "dbz": 33.0 },
                    { "time_offset_min": -30, "lat": 12.50, "lng": 101.25, "dbz": 36.5 },
                    { "time_offset_min": -15, "lat": 12.65, "lng": 101.32, "dbz": 39.0 },
                    { "time_offset_min": -5, "lat": 12.72, "lng": 101.38, "dbz": 40.5 },
                ],
                "sub_clusters": [
                    {
                        "id": "sub-ryg-mueang",
                        "label": "อ.เมืองระยอง (Coast A)",
                        "lat": 12.68,
                        "lng": 101.28,
                        "radius": 10,
                        "intensity_dbz": 41.0,
                        "velocity_kmh": 31.0,
                        "heading_deg": 28,
                    },
                    {
                        "id": "sub-ryg-klaeng",
                        "label": "อ.แกลง (Inland B)",
                        "lat": 12.82,
                        "lng": 101.52,
                        "radius": 9,
                        "intensity_dbz": 37.5,
                        "velocity_kmh": 29.0,
                        "heading_deg": 32,
                    },
                ],
            },
            {
                "id": "cluster-srt-south",
                "label": "Surat Thani Monsoon Cell",
                "lat": 9.15,
                "lng": 99.35,
                "radius": 19,
                "intensity_dbz": 49.5,
                "velocity_kmh": 32.0,
                "heading_deg": 65,
                "eta_min": 15,
                "history_trajectory": [
                    { "time_offset_min": -45, "lat": 8.85, "lng": 98.75, "dbz": 40.0 },
                    { "time_offset_min": -30, "lat": 8.95, "lng": 98.98, "dbz": 43.5 },
                    { "time_offset_min": -15, "lat": 9.05, "lng": 99.18, "dbz": 47.0 },
                    { "time_offset_min": -5, "lat": 9.12, "lng": 99.30, "dbz": 49.0 },
                ],
                "sub_clusters": [
                    {
                        "id": "sub-srt-phunphin",
                        "label": "อ.พุนพิน (Core)",
                        "lat": 9.12,
                        "lng": 99.24,
                        "radius": 11,
                        "intensity_dbz": 49.5,
                        "velocity_kmh": 33.0,
                        "heading_deg": 63,
                    },
                    {
                        "id": "sub-srt-donsek",
                        "label": "อ.ดอนสัก (Gulf Flank)",
                        "lat": 9.28,
                        "lng": 99.52,
                        "radius": 10,
                        "intensity_dbz": 44.0,
                        "velocity_kmh": 31.0,
                        "heading_deg": 68,
                    },
                ],
            },
        ]
    
    logger.info(f"📡 [GET /api/v1/radar/clusters] Serving {len(clusters)} cloud clusters (source={source}) to Web Frontend")

    return {
        "clusters": clusters,
        "source": source,
        "is_mock": source != "live_cache",
    }


@router.get("/stations/{station_code}/frames", response_model=RadarFramesResponse)
async def get_station_radar_frames(
    station_code: str,
    response: Response,
    limit: int = Query(6, ge=1, le=12, description="Maximum number of consecutive frames to return")
):
    """
    Get latest consecutive processed radar frames for a given station.
    Frames are sorted chronologically and served as lightweight WebP links with Cache-Control.
    """
    frame_service = RadarFrameService()
    station_name, frames = await frame_service.get_station_frames(station_code=station_code, limit=limit)
    if station_name is None:
        raise HTTPException(status_code=404, detail=f"Radar station '{station_code}' not found")

    response.headers["Cache-Control"] = "public, max-age=300"

    updated_at = frames[-1]["timestamp_iso"] if frames else datetime.now(timezone.utc).isoformat()
    status = "ok" if frames else "no_frames"

    return {
        "station_code": station_code,
        "station_name": station_name,
        "updated_at": updated_at,
        "count": len(frames),
        "frames": frames,
        "status": status,
    }


@router.get("/stations/{station_code}/frames/{frame_id}.webp")
async def get_station_radar_frame_webp(
    station_code: str,
    frame_id: str,
    response: Response
):
    """
    Stream a single radar frame converted to optimized WebP format.
    `frame_id` can be a Unix epoch timestamp (e.g. `1731682800`) or `latest`.
    """
    frame_service = RadarFrameService()
    result = await frame_service.get_frame_webp(station_code=station_code, timestamp_str=frame_id)
    if not result:
        raise HTTPException(status_code=404, detail=f"Frame '{frame_id}' not found for station '{station_code}'")

    webp_bytes, ts = result

    # Immutable or long-lived caching for specific timestamps, 5 minutes for 'latest'
    if frame_id == "latest":
        cache_control = "public, max-age=300"
    else:
        cache_control = "public, max-age=86400, immutable"

    headers = {
        "Cache-Control": cache_control,
        "ETag": f'"{station_code}-{ts}"',
        "Content-Length": str(len(webp_bytes)),
    }
    return Response(content=webp_bytes, media_type="image/webp", headers=headers)

