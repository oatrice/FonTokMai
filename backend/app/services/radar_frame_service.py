import os
import io
import time
import asyncio
import logging
from typing import Optional, List, Tuple, Dict, Any
from datetime import datetime, timezone
from collections import OrderedDict
import cv2
import numpy as np

logger = logging.getLogger(__name__)

# In-memory LRU cache for converted WebP frames (max 128 frames ~ 4MB memory)
_MAX_CACHE_ENTRIES = 128
_webp_memory_cache: OrderedDict[str, bytes] = OrderedDict()


class RadarFrameService:
    """Service to handle fetching, WebP conversion, caching, and delivery of radar frames."""

    @staticmethod
    def encode_to_webp(img_bgr_or_rgb: np.ndarray, quality: int = 80, is_rgb: bool = False) -> bytes:
        """Compresses a numpy image into WebP format with high quality and small size."""
        if is_rgb:
            bgr = cv2.cvtColor(img_bgr_or_rgb, cv2.COLOR_RGB2BGR)
        else:
            bgr = img_bgr_or_rgb
            
        success, buffer = cv2.imencode(".webp", bgr, [cv2.IMWRITE_WEBP_QUALITY, quality])
        if success:
            return buffer.tobytes()
            
        # Fallback to PIL if OpenCV WebP fails
        from PIL import Image
        rgb = cv2.cvtColor(bgr, cv2.COLOR_BGR2RGB)
        pil_img = Image.fromarray(rgb)
        bio = io.BytesIO()
        pil_img.save(bio, format="WEBP", quality=quality)
        return bio.getvalue()

    async def download_frame_bytes(self, frame_url: str) -> Optional[bytes]:
        """Downloads cached frame image bytes from Google Cloud Storage / Firebase Storage."""
        if not frame_url:
            return None
            
        # If url is an HTTP/HTTPS url, download via httpx
        if frame_url.startswith("http://") or frame_url.startswith("https://"):
            from app.dependencies import get_http_client
            client = get_http_client()
            try:
                resp = await client.get(frame_url, timeout=10.0)
                if resp.status_code == 200:
                    return resp.content
            except Exception as e:
                logger.warning(f"Failed to download frame from URL {frame_url}: {e}")
            return None

        # Otherwise download from GCS bucket
        bucket_name = os.getenv("FIREBASE_STORAGE_BUCKET", "fonmayang.firebasestorage.app")
        try:
            from google.cloud import storage
            client = storage.Client()
            bucket = client.bucket(bucket_name)
            blob = bucket.blob(frame_url)
            return await asyncio.to_thread(blob.download_as_bytes)
        except Exception as e:
            logger.warning(f"Failed to download frame blob '{frame_url}' from GCS: {e}")
            return None

    async def get_station_frames(self, station_code: str, limit: int = 6) -> Tuple[Optional[str], List[Dict[str, Any]]]:
        """Retrieves and formats chronological radar frames for the station."""
        from app.services.tmd_radar_config import STATIONS
        from app.services.tmd_radar_registry import radar_registry
        from app.dependencies import get_repo_context
        from app.database import AsyncSessionLocal

        # Check station validity
        station_name = None
        if station_code in radar_registry._cached_stations:
            st = radar_registry._cached_stations[station_code]
            station_name = getattr(st, "name", station_code)
        elif station_code in STATIONS:
            st = STATIONS[station_code]
            station_name = getattr(st, "name", station_code)
        else:
            try:
                async with AsyncSessionLocal() as session:
                    all_stations = await radar_registry.get_all_stations(session)
                    if station_code in all_stations:
                        st = all_stations[station_code]
                        station_name = getattr(st, "name", station_code)
            except Exception:
                pass

        if not station_name:
            return None, []

        async with get_repo_context() as repo:
            db_frames = await repo.get_radar_frames(station_code)
            cache = await repo.get_latest_radar_cache(station_code)

        raw_frames = cache.get("frames", []) if cache else []
        if not raw_frames and db_frames:
            raw_frames = db_frames

        if not raw_frames:
            return station_name, []

        # If all frames have explicit 'index', preserve frame index ordering; otherwise sort chronologically
        has_explicit_index = all("index" in f and f["index"] is not None for f in raw_frames)
        if has_explicit_index:
            sorted_frames = sorted(raw_frames, key=lambda f: f["index"])
        else:
            def _get_ts(f):
                if "timestamp" in f and f["timestamp"] is not None:
                    return float(f["timestamp"])
                if "epoch_millis" in f and f["epoch_millis"] is not None:
                    return float(f["epoch_millis"]) / 1000.0
                return 0.0
            sorted_frames = sorted(raw_frames, key=_get_ts)

        # Take latest `limit` frames
        selected_frames = sorted_frames[-limit:]

        formatted_frames = []
        for idx, f in enumerate(selected_frames):
            ts = f.get("timestamp")
            epoch_ms = f.get("epoch_millis")
            if ts is not None:
                ts = int(ts)
                if epoch_ms is None:
                    epoch_ms = ts * 1000
            elif epoch_ms is not None:
                ts = int(epoch_ms / 1000)
            else:
                ts = int(time.time())
                epoch_ms = ts * 1000

            ts_dt = datetime.fromtimestamp(ts, tz=timezone.utc)
            ts_iso = ts_dt.isoformat()
            ts_utc = f.get("timestamp_utc") or ts_iso

            raw_url = f.get("url", "")
            if raw_url.startswith("http://") or raw_url.startswith("https://"):
                url = raw_url
            else:
                url = f"/api/v1/radar/stations/{station_code}/frames/{ts}.webp"

            item_idx = f["index"] if ("index" in f and f["index"] is not None) else idx

            # Try to populate file_size_bytes from cache or memory cache
            file_size = f.get("file_size_bytes")
            if file_size is None and f"{station_code}_{ts}" in _webp_memory_cache:
                file_size = len(_webp_memory_cache[f"{station_code}_{ts}"])

            formatted_frames.append({
                "index": item_idx,
                "timestamp": ts,
                "timestamp_iso": ts_iso,
                "timestamp_utc": ts_utc,
                "epoch_millis": epoch_ms,
                "is_verified": bool(f.get("is_verified", True)),
                "url": url,
                "file_size_bytes": file_size,
                "width": f.get("width", 728),
                "height": f.get("height", 728),
            })

        return station_name, formatted_frames

    async def get_frame_webp(self, station_code: str, timestamp_str: str) -> Optional[Tuple[bytes, int]]:
        """Retrieves or converts a radar frame to WebP bytes."""
        global _webp_memory_cache

        from app.dependencies import get_repo_context
        async with get_repo_context() as repo:
            cache = await repo.get_latest_radar_cache(station_code)

        if not cache or not cache.get("frames"):
            return None

        frames = cache.get("frames", [])
        if not frames:
            return None

        # Resolve target timestamp
        target_ts = None
        target_frame = None

        if timestamp_str == "latest":
            # Newest frame
            sorted_frames = sorted(frames, key=lambda f: f.get("timestamp", 0))
            target_frame = sorted_frames[-1]
            target_ts = int(target_frame.get("timestamp", 0))
        else:
            try:
                requested_ts = int(timestamp_str)
            except ValueError:
                return None
            for f in frames:
                if int(f.get("timestamp", 0)) == requested_ts:
                    target_frame = f
                    target_ts = requested_ts
                    break

        if not target_frame or target_ts is None:
            return None

        cache_key = f"{station_code}:{target_ts}"
        if cache_key in _webp_memory_cache:
            _webp_memory_cache.move_to_end(cache_key)
            return _webp_memory_cache[cache_key], target_ts

        # Download raw bytes
        frame_url = target_frame.get("url", "")
        raw_bytes = await self.download_frame_bytes(frame_url)
        if not raw_bytes:
            return None

        # If already WebP, verify magic bytes
        if raw_bytes[:4] == b"RIFF" and raw_bytes[8:12] == b"WEBP":
            webp_bytes = raw_bytes
        else:
            # Decode image and encode to WebP
            np_arr = np.frombuffer(raw_bytes, np.uint8)
            img = cv2.imdecode(np_arr, cv2.IMREAD_COLOR)
            if img is None:
                # Try PIL decode
                from PIL import Image
                pil_img = Image.open(io.BytesIO(raw_bytes)).convert("RGB")
                img = cv2.cvtColor(np.array(pil_img), cv2.COLOR_RGB2BGR)

            webp_bytes = self.encode_to_webp(img, quality=80)

        # Store in LRU cache
        if len(_webp_memory_cache) >= _MAX_CACHE_ENTRIES:
            _webp_memory_cache.popitem(last=False)
        _webp_memory_cache[cache_key] = webp_bytes

        return webp_bytes, target_ts
