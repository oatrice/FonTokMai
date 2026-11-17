# Manual Verification Plan - Persist OCR Timestamps to Database and Expose via Frame Metadata API

- **Branch**: `feat/355-persist-ocr-timestamps`
- **MR / Issue ID**: Issue #355
- **Date**: 2026-11-17

---

## 📌 Prerequisites & Environment Setup
1. Python 3.11+ / 3.14 virtualenv with backend dependencies installed.
2. Local SQLite database or Cloud SQL / Neon connection.
3. Start backend locally:
   ```bash
   poetry run uvicorn app.main:app --host 0.0.0.0 --port 8000
   ```

---

## 🧪 Verification Scenarios

### Scenario 1: Fetching station radar frames with verified OCR timestamps
- **Goal**: Verify `GET /api/v1/radar/stations/{station_code}/frames` returns 6 frames with ISO 8601 UTC timestamps and epoch millis.
- **Steps**:
  1. Trigger frame persistence or seed radar frames for station `kkn240`.
  2. Send HTTP GET request:
     ```bash
     curl -s http://localhost:8000/api/v1/radar/stations/kkn240/frames | jq .
     ```
- **Expected Outcome**:
  - HTTP Status: `200 OK`
  - Response Body:
    ```json
    {
      "station_code": "kkn240",
      "frames": [
        {
          "index": 0,
          "url": "https://...",
          "timestamp_utc": "2026-11-17T04:30:00Z",
          "epoch_millis": 1763353800000,
          "is_verified": true
        }
      ]
    }
    ```

---

### Scenario 2: Station with cold or empty cache
- **Goal**: Verify endpoint gracefully returns empty list without 500 error when no frames exist.
- **Steps**:
  1. Query station without cached frames (e.g. `ubn240`).
     ```bash
     curl -s http://localhost:8000/api/v1/radar/stations/ubn240/frames | jq .
     ```
- **Expected Outcome**:
  - HTTP Status: `200 OK`
  - Response Body:
    ```json
    {
      "station_code": "ubn240",
      "frames": []
    }
    ```

---

### Scenario 3: Unknown station code validation
- **Goal**: Verify 404 response when querying invalid station code.
- **Steps**:
  ```bash
  curl -s -w "\nHTTP: %{http_code}\n" http://localhost:8000/api/v1/radar/stations/unknown_station/frames
  ```
- **Expected Outcome**:
  - HTTP Status: `404 Not Found`
  - Response Body: `{"detail": "Unknown radar station: unknown_station"}`

---

## 📸 Proof of Verification (Artifacts & Logs)
- **Automated Verification Summary**:
  ```text
  backend/venv/bin/pytest backend/tests/test_radar_endpoint.py -v
  ======================== 5 passed, 2 warnings in 1.93s =========================
  ```
- **Complete Radar Suite**:
  ```text
  backend/venv/bin/pytest backend/tests/test_radar_*.py
  ======================== 42 passed, 3 warnings in 2.01s ========================
  ```
- **TMD Processor Suite**:
  ```text
  backend/venv/bin/pytest backend/tests/test_tmd_*.py
  ================== 38 passed, 1 skipped, 1 warning in 40.78s ===================
  ```
