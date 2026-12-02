"""
Radar snapshot persistence for rain alert history (Issues #348, #349).

The alert path must never fail because storage is unavailable, so every helper
here swallows and logs its own errors. Only the bucket/blob path is persisted;
signed URLs are minted on demand so history outlives the 7-day GCS signing cap.
"""

import asyncio
import logging
import math
import os
from datetime import datetime, timedelta, timezone
from typing import Optional, Tuple

logger = logging.getLogger(__name__)

SNAPSHOT_BUCKET = os.getenv("RADAR_SNAPSHOT_BUCKET", "fonmayang-radar-snapshots")
SNAPSHOT_PREFIX = "radar_snapshots"
SIGNED_URL_TTL_SECONDS = int(os.getenv("RADAR_SNAPSHOT_SIGNED_URL_TTL", "3600"))


def _get_storage_client():
    """Obtain a GCS client (kept as a module function so tests can patch it)."""
    from google.cloud import storage
    return storage.Client()


def _build_storage_path(station_id: str, triggered_at: datetime) -> str:
    if triggered_at.tzinfo is None:
        triggered_at = triggered_at.replace(tzinfo=timezone.utc)
    stamp = int(triggered_at.timestamp())
    return f"{SNAPSHOT_PREFIX}/{station_id}_{stamp}.webp"


async def save_radar_snapshot(
    station_id: str,
    image_bytes: bytes,
    triggered_at: Optional[datetime] = None,
) -> Optional[str]:
    """Upload a radar frame and return its storage path, or None on any failure."""
    if not station_id or not image_bytes:
        return None

    triggered_at = triggered_at or datetime.now(timezone.utc)
    storage_path = _build_storage_path(station_id, triggered_at)

    try:
        client = _get_storage_client()
        blob = client.bucket(SNAPSHOT_BUCKET).blob(storage_path)
        await asyncio.to_thread(blob.upload_from_string, image_bytes, content_type="image/webp")
        return storage_path
    except Exception as e:
        logger.warning(f"[snapshot] Failed to upload snapshot for {station_id}: {e}")
        return None


async def generate_signed_url(
    storage_path: str,
    ttl_seconds: int = SIGNED_URL_TTL_SECONDS,
    bucket_name: Optional[str] = None,
) -> Optional[str]:
    """Mint a fresh V4 signed URL for a stored snapshot, or None on failure."""
    if not storage_path:
        return None

    try:
        client = _get_storage_client()
        blob = client.bucket(bucket_name or SNAPSHOT_BUCKET).blob(storage_path)
        return await asyncio.to_thread(
            blob.generate_signed_url,
            expiration=timedelta(seconds=ttl_seconds),
            method="GET",
            version="v4",
        )
    except Exception as e:
        logger.warning(f"[snapshot] Failed to sign URL for '{storage_path}': {e}")
        return None


def _nearest_station(latitude: float, longitude: float) -> Optional[str]:
    """Pick the closest configured radar station for a user location."""
    from app.services.tmd_radar_config import STATIONS

    best_code = None
    best_distance = math.inf

    for code, station in STATIONS.items():
        center_lat = getattr(station, "center_lat", None)
        center_lng = getattr(station, "center_lng", None)
        if center_lat is None or center_lng is None:
            continue

        # Equirectangular approximation is accurate enough for station selection.
        dlat = math.radians(latitude - center_lat)
        dlng = math.radians(longitude - center_lng) * math.cos(math.radians((latitude + center_lat) / 2))
        distance = math.hypot(dlat, dlng) * 6371.0

        if distance < best_distance:
            best_distance = distance
            best_code = code

    return best_code


async def capture_snapshot_for_location(
    latitude: float,
    longitude: float,
    triggered_at: Optional[datetime] = None,
) -> Tuple[Optional[str], Optional[str]]:
    """Capture the latest radar frame near a location.

    Returns ``(station_id, storage_path)``. Either value is None when the
    station or the frame is unavailable; callers treat this as best-effort.
    """
    station_id = _nearest_station(latitude, longitude)
    if not station_id:
        return None, None

    try:
        from app.services.radar_frame_service import RadarFrameService

        frame = await RadarFrameService().get_frame_webp(station_id, "latest")
        if not frame:
            logger.info(f"[snapshot] No radar frame available for station {station_id}")
            return station_id, None

        webp_bytes, _frame_ts = frame
        storage_path = await save_radar_snapshot(station_id, webp_bytes, triggered_at=triggered_at)
        return station_id, storage_path
    except Exception as e:
        logger.warning(f"[snapshot] Failed to capture snapshot for {station_id}: {e}")
        return station_id, None
