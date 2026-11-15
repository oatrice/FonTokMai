import os
from typing import Optional
from fastapi import APIRouter, Query, HTTPException
from app.schemas.weather import PredictionResponse
from app.services.rainbow import RainbowService
from app.core.dev_settings import get_dev_settings, update_dev_settings
import logging

logger = logging.getLogger(__name__)

router = APIRouter(
    prefix="/api/v1/weather",
    tags=["weather"]
)

@router.get("/predict", response_model=PredictionResponse)
async def predict_weather(
    lat: float = Query(..., description="Latitude of the location"),
    lng: float = Query(..., description="Longitude of the location"),
    mock_state: Optional[str] = Query(None, description="Optional mock state: rain, heavy, moderate, clear")
):
    """
    Get short-term rain predictions (15-30 minutes) for a specific location.
    Supports mock_state via query parameter, runtime dev_settings, or MOCK_WEATHER_STATE env var.
    """
    try:
        dev_mock = get_dev_settings().weather_mock_state
        active_mock = mock_state or dev_mock or os.getenv("MOCK_WEATHER_STATE")
        rainbow_service = RainbowService()
        if active_mock:
            result = await rainbow_service.predict_rain_by_location(lat, lng, mock_state=active_mock)
        else:
            result = await rainbow_service.predict_rain_by_location(lat, lng)
        return result
    except Exception as e:
        logger.error(f"Error getting rain prediction: {e}")
        raise HTTPException(status_code=500, detail="Internal server error while fetching predictions")

@router.post("/mock")
async def set_weather_mock_state(
    state: Optional[str] = Query(None, description="Mock state: rain, heavy, moderate, clear, off (or null to disable)")
):
    """
    Dynamically set or clear the global mock state for weather predictions at runtime.
    """
    target_state = None if state in (None, "", "off", "none", "disable") else state
    update_dev_settings({"weather_mock_state": target_state})
    return {
        "status": "ok",
        "weather_mock_state": target_state,
        "message": f"Global weather mock set to: {target_state}" if target_state else "Global weather mock disabled."
    }

@router.get("/mock")
async def get_weather_mock_state():
    """
    Get the currently active global weather mock state.
    """
    dev_mock = get_dev_settings().weather_mock_state
    env_mock = os.getenv("MOCK_WEATHER_STATE")
    return {
        "runtime_mock_state": dev_mock,
        "env_mock_state": env_mock,
        "effective_mock_state": dev_mock or env_mock
    }

@router.get("/compare")
async def compare_weather_apis(
    lat: float = Query(..., description="Latitude of the location"),
    lng: float = Query(..., description="Longitude of the location"),
    mock_state: str = Query(None, description="Mock state e.g. rain, clear, error")
):
    """
    Compare rain predictions from all available APIs. (Issue #49)
    """
    from app.services.weather_manager import WeatherManager
    try:
        weather_manager = WeatherManager()
        result = await weather_manager.compare_all_apis(lat, lng, mock_state=mock_state)
        return result
    except Exception as e:
        logger.error(f"Error comparing APIs: {e}")
        raise HTTPException(status_code=500, detail="Internal server error while comparing APIs")
