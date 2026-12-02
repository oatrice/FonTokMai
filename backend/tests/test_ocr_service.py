import pytest
import numpy as np
from datetime import datetime, timezone
from zoneinfo import ZoneInfo
from unittest.mock import patch, AsyncMock, MagicMock
import cv2
import sys
from unittest.mock import MagicMock
sys.modules['google.cloud.vision'] = MagicMock()
sys.modules['google.genai'] = MagicMock()
sys.modules['google.genai.types'] = MagicMock()

from app.services.ocr_service import OCRService

@pytest.fixture
def ocr_service():
    mock_repo_instance = AsyncMock()
    mock_repo_instance.get_radar_timestamp_cache = AsyncMock(return_value=None)
    mock_repo_instance.set_radar_timestamp_cache = AsyncMock()
    mock_repo_instance.check_and_increment_vision_quota = AsyncMock(return_value=True)
    service = OCRService(repo=mock_repo_instance)
    return service

def test_frame_to_png_bytes(ocr_service):
    img = np.zeros((10, 10, 3), dtype=np.uint8)
    png_bytes = ocr_service._frame_to_png_bytes(img)
    assert isinstance(png_bytes, bytes)
    assert len(png_bytes) > 0

def test_compress_for_ocr_space_large_image(ocr_service):
    # Create large 1600x1920 image with random noise simulating real radar image
    np.random.seed(42)
    large_img = np.random.randint(0, 256, (1600, 1920, 3), dtype=np.uint8)
    large_bytes = cv2.imencode('.png', large_img)[1].tobytes()
    assert len(large_bytes) > 500_000

    compressed_bytes = ocr_service._compress_for_ocr_space(large_bytes, max_dim=1024)
    assert len(compressed_bytes) < len(large_bytes)

    # Verify compressed image dimensions
    nparr = np.frombuffer(compressed_bytes, np.uint8)
    img_decompressed = cv2.imdecode(nparr, cv2.IMREAD_COLOR)
    assert img_decompressed is not None
    h, w = img_decompressed.shape[:2]
    assert max(h, w) <= 1024

def test_extract_timestamp_from_text(ocr_service):
    # Test DD/MM/YYYY HH:MM
    text1 = "some radar text 06/06/2026 09:30 some other text"
    ts1 = ocr_service._extract_timestamp_from_text(text1)
    
    expected_dt1 = datetime(2026, 6, 6, 9, 30, 0, tzinfo=timezone.utc)
    assert ts1 == int(expected_dt1.timestamp())

    # Test OCR text where space between date and time is omitted
    ts_nospace = ocr_service._extract_timestamp_from_text("2026-08-1013:15:00")
    expected_dt_nospace = datetime(2026, 8, 10, 13, 15, 0, tzinfo=timezone.utc)
    assert ts_nospace == int(expected_dt_nospace.timestamp())
    
    # Test YYYY-MM-DD HH:MM:SS
    text2 = "TMD RADAR 2026-06-06 09:30:15"
    ts2 = ocr_service._extract_timestamp_from_text(text2)
    expected_dt2 = datetime(2026, 6, 6, 9, 30, 15, tzinfo=timezone.utc)
    assert ts2 == int(expected_dt2.timestamp())
    
    # Test Invalid
    assert ocr_service._extract_timestamp_from_text("no date here") is None

@pytest.mark.asyncio
async def test_get_frame_timestamp_ocr_space_success(ocr_service):
    with patch.object(ocr_service, '_call_ocr_space', new_callable=AsyncMock) as mock_ocr:
        mock_ocr.return_value = "06/06/2026 10:00"
        
        frame = np.zeros((10, 10, 3), dtype=np.uint8)
        ts = await ocr_service.get_frame_timestamp(frame)
        
        expected_dt = datetime(2026, 6, 6, 10, 0, 0, tzinfo=timezone.utc)
        assert ts == int(expected_dt.timestamp())
        
        mock_ocr.assert_called_once()
        ocr_service.repo.set_radar_timestamp_cache.assert_called_once()

@pytest.mark.skip(reason="Hotfix #85: Bypassed Vision and Gemini fallback chain")
@pytest.mark.asyncio
async def test_get_frame_timestamp_gemini_fallback(ocr_service):
    with patch.object(ocr_service, '_call_cloud_vision', new_callable=AsyncMock) as mock_vision, \
         patch.object(ocr_service, '_call_gemini', new_callable=AsyncMock) as mock_gemini:
        
        # Vision fails
        mock_vision.return_value = "no text"
        # Gemini succeeds
        mock_gemini.return_value = "06/06/2026 11:00"
        
        frame = np.zeros((10, 10, 3), dtype=np.uint8)
        ts = await ocr_service.get_frame_timestamp(frame)
        
        expected_dt = datetime(2026, 6, 6, 11, 0, 0, tzinfo=timezone.utc)
        assert ts == int(expected_dt.timestamp())
        
        mock_vision.assert_called_once()
        mock_gemini.assert_called_once()
        ocr_service.repo.set_radar_timestamp_cache.assert_called_once()

@pytest.mark.skip(reason="Hotfix #85: Bypassed Vision and Gemini fallback chain")
@pytest.mark.asyncio
async def test_get_frame_timestamp_ocr_space_fallback(ocr_service):
    with patch.object(ocr_service, '_call_cloud_vision', new_callable=AsyncMock) as mock_vision, \
         patch.object(ocr_service, '_call_gemini', new_callable=AsyncMock) as mock_gemini, \
         patch.object(ocr_service, '_call_ocr_space', new_callable=AsyncMock) as mock_ocr_space:
        
        mock_vision.return_value = None
        mock_gemini.return_value = None
        mock_ocr_space.return_value = "06/06/2026 12:00"
        
        frame = np.zeros((10, 10, 3), dtype=np.uint8)
        ts = await ocr_service.get_frame_timestamp(frame)
        
        expected_dt = datetime(2026, 6, 6, 12, 0, 0, tzinfo=timezone.utc)
        assert ts == int(expected_dt.timestamp())
        
        mock_vision.assert_called_once()
        mock_gemini.assert_called_once()
        mock_ocr_space.assert_called_once()
        ocr_service.repo.set_radar_timestamp_cache.assert_called_once()

@pytest.mark.asyncio
async def test_get_frame_timestamp_fallback_ts(ocr_service):
    with patch.object(ocr_service, '_call_ocr_space', new_callable=AsyncMock) as mock_ocr_space, \
         patch.object(ocr_service, '_call_pytesseract', new_callable=AsyncMock) as mock_pytesseract:
        
        mock_ocr_space.return_value = None
        mock_pytesseract.return_value = None
        
        frame = np.zeros((10, 10, 3), dtype=np.uint8)
        # 1789391616 is 20:13:36 -> should quantize down to 20:00:00 (1789390800)
        unrounded_fallback = 1789391616
        expected_quantized = 1789390800
        ts = await ocr_service.get_frame_timestamp(frame, fallback_ts=unrounded_fallback)
        assert ts == expected_quantized
        ocr_service.repo.set_radar_timestamp_cache.assert_not_called()

@pytest.mark.skip(reason="Hotfix #85: Bypassed Vision quota check")
@pytest.mark.asyncio
async def test_get_frame_timestamp_cloud_vision_quota_exceeded(ocr_service):
    # Mock quota to return False (exceeded)
    ocr_service.repo.check_and_increment_vision_quota = AsyncMock(return_value=False)
    
    with patch.object(ocr_service, '_call_cloud_vision', new_callable=AsyncMock) as mock_vision, \
         patch.object(ocr_service, '_call_gemini', new_callable=AsyncMock) as mock_gemini:
        
        mock_gemini.return_value = "06/06/2026 13:00"
        
        frame = np.zeros((10, 10, 3), dtype=np.uint8)
        ts = await ocr_service.get_frame_timestamp(frame)
        
        expected_dt = datetime(2026, 6, 6, 13, 0, 0, tzinfo=timezone.utc)
        assert ts == int(expected_dt.timestamp())
        
        # Cloud vision should NOT be called
        mock_vision.assert_not_called()
        # Gemini should be called
        mock_gemini.assert_called_once()
        # Quota check should have been called
        ocr_service.repo.check_and_increment_vision_quota.assert_called_once()


@pytest.mark.asyncio
async def test_ocr_space_429_triggers_cooldown(ocr_service, monkeypatch):
    """Verify HTTP 429 response from OCR.space triggers the cooldown period."""
    ocr_service.ocr_space_key = "test_key"
    OCRService.reset_ocr_space_cooldown()

    mock_client = AsyncMock()
    mock_resp = MagicMock()
    mock_resp.status_code = 429
    mock_resp.headers = {"Retry-After": "600"}
    mock_resp.json.return_value = {"IsErroredOnProcessing": True, "ErrorMessage": ["Rate limit exceeded"]}
    mock_client.post = AsyncMock(return_value=mock_resp)

    monkeypatch.setattr("app.dependencies.get_http_client", lambda: mock_client)

    result = await ocr_service._call_ocr_space(b"fake_image_bytes")
    assert result is None
    assert OCRService.is_ocr_space_in_cooldown() is True
    assert OCRService.get_ocr_space_cooldown_remaining() > 500


@pytest.mark.asyncio
async def test_ocr_space_bypasses_call_during_cooldown(ocr_service, monkeypatch):
    """Verify subsequent OCR.space requests bypass network calls when cooldown is active."""
    ocr_service.ocr_space_key = "test_key"
    OCRService.reset_ocr_space_cooldown()

    # Manually activate cooldown for 300s
    OCRService.set_ocr_space_cooldown(300.0)
    assert OCRService.is_ocr_space_in_cooldown() is True

    mock_client = AsyncMock()
    mock_client.post = AsyncMock()
    monkeypatch.setattr("app.dependencies.get_http_client", lambda: mock_client)

    result = await ocr_service._call_ocr_space(b"fake_image_bytes")
    assert result is None
    # Must NOT dispatch any HTTP request
    mock_client.post.assert_not_called()


@pytest.mark.asyncio
async def test_ocr_space_resumes_after_cooldown_expires(ocr_service, monkeypatch):
    """Verify network requests resume once cooldown has expired."""
    ocr_service.ocr_space_key = "test_key"
    OCRService.reset_ocr_space_cooldown()

    # Set cooldown that expired in the past
    OCRService.set_ocr_space_cooldown(-1.0)
    assert OCRService.is_ocr_space_in_cooldown() is False

    mock_client = AsyncMock()
    mock_resp = MagicMock()
    mock_resp.status_code = 200
    mock_resp.json.return_value = {
        "IsErroredOnProcessing": False,
        "ParsedResults": [{"ParsedText": "2026-11-19 12:00:00"}]
    }
    mock_client.post = AsyncMock(return_value=mock_resp)
    monkeypatch.setattr("app.dependencies.get_http_client", lambda: mock_client)

    result = await ocr_service._call_ocr_space(b"fake_image_bytes")
    assert result == "2026-11-19 12:00:00"
    mock_client.post.assert_called_once()

