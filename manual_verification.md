# Manual Verification: Radar Frames WebP Proxy and Caching Endpoint (#354)

## 📌 Overview
This verification covers the high-performance radar frames proxy and caching endpoint in FonMaYang FastAPI backend. It enables mobile clients (Android & iOS) to download lightweight WebP radar frames (6 consecutive frames per station) for on-device nowcasting and UI display without hitting TMD servers directly.

---

## 🔍 Changes Summary
1. **Pydantic Schemas (`backend/app/schemas/radar.py`)**:
   - `RadarFrameItem`: metadata for individual frames (index, timestamp, timestamp_iso, url, content_type, width, height, file_size_bytes).
   - `RadarFramesResponse`: response container (station_code, station_name, updated_at, count, frames, status).
2. **Radar Frame Service (`backend/app/services/radar_frame_service.py`)**:
   - `get_station_frames()`: Retrieves and formats latest 6 frames chronologically.
   - `get_frame_webp()`: Resolves timestamp/latest, downloads raw image from storage, converts to WebP with `quality=80`, and caches in an in-memory LRU cache (`_MAX_CACHE_ENTRIES = 128`).
   - `encode_to_webp()`: Encodes image to WebP format with >60% bandwidth reduction.
3. **API Endpoints (`backend/app/routers/radar.py`)**:
   - `GET /api/v1/radar/stations/{station_code}/frames`: Returns frame metadata list with `Cache-Control: public, max-age=300`.
   - `GET /api/v1/radar/stations/{station_code}/frames/{frame_id}.webp`: Streams WebP binary (`image/webp`) with `ETag` and `Cache-Control`.
4. **WebP Pipeline Integration (`backend/app/services/tmd_radar/cache.py`)**:
   - Updated `save_polled_frame()` to accept `extension` and `content_type`.
   - Updated `update_radar_cache()` to encode cropped radar frames to `.webp` format before uploading to Cloud Storage.

---

## 🧪 Verification Scenarios

### Scenario 1: Automated Unit & Integration Tests (pytest)
- **Command**:
  ```bash
  pytest backend/tests/test_radar_frames.py backend/tests/test_radar_endpoint.py backend/tests/test_tmd_processor.py
  ```
- **Expected Outcome**:
  - All tests pass 100% (Green).
  - WebP compression efficiency test confirms >50% savings over JPEG.

### Scenario 2: Frame Metadata List Endpoint
- **Command**:
  ```bash
  curl -s -i "http://localhost:8000/api/v1/radar/stations/kkn240/frames"
  ```
- **Expected Outcome**:
  - HTTP `200 OK`.
  - Header: `Cache-Control: public, max-age=300`.
  - JSON payload contains `station_code: "kkn240"`, `count`, and list of `frames` sorted chronologically.

### Scenario 3: Stream WebP Binary Image
- **Command**:
  ```bash
  curl -s -i "http://localhost:8000/api/v1/radar/stations/kkn240/frames/latest.webp" | head -n 15
  ```
- **Expected Outcome**:
  - HTTP `200 OK`.
  - Header: `Content-Type: image/webp`.
  - Header: `Cache-Control: public, max-age=300`.

### Scenario 4: Non-Existent Station 404 Fallback
- **Command**:
  ```bash
  curl -s -i "http://localhost:8000/api/v1/radar/stations/invalid_station/frames"
  ```
- **Expected Outcome**:
  - HTTP `404 Not Found`.
  - JSON payload: `{"detail": "Radar station 'invalid_station' not found"}`.
