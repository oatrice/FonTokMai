import pytest
from fastapi.testclient import TestClient
from unittest.mock import patch, AsyncMock

# We will import app from main, but currently it doesn't exist
try:
    from app.main import app
    client = TestClient(app)
except ImportError:
    client = None

def test_predict_weather_success():
    if not client:
        pytest.fail("FastAPI app is not implemented yet")

    mock_prediction = {
        "predictions": [
            {"time": "2026-05-29T10:00:00Z", "rain": 0.0},
            {"time": "2026-05-29T10:10:00Z", "rain": 1.2}
        ]
    }
    
    with patch("app.routers.weather.RainbowService.predict_rain_by_location", new_callable=AsyncMock) as mock_predict:
        mock_predict.return_value = mock_prediction
        
        response = client.get("/api/v1/weather/predict?lat=17.1664&lng=104.1486")
        
        assert response.status_code == 200
        data = response.json()
        assert "predictions" in data
        assert len(data["predictions"]) == 2
        assert data["predictions"][1]["rain"] == 1.2
        mock_predict.assert_called_once_with(17.1664, 104.1486)

def test_predict_weather_missing_params():
    if not client:
        pytest.fail("FastAPI app is not implemented yet")

    response = client.get("/api/v1/weather/predict?lat=17.1664")
    assert response.status_code == 422

def test_predict_weather_mock_state_query():
    if not client:
        pytest.fail("FastAPI app is not implemented yet")

    response = client.get("/api/v1/weather/predict?lat=17.1664&lng=104.1486&mock_state=rain")
    assert response.status_code == 200
    data = response.json()
    assert "predictions" in data
    assert len(data["predictions"]) == 3
    assert data["predictions"][1]["rain"] == 15.0

@patch.dict('os.environ', {'MOCK_WEATHER_STATE': 'heavy'})
def test_predict_weather_mock_state_env():
    if not client:
        pytest.fail("FastAPI app is not implemented yet")

    response = client.get("/api/v1/weather/predict?lat=17.1664&lng=104.1486")
    assert response.status_code == 200
    data = response.json()
    assert "predictions" in data
    assert len(data["predictions"]) == 3
    assert data["predictions"][1]["rain"] == 15.0

def test_predict_weather_runtime_dynamic_mock():
    if not client:
        pytest.fail("FastAPI app is not implemented yet")

    # 1. Turn on mock via POST /mock
    res_set = client.post("/api/v1/weather/mock?state=rain")
    assert res_set.status_code == 200
    assert res_set.json()["weather_mock_state"] == "rain"

    # Check status
    res_status = client.get("/api/v1/weather/mock")
    assert res_status.status_code == 200
    assert res_status.json()["runtime_mock_state"] == "rain"

    # Predict should return rain without query param
    res_predict = client.get("/api/v1/weather/predict?lat=17.1664&lng=104.1486")
    assert res_predict.status_code == 200
    assert res_predict.json()["predictions"][1]["rain"] == 15.0

    # 2. Turn off mock via POST /mock?state=off
    res_off = client.post("/api/v1/weather/mock?state=off")
    assert res_off.status_code == 200
    assert res_off.json()["weather_mock_state"] is None

@patch.dict('os.environ', {'XWEATHER_ENABLED': 'true', 'XWEATHER_CLIENT_ID': 'test', 'XWEATHER_CLIENT_SECRET': 'test'})
def test_compare_weather_apis_e2e():
    """
    E2E Test สำหรับ Issue #49: Compare all APIs
    โดยใช้ mock_state="rain" เพื่อจำลองข้อมูลโดยไม่ต้องยิง API จริง
    """
    if not client:
        pytest.fail("FastAPI app is not implemented yet")

    with patch("app.services.weather_manager.get_repo_context") as mock_get_repo:
        from contextlib import asynccontextmanager
        from unittest.mock import AsyncMock
        
        mock_repo = AsyncMock()
        mock_repo.get_all_api_reliability.return_value = {
            "xweather": 1.0, "tomorrow": 0.95, "rainbow-local": 0.9, "rainbow-global": 0.85, "open-meteo": 0.8
        }
        
        @asynccontextmanager
        async def mock_context():
            yield mock_repo
            
        mock_get_repo.side_effect = mock_context
        
        response = client.get("/api/v1/weather/compare?lat=13.7&lng=100.5&mock_state=rain")
        
    if response.status_code == 500:
        print("500 ERROR DATA:", response.text)
        
    assert response.status_code == 200
    data = response.json()
    
    # ตรวจสอบว่ามีข้อมูลจาก API ครบถ้วนตามที่คาดหวังหรือไม่
    assert "xweather" in data
    assert "tomorrow" in data
    assert "rainbow-local" in data
    assert "rainbow-global" in data
    assert "open-meteo" in data
    
    # ตรวจสอบข้อมูลจาก open-meteo (ตาม spec mock_state="rain")
    assert data["open-meteo"]["max_rain"] == 15.0
    assert data["open-meteo"]["intensity"] == "หนัก (Heavy)"
    assert data["open-meteo"]["endpoint"] == "open-meteo"

    # Xweather ควรมีการนำ distance_km ของ stormcell มาแปะเป็น storm_distance_km
    assert "storm_distance_km" in data["xweather"]
    assert data["xweather"]["storm_distance_km"] == 10.0


def test_tmd_radar_bounds_nong_khai():
    from app.services.tmd_radar_processor import TMDRadarProcessor
    
    # Nong Khai (หนองคาย) coordinates
    nk_lat, nk_lng = 17.8785, 102.7420
    
    # kkn120 (Khon Kaen 120km) should not cover Nong Khai
    proc_kkn120 = TMDRadarProcessor("kkn120")
    px, py = proc_kkn120.latlng_to_pixel(nk_lat, nk_lng)
    assert px is None and py is None
    
    # kkn240 (Khon Kaen 240km) should cover Nong Khai
    proc_kkn240 = TMDRadarProcessor("kkn240")
    px, py = proc_kkn240.latlng_to_pixel(nk_lat, nk_lng)
    assert px is not None and py is not None
    
    # skn240 (Sakon Nakhon 240km) should now cover Nong Khai
    proc_skn240 = TMDRadarProcessor("skn240")
    px, py = proc_skn240.latlng_to_pixel(nk_lat, nk_lng)
    assert px is not None and py is not None


