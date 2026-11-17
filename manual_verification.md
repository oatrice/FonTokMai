# Manual Verification — Radar Station Health Check & 24-Hour Uptime Timeline

- **Issue**: [#347](https://gitlab.com/oatricedev/FonMaYang/-/work_items/347)
- **Branch**: `feat/347-radar-health-timeline`
- **Target**: `dev`

## 🎯 Verification Scope
Verify that radar station health records are persisted to database, exposed via `GET /api/v1/admin/radar/health-timeline` in 96 15-minute bucket slots, and rendered visually on the `/admin/radar` dashboard.

---

## 🧪 Automated Verification
Run all radar and health timeline unit tests:
```bash
pytest backend/tests/test_radar_health_timeline.py backend/tests/test_deploy_env_sync.py -v
```
**Expected Outcome:**
- `test_status_thresholds`: PASSED
- `test_persist_health_record`: PASSED
- `test_health_timeline_endpoint_returns_96_buckets`: PASSED
- `test_no_data_bucket`: PASSED
- `test_health_timeline_segmented_statuses`: PASSED
- `test_deploy_env_sync`: PASSED

---

## 🌐 Manual API Verification

### 1. Fetch 24-Hour Health Timeline
```bash
curl -s "http://localhost:8000/api/v1/admin/radar/health-timeline" | jq .
```
**Expected Response:**
```json
{
  "status": "ok",
  "total_buckets": 96,
  "bucket_minutes": 15,
  "stations": [
    {
      "code": "kkn240",
      "name": "Khon Kaen (240km)",
      "uptime_percentage": 100.0,
      "total_polls": 96,
      "segments": [ ... ]
    }
  ]
}
```

### 2. Filter Single Station
```bash
curl -s "http://localhost:8000/api/v1/admin/radar/health-timeline?station_code=skn240" | jq .
```
**Expected Response:** Only 1 station in array (`skn240`) with exactly 96 bucket slots.

---

## 🖥️ UI Verification
1. Navigate to `http://localhost:3000/admin/radar`
2. Scroll to Section 1.5: **ประวัติความพร้อมและสถานะการทำงาน 24 ชั่วโมง (24-Hour Radar Station Health & Uptime Timeline)**
3. Verify horizontal bar with 96 segmented blocks per station:
   - 🟢 Green: Online (latency <= 30m)
   - 🟡 Yellow: Delayed (latency 31-60m)
   - 🔴 Red: Offline (latency > 60m)
   - ⚫ Dark slate: No data
4. Hover over individual segment to verify tooltip displays bucket timestamp and latency.
