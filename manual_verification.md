# Manual Verification: Dynamic Runtime Mock Weather State & Predict Query Param

## 📌 Overview
This verification covers the runtime dynamic mock state feature in FonMaYang backend, which enables testing client rain prediction, alerts, and WorkManager/BGAppRefreshTask without waiting for actual rain.

---

## 🔍 Changes Summary
1. `GET /api/v1/weather/predict`:
   - Supports `?mock_state=rain|cloudy|clear|reset`.
   - Reads `RainbowService._mock_state` or `MOCK_WEATHER_STATE` env variable.
   - When set to `rain`, returns synthetic rain points (15m, 30m, 45m with mm/h > 0) to trigger alert evaluation in Android/iOS clients.
2. `POST /api/v1/weather/mock`:
   - Accepts JSON `{"state": "rain"|"cloudy"|"clear"|"reset"}` to update the runtime mock state dynamically.
3. Telegram Devmock:
   - Command `/devmock api <state>` to toggle the API mock state on the fly.
4. Test Guard:
   - Added `conftest.py` guard for Python 3.14 Proto metaclass import compatibility.

---

## 🧪 Verification Scenarios

### Scenario 1: Automated Unit & Integration Tests (pytest)
- **Command**:
  ```bash
  uv run pytest backend/tests/test_api_weather.py backend/tests/test_devmock.py
  ```
- **Expected Outcome**:
  - All 12 tests pass successfully with 0 errors.

### Scenario 2: REST API Query Param Test (`mock_state=rain`)
- **Command**:
  ```bash
  curl -s "http://localhost:8000/api/v1/weather/predict?lat=13.75&lng=100.50&mock_state=rain" | jq .
  ```
- **Expected Outcome**:
  - Response contains synthetic prediction points with `rain_mm` > 0 and `source: "rainbow_mock_rain"`.

### Scenario 3: Runtime Dynamic Mock State Switching
- **Command**:
  ```bash
  # 1. Set mock to rain
  curl -s -X POST "http://localhost:8000/api/v1/weather/mock" \
    -H "Content-Type: application/json" \
    -d '{"state": "rain"}' | jq .

  # 2. Query normal predict without query param
  curl -s "http://localhost:8000/api/v1/weather/predict?lat=13.75&lng=100.50" | jq .

  # 3. Reset mock state
  curl -s -X POST "http://localhost:8000/api/v1/weather/mock" \
    -H "Content-Type: application/json" \
    -d '{"state": "reset"}' | jq .
  ```
- **Expected Outcome**:
  - Step 1 returns `{"status": "ok", "mock_state": "rain"}`.
  - Step 2 returns mock rain predictions automatically.
  - Step 3 returns `{"status": "ok", "mock_state": null}`.
