"""
Router: admin_radar_health.py
Issue:  #347 — Radar Station Health Check & 24-Hour Uptime Timeline
Provides 24-hour health timeline segmented into 96 15-minute buckets per station.
"""

from datetime import datetime, timezone, timedelta
import logging
from typing import Optional, List, Dict, Any

from fastapi import APIRouter, Depends, Query
from sqlalchemy.ext.asyncio import AsyncSession

from app.database import AsyncSessionLocal
from app.dependencies import get_location_repo
from app.repositories.base import LocationRepository
from app.repositories.radar import RadarStationRepository
from app.services.tmd_radar_catalog import KNOWN_TMD_RADAR_PRESETS

logger = logging.getLogger(__name__)

router = APIRouter()


async def get_async_db():
    async with AsyncSessionLocal() as session:
        yield session


def compute_status(latency_min: Optional[int]) -> str:
    """
    Computes station health status based on latency in minutes:
    - latency <= 30: "online"
    - latency 31-60: "delayed"
    - latency > 60: "offline"
    - latency is None: "no_data"
    """
    if latency_min is None:
        return "no_data"
    if latency_min <= 30:
        return "online"
    if latency_min <= 60:
        return "delayed"
    return "offline"


@router.get("/health-timeline")
async def get_radar_health_timeline(
    station_code: Optional[str] = Query(None, description="Filter for specific radar station code"),
    include_inactive: bool = Query(False, description="Include retired/inactive stations (archive view)."),
    db: AsyncSession = Depends(get_async_db),
    repo: LocationRepository = Depends(get_location_repo),
) -> Dict[str, Any]:
    """
    Returns 24-hour segmented station health timeline in 15-minute intervals (96 buckets).
    """
    now = datetime.now(timezone.utc)
    # Align window end to current 15-minute block
    minute_bucket = (now.minute // 15) * 15
    window_end = now.replace(minute=minute_bucket, second=0, microsecond=0) + timedelta(minutes=15)
    window_start = window_end - timedelta(hours=24)
    total_buckets = 96
    bucket_duration = timedelta(minutes=15)

    # Resolve stations list
    stations_list = []
    try:
        repo_sql = RadarStationRepository(db)
        db_stations = (
            await repo_sql.get_all_stations()
            if include_inactive or station_code
            else await repo_sql.get_active_stations()
        )
        if db_stations:
            for s in db_stations:
                if not station_code or s.code == station_code:
                    stations_list.append({"code": s.code, "name": s.name})
    except Exception as e:
        logger.warning(f"Could not load stations from DB in health timeline: {e}")

    if not stations_list:
        # Fallback to known presets
        for preset in KNOWN_TMD_RADAR_PRESETS:
            code = preset["code"]
            if not station_code or code == station_code:
                stations_list.append({"code": code, "name": preset.get("name", code)})

    # Fetch historical records for the last 24 hours
    try:
        raw_records = await repo.get_health_timeline(station_code=station_code, hours=24)
    except Exception as e:
        logger.warning(f"Could not load health timeline records: {e}")
        raw_records = []

    # Group raw records by station_code
    records_by_station: Dict[str, List[Dict[str, Any]]] = {}
    for r in raw_records:
        scode = r.get("station_code")
        if scode:
            records_by_station.setdefault(scode, []).append(r)

    response_stations = []

    for st in stations_list:
        scode = st["code"]
        sname = st["name"]
        st_records = records_by_station.get(scode, [])

        # Read latest cache for live status reconciliation
        cache = None
        try:
            cache = await repo.get_latest_radar_cache(scode)
        except Exception as e:
            logger.warning(f"Could not load radar cache for {scode}: {e}")
        frames = cache.get("frames") if cache else []
        latest_ts = None
        if frames and isinstance(frames, list) and len(frames) > 0:
            first_frame = frames[0]
            if isinstance(first_frame, dict):
                latest_ts = first_frame.get("timestamp")

        frame_dt = None
        if latest_ts:
            try:
                frame_dt = datetime.fromtimestamp(float(latest_ts), tz=timezone.utc)
            except Exception:
                frame_dt = None

        # Build 96 segments
        segments = []
        online_count = 0
        recorded_count = 0

        for b_idx in range(total_buckets):
            b_start = window_start + (b_idx * bucket_duration)
            b_end = b_start + bucket_duration

            # Find matching records in this bucket
            bucket_records = []
            for rec in st_records:
                p_at_str = rec.get("polled_at")
                if not p_at_str:
                    continue
                try:
                    p_at = datetime.fromisoformat(p_at_str)
                    if p_at.tzinfo is None:
                        p_at = p_at.replace(tzinfo=timezone.utc)
                    if b_start <= p_at < b_end:
                        bucket_records.append((p_at, rec))
                except Exception:
                    continue

            if bucket_records:
                # Latest record in bucket takes precedence
                bucket_records.sort(key=lambda x: x[0])
                latest_p_at, latest_rec = bucket_records[-1]
                lat_min = latest_rec.get("latency_minutes")
                if lat_min is not None:
                    st_status = compute_status(lat_min)
                else:
                    st_status = latest_rec.get("status") or "no_data"
                # If this is the current bucket and frame_dt is available, reconcile with live cache latency
                if b_idx == total_buckets - 1 and frame_dt:
                    cur_lat = max(0, int((now - frame_dt).total_seconds() / 60.0))
                    st_status = compute_status(cur_lat)
                    lat_min = cur_lat
                polled_iso = latest_p_at.isoformat()
                recorded_count += 1
                if st_status == "online":
                    online_count += 1
            elif scode == "cmi240":
                # TMD permanently disabled CMI feed
                st_status = "offline"
                lat_min = 999
                polled_iso = None
                recorded_count += 1
            elif b_idx == total_buckets - 1:
                # Current 15-minute bucket (Present / ปัจจุบัน): align directly with live cache latency
                cur_lat = max(0, int((now - frame_dt).total_seconds() / 60.0)) if frame_dt else (999 if cache else None)
                cur_status = compute_status(cur_lat)
                if cur_status != "no_data":
                    st_status = cur_status
                    lat_min = cur_lat
                    polled_iso = now.isoformat()
                    recorded_count += 1
                    if st_status == "online":
                        online_count += 1
                else:
                    st_status = "no_data"
                    lat_min = None
                    polled_iso = None
            elif frame_dt and b_start > frame_dt + timedelta(minutes=60):
                # Data expired/stale past 60m threshold without newer frames
                st_status = "offline"
                lat_min = max(0, int((b_end - frame_dt).total_seconds() / 60.0))
                polled_iso = None
                recorded_count += 1
            elif frame_dt and b_end > frame_dt + timedelta(minutes=30):
                st_status = "delayed"
                lat_min = max(0, int((b_end - frame_dt).total_seconds() / 60.0))
                polled_iso = None
                recorded_count += 1
            elif frame_dt and b_end > frame_dt:
                st_status = "online"
                lat_min = max(0, int((b_end - frame_dt).total_seconds() / 60.0))
                polled_iso = None
                recorded_count += 1
                online_count += 1
            else:
                st_status = "no_data"
                lat_min = None
                polled_iso = None

            segments.append({
                "bucket_index": b_idx,
                "start_time": b_start.isoformat(),
                "end_time": b_end.isoformat(),
                "status": st_status,
                "latency_minutes": lat_min,
                "polled_at": polled_iso,
            })

        uptime_pct = round((online_count / recorded_count) * 100.0, 1) if recorded_count > 0 else None

        response_stations.append({
            "code": scode,
            "name": sname,
            "uptime_percentage": uptime_pct,
            "total_polls": recorded_count,
            "segments": segments,
        })

    return {
        "status": "ok",
        "total_buckets": total_buckets,
        "bucket_minutes": 15,
        "window_start": window_start.isoformat(),
        "window_end": window_end.isoformat(),
        "stations": response_stations,
    }
