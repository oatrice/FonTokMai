# backend/app/routers/admin_radar.py

import cv2
import numpy as np
import httpx
import logging
import requests
from typing import Optional, List, Dict, Any
from fastapi import APIRouter, Depends, HTTPException, Query, status
from pydantic import BaseModel, Field

from app.core.admin_auth import require_admin_secret
from app.database import AsyncSessionLocal
from app.repositories.radar import RadarStationRepository
from app.services.tmd_radar.auto_calibration import AutoCalibrationService
from app.services.tmd_radar_catalog import KNOWN_TMD_RADAR_PRESETS
from app.services.tmd_radar_registry import radar_registry
from app.services.weather_manager import invalidate_station_memory_cache

router = APIRouter(
    tags=["Admin Radar"],
    dependencies=[Depends(require_admin_secret)],
)

async def get_async_db():
    async with AsyncSessionLocal() as session:
        yield session

class RadarPreviewRequest(BaseModel):
    code: str = Field(..., json_schema_extra={"example": "svp240"})
    name: str = Field(..., json_schema_extra={"example": "Bangkok Suvarnabhumi (240km)"})
    image_url: str = Field(..., json_schema_extra={"example": "https://weather.tmd.go.th/svp/svp240_latest.jpg"})
    loop_page_url: Optional[str] = Field(default="")
    loop_gif_url: Optional[str] = Field(default="")
    lat: float = Field(..., json_schema_extra={"example": 13.6860})
    lng: float = Field(..., json_schema_extra={"example": 100.7486})
    radius_km: float = Field(default=240.0)
    # Optional manual override crop coordinates for fine-tuning
    crop_x: Optional[int] = None
    crop_y: Optional[int] = None
    crop_width: Optional[int] = None
    crop_height: Optional[int] = None
    loop_crop_x: Optional[int] = None
    loop_crop_y: Optional[int] = None
    loop_crop_width: Optional[int] = None
    loop_crop_height: Optional[int] = None

class RadarStationSaveRequest(BaseModel):
    code: str
    name: str
    static_image_url: str
    loop_page_url: Optional[str] = ""
    loop_gif_url: Optional[str] = ""
    center_lat: float
    center_lng: float
    radius_km: float = 240.0
    lat_max: float
    lng_min: float
    lat_min: float
    lng_max: float
    static_crop_x: int = 0
    static_crop_y: int = 0
    static_crop_width: int = 800
    static_crop_height: int = 800
    loop_crop_x: int = 0
    loop_crop_y: int = 0
    loop_crop_width: int = 680
    loop_crop_height: int = 680
    projection_type: str = "azimuthal"
    is_active: bool = True
    # QuadCalibrationOffset — Rectangle overlay mode; identity: offset=0, scale=1
    quad_offset_lat: Optional[float] = None
    quad_offset_lng: Optional[float] = None
    quad_scale_lat:  Optional[float] = None
    quad_scale_lng:  Optional[float] = None
    # AzimuthalCalibration — Azimuthal reprojection mode (separate from quad_*)
    az_offset_lat: Optional[float] = None
    az_offset_lng: Optional[float] = None
    az_scale_lat:  Optional[float] = None
    az_scale_lng:  Optional[float] = None


class RadarPreviewResponse(BaseModel):
    code: str
    name: str
    circle_detected: bool
    detected_circle: Optional[Any] = None
    crop_info: Dict[str, Any]
    calculated_bbox: Dict[str, float]
    preview_image_base64: str
    loop_preview_image_base64: Optional[str] = None
    telegram_preview_base64: Optional[str] = None
    loop_telegram_preview_base64: Optional[str] = None
    code_snippet: str
    detail: Optional[str] = None

logger = logging.getLogger(__name__)

def _fetch_and_detect(url: str, service: AutoCalibrationService):
    if not url:
        return None, None, None
    try:
        resp = requests.get(url, timeout=10)
        if resp.status_code != 200:
            return None, None, None
            
        image_data = resp.content
        if not image_data or len(image_data) < 100:
            return None, None, None
            
        from PIL import Image, ImageSequence
        import io
        
        pil_img = Image.open(io.BytesIO(image_data))
        first_frame = next(ImageSequence.Iterator(pil_img))
        img = np.array(first_frame.copy().convert("RGB"))
        img = cv2.cvtColor(img, cv2.COLOR_RGB2BGR)
        
        max_dim = 800
        h, w = img.shape[:2]
        if h > max_dim or w > max_dim:
            scale = max_dim / float(max(h, w))
            new_w = int(w * scale)
            new_h = int(h * scale)
            img = cv2.resize(img, (new_w, new_h), interpolation=cv2.INTER_AREA)
            
        circle = service.detect_radar_circle(img)
        crop = None
        if circle:
            crop = service.calculate_crops(img.shape, circle)
        return img, crop, circle
    except Exception as e:
        logger.error(f"[preview] Error processing {url}: {e}")
        return None, None, None

@router.post("/preview", response_model=RadarPreviewResponse)
async def preview_radar_crop(req: RadarPreviewRequest):
    service = AutoCalibrationService()
    
    static_img, static_crop, static_circle = _fetch_and_detect(req.image_url, service)
    if static_img is None:
        raise HTTPException(status_code=400, detail=f"Failed to fetch or decode static image from {req.image_url}")

    loop_img = None
    loop_circle = None

    if req.loop_gif_url:
        loop_img, loop_crop_auto, loop_circle = _fetch_and_detect(req.loop_gif_url, service)
    else:
        loop_crop_auto = None

    if req.crop_x is not None and req.crop_y is not None and req.crop_width is not None and req.crop_height is not None:
        crop_info = {
            "static_crop_x": req.crop_x,
            "static_crop_y": req.crop_y,
            "static_crop_width": req.crop_width,
            "static_crop_height": req.crop_height,
            "loop_crop_x": req.loop_crop_x if req.loop_crop_x is not None else req.crop_x,
            "loop_crop_y": req.loop_crop_y if req.loop_crop_y is not None else req.crop_y,
            "loop_crop_width": req.loop_crop_width if req.loop_crop_width is not None else req.crop_width,
            "loop_crop_height": req.loop_crop_height if req.loop_crop_height is not None else req.crop_height
        }
        override_cx = req.crop_x + req.crop_width // 2
        override_cy = req.crop_y + req.crop_height // 2
        override_r = min(req.crop_width, req.crop_height) // 2
        static_circle = (override_cx, override_cy, override_r)
    else:
        # Auto-Detect mode
        crop_info = {}
        if static_crop:
            crop_info.update(static_crop)
        else:
            crop_info.update({
                "static_crop_x": 0, "static_crop_y": 0,
                "static_crop_width": static_img.shape[1], "static_crop_height": static_img.shape[0]
            })

        if loop_crop_auto:
            crop_info.update({
                "loop_crop_x": loop_crop_auto["static_crop_x"],
                "loop_crop_y": loop_crop_auto["static_crop_y"],
                "loop_crop_width": loop_crop_auto["static_crop_width"],
                "loop_crop_height": loop_crop_auto["static_crop_height"]
            })
        else:
            crop_info.update({
                "loop_crop_x": crop_info["static_crop_x"],
                "loop_crop_y": crop_info["static_crop_y"],
                "loop_crop_width": crop_info["static_crop_width"],
                "loop_crop_height": crop_info["static_crop_height"]
            })

    loop_shape_str = str(loop_img.shape[:2]) if loop_img is not None else "None"
    logger.info(
        f"[PREVIEW] station={req.code} | static_img_shape={static_img.shape[:2]} (h,w) | loop_img_shape={loop_shape_str} | "
        f"static_circle_detected={static_circle} | crop_info={crop_info}"
    )

    # 1. Full image preview with crop overlay (cyan rectangle + red crosshair + detected circle)
    preview_img = service.draw_crop_preview(
        static_img,
        crop_info["static_crop_x"],
        crop_info["static_crop_y"],
        crop_info["static_crop_width"],
        crop_info["static_crop_height"],
        circle=static_circle
    )
    base64_preview = service.to_base64_jpeg(preview_img)

    # 2. Pure cropped image slice for Telegram simulation card
    cropped_img = service.crop_image(
        static_img,
        crop_info["static_crop_x"],
        crop_info["static_crop_y"],
        crop_info["static_crop_width"],
        crop_info["static_crop_height"]
    )
    base64_telegram_preview = service.to_base64_jpeg(cropped_img)

    base64_loop_preview = None
    base64_loop_telegram = None
    if loop_img is not None:
        loop_prev_img = service.draw_crop_preview(
            loop_img,
            crop_info["loop_crop_x"],
            crop_info["loop_crop_y"],
            crop_info["loop_crop_width"],
            crop_info["loop_crop_height"],
            circle=loop_circle
        )
        base64_loop_preview = service.to_base64_jpeg(loop_prev_img)

        cropped_loop = service.crop_image(
            loop_img,
            crop_info["loop_crop_x"],
            crop_info["loop_crop_y"],
            crop_info["loop_crop_width"],
            crop_info["loop_crop_height"]
        )
        base64_loop_telegram = service.to_base64_jpeg(cropped_loop)

    snippet = service.generate_config_snippet(
        code=req.code,
        name=req.name,
        static_url=req.image_url,
        loop_page_url=req.loop_page_url or "",
        loop_gif_url=req.loop_gif_url or "",
        lat=req.lat,
        lng=req.lng,
        radius_km=req.radius_km,
        crop_info=crop_info
    )

    deg_offset = req.radius_km / 111.0
    calc_bbox = {
        "lat_max": round(req.lat + deg_offset, 2),
        "lng_min": round(req.lng - deg_offset, 2),
        "lat_min": round(req.lat - deg_offset, 2),
        "lng_max": round(req.lng + deg_offset, 2)
    }

    return {
        "code": req.code,
        "name": req.name,
        "circle_detected": static_circle is not None,
        "detected_circle": static_circle,
        "crop_info": crop_info,
        "calculated_bbox": calc_bbox,
        "preview_image_base64": base64_preview,
        "loop_preview_image_base64": base64_loop_preview,
        "telegram_preview_base64": base64_telegram_preview,
        "loop_telegram_preview_base64": base64_loop_telegram,
        "code_snippet": snippet
    }

@router.get("/presets")
async def get_radar_presets():
    """Returns catalog of known TMD radar station presets for Admin quick-select."""
    from app.services.tmd_radar_catalog import KNOWN_TMD_RADAR_PRESETS
    return KNOWN_TMD_RADAR_PRESETS

@router.post("/seed")
async def seed_radar_stations_to_db(db=Depends(get_async_db)):
    """Seeds validated TMD radar stations into DB (cleaning unvalidated ones first)."""
    from app.database import engine, Base
    import app.models
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)

    from app.services.tmd_radar_catalog import KNOWN_TMD_RADAR_PRESETS
    from sqlalchemy import delete
    from app.models import RadarStationModel

    # Delete existing stations to reset to validated list only
    valid_codes = [p["code"] for p in KNOWN_TMD_RADAR_PRESETS]
    await db.execute(delete(RadarStationModel).where(RadarStationModel.code.not_in(valid_codes)))
    await db.commit()

    repo = RadarStationRepository(db)
    count = 0
    for preset in KNOWN_TMD_RADAR_PRESETS:
        await repo.upsert_station(preset)
        count += 1
    radar_registry.invalidate_cache()
    return {"status": "ok", "message": f"Successfully synced DB to {count} validated radar stations."}

@router.get("/stations")
async def list_radar_stations(
    include_inactive: bool = Query(
        False,
        description="Include retired/inactive stations (archive view).",
    ),
    db=Depends(get_async_db),
):
    try:
        from app.database import engine, Base
        import app.models
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)

        repo = RadarStationRepository(db)
        stations = (
            await repo.get_all_stations()
            if include_inactive
            else await repo.get_active_stations()
        )
        if stations:
            return [_station_to_dict(s) for s in stations]
    except Exception as e:
        logger.warning(f"Failed to fetch radar stations from SQL db: {e}")

    # Fallback to KNOWN_TMD_RADAR_PRESETS
    return [
        {
            "code": p["code"],
            "name": p.get("name", p["code"]),
            "static_image_url": p.get("static_image_url", ""),
            "loop_page_url": p.get("loop_page_url", ""),
            "loop_gif_url": p.get("loop_gif_url", ""),
            "center_lat": p.get("center_lat", 0.0),
            "center_lng": p.get("center_lng", 0.0),
            "radius_km": p.get("radius_km", 240),
            "bbox": {
                "lat_max": p.get("bbox", {}).get("lat_max", 0.0),
                "lng_min": p.get("bbox", {}).get("lng_min", 0.0),
                "lat_min": p.get("bbox", {}).get("lat_min", 0.0),
                "lng_max": p.get("bbox", {}).get("lng_max", 0.0),
            },
            "is_active": True,
            "calibration": None,
        }
        for p in KNOWN_TMD_RADAR_PRESETS
    ]


@router.get("/stations/{code}")
async def get_radar_station(code: str, db=Depends(get_async_db)):
    """Get a single radar station by code, including calibration fields."""
    repo = RadarStationRepository(db)
    station = await repo.get_station(code)
    if not station:
        raise HTTPException(status_code=404, detail=f"Radar station '{code}' not found.")
    return _station_to_dict(station)


def _station_to_dict(s) -> dict:
    """Serialize a RadarStationModel to a dict including calibration."""
    return {
        "code": s.code,
        "name": s.name,
        "static_image_url": s.static_image_url,
        "loop_page_url": s.loop_page_url,
        "loop_gif_url": s.loop_gif_url,
        "center_lat": s.center_lat,
        "center_lng": s.center_lng,
        "radius_km": s.radius_km,
        "bbox": {
            "lat_max": s.lat_max,
            "lng_min": s.lng_min,
            "lat_min": s.lat_min,
            "lng_max": s.lng_max,
        },
        "static_crop": {
            "x": s.static_crop_x,
            "y": s.static_crop_y,
            "width": s.static_crop_width,
            "height": s.static_crop_height,
        },
        "projection_type": getattr(s, "projection_type", "azimuthal"),
        "is_active": bool(s.is_active),
        "updated_at": s.updated_at.isoformat() if s.updated_at else None,
        # Retirement history (#382): kept after the station is reactivated.
        "retired_at": s.retired_at.isoformat() if getattr(s, "retired_at", None) else None,
        "retired_reason": getattr(s, "retired_reason", None),
        "last_data_at": s.last_data_at.isoformat() if getattr(s, "last_data_at", None) else None,
        # QuadCalibrationOffset — Rectangle overlay mode; default to identity if not set
        "calibration": {
            "offset_lat": s.quad_offset_lat if s.quad_offset_lat is not None else 0.0,
            "offset_lng": s.quad_offset_lng if s.quad_offset_lng is not None else 0.0,
            "scale_lat":  s.quad_scale_lat  if s.quad_scale_lat  is not None else 1.0,
            "scale_lng":  s.quad_scale_lng  if s.quad_scale_lng  is not None else 1.0,
        },
        # AzimuthalCalibration — Azimuthal reprojection mode
        "az_calibration": {
            "offset_lat": s.az_offset_lat if s.az_offset_lat is not None else 0.0,
            "offset_lng": s.az_offset_lng if s.az_offset_lng is not None else 0.0,
            "scale_lat":  s.az_scale_lat  if s.az_scale_lat  is not None else 1.0,
            "scale_lng":  s.az_scale_lng  if s.az_scale_lng  is not None else 1.0,
        },
    }


@router.post("/stations")
async def save_radar_station(req: RadarStationSaveRequest, db=Depends(get_async_db)):
    repo = RadarStationRepository(db)
    saved = await repo.upsert_station(req.model_dump())
    radar_registry.invalidate_cache()

    # Invalidate in-memory frame cache so next bot request downloads fresh
    # frames re-cropped with the new calibration values just saved to DB
    invalidate_station_memory_cache(req.code)

    # Also wipe Firestore frames for this station so stale frames are gone
    try:
        from app.dependencies import get_repo_context
        async with get_repo_context() as _repo:
            await _repo.set_latest_radar_cache(station_code=req.code, frames=[])
        logger.info(f"[ADMIN] Firestore cache cleared for station={req.code} after calibration update")
    except Exception as _e:
        logger.warning(f"[ADMIN] Could not clear Firestore cache for {req.code}: {_e}")

    return {"status": "ok", "code": saved.code, "message": "Radar station saved successfully to DB."}

@router.patch("/stations/{code}/toggle")
async def toggle_radar_station(code: str, is_active: bool, db=Depends(get_async_db)):
    repo = RadarStationRepository(db)
    updated = await repo.toggle_active(code, is_active)
    if not updated:
        raise HTTPException(status_code=404, detail=f"Radar station {code} not found.")
    radar_registry.invalidate_cache()
    return {"status": "ok", "code": code, "is_active": bool(updated.is_active)}


@router.get("/proxy-image/{code}")
async def proxy_radar_image(code: str, db=Depends(get_async_db)):
    """
    CORS proxy for TMD radar GIF images.
    TMD servers don't send Access-Control-Allow-Origin headers, so browsers
    block canvas pixel access (needed for azimuthal reprojection on the client).
    This endpoint fetches the image server-side and re-serves it with CORS headers.

    Used by: Calibrate page → Azimuthal reprojection mode
    """
    from fastapi.responses import Response as FastAPIResponse
    from app.services.tmd_radar_config import STATIONS

    # Resolve image URL — try DB first, then static catalog
    station_model = None
    try:
        repo = RadarStationRepository(db)
        station_model = await repo.get_station(code)
    except Exception:
        pass

    if station_model and station_model.static_image_url:
        image_url = station_model.static_image_url
    elif code in STATIONS:
        image_url = STATIONS[code].static_image_url
    else:
        raise HTTPException(status_code=404, detail=f"Station '{code}' not found")

    if not image_url:
        raise HTTPException(status_code=404, detail=f"No image URL for station '{code}'")

    try:
        async with httpx.AsyncClient(timeout=15.0, follow_redirects=True) as client:
            resp = await client.get(
                image_url,
                headers={"User-Agent": "Mozilla/5.0 (FonMaYang calibration tool)"},
            )
            resp.raise_for_status()
    except httpx.HTTPStatusError as e:
        raise HTTPException(status_code=502, detail=f"TMD server error: {e.response.status_code}")
    except Exception as e:
        raise HTTPException(status_code=502, detail=f"Failed to fetch radar image: {e}")

    content_type = resp.headers.get("content-type", "image/gif")

    return FastAPIResponse(
        content=resp.content,
        media_type=content_type,
        headers={
            "Access-Control-Allow-Origin": "*",
            "Cache-Control": "public, max-age=120",  # cache 2 min (radar updates every 6-10 min)
            "X-Proxied-From": image_url,
        },
    )


@router.post("/sync")
async def sync_live_tmd_radar():
    """
    Trigger an immediate background/realtime sync of TMD radar frames for all active stations.
    Updates the local and production radar cache with fresh TMD live images.
    """
    from app.scheduler_tasks import fetch_tmd_radar_routine
    try:
        summary = await fetch_tmd_radar_routine()
        return {
            "status": "ok",
            "message": "ซิงค์ข้อมูลเรดาร์ล่าสุดจาก TMD สำเร็จ",
            "summary": summary
        }
    except Exception as e:
        logger.error(f"Manual radar sync failed: {e}")
        return {"status": "error", "message": str(e)}


from .admin_radar_health import router as health_router
router.include_router(health_router, dependencies=[Depends(require_admin_secret)])


