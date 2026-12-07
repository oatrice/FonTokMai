# Walkthrough — Radar Station Health Check & 24-Hour Uptime Timeline

- **Issue**: [#347](https://gitlab.com/oatricedev/FonMaYang/-/work_items/347)
- **Branch**: `feat/347-radar-health-timeline`
- **Target Branch**: `dev`

## 🔍 Context & Problem
Currently, the `/admin/radar` dashboard only displays the instantaneous operational status (Online / Delayed / Offline) and latest frame latency for each radar station. When a station experiences intermittent outages, latency spikes, or temporary TMD feed drops, administrators cannot determine when the issue began, how long the station was degraded, or its overall 24-hour reliability percentage.

## 🛠️ Changes Implemented
1. **Database Schema & Models (`backend/app/models.py`)**:
   - Added `RadarStationHealth` model mapping to `radar_station_health` table with composite index `ix_health_station_time` on `(station_code, polled_at)` storing polling time, latency in minutes, and operational status.
2. **Repository Layer (`base.py`, `sqlite.py`, `firestore.py`)**:
   - Implemented `persist_health_record(station_code, polled_at, latency_minutes, status)`
   - Implemented `get_health_timeline(station_code=None, hours=24)`
3. **Background Radar Fetch Hook (`backend/app/services/tmd_radar/cache.py`)**:
   - Automatically records a `RadarStationHealth` record each time a station's radar feed is polled.
4. **Health Timeline REST Endpoint (`backend/app/routers/admin_radar_health.py`)**:
   - Implemented `GET /api/v1/admin/radar/health-timeline` dividing the rolling 24-hour window into 96 15-minute bucket slots per station and calculating uptime percentages.
   - Connected router to `admin_radar.py`.
5. **Admin Dashboard UI (`frontend/src/app/admin/radar/page.tsx` & Next.js API route)**:
   - Added `/api/admin/radar/health-timeline` route handler.
   - Added Section 1.5 Uptime Timeline card displaying color-coded 96-segment horizontal status bars (similar to GitHub / Datadog status monitors).
6. **Unit Tests & Version Sync**:
   - Added 5 unit tests in `backend/tests/test_radar_health_timeline.py` (100% pass).
   - Bumped version to `0.77.5` across `VERSION`, `backend/VERSION`, `frontend/package.json`, and `README.md`.
   - Updated `CHANGELOG.md`.

## 🧪 Verification
- `pytest backend/tests/test_radar_health_timeline.py backend/tests/test_deploy_env_sync.py`: 6/6 passed.
- All 47 radar tests in `backend/tests/test_radar_*.py`: 47/47 passed.
