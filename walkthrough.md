# Walkthrough - Persist OCR Timestamps to Database and Expose via Frame Metadata API

- **Issue**: [#355](https://gitlab.com/oatricedev/FonMaYang/-/work_items/355)
- **Branch**: `feat/355-persist-ocr-timestamps`
- **Version**: `0.77.4`

## 🔍 Context & Problem
Mobile clients (Android and iOS) previously ran OCR on raw radar frames or relied on synthetic timestamp subtraction (`now - idx * 600s`), consuming CPU/battery and risking time drift during storm tracking. The backend already extracts timestamps via `OCRService` during background polling, but only stored raw floats in JSON cache without exposing an explicit REST endpoint with ISO 8601 UTC metadata.

## 🛠️ Changes Implemented
1. **`backend/app/models.py`**:
   - Added `RadarFrame` model mapped to `radar_frames` table, storing `station_code`, `frame_idx`, `url`, `ocr_timestamp_utc`, `epoch_millis`, `is_verified`, and `created_at`.
2. **`backend/app/repositories/`**:
   - Added `get_radar_frames(station_code)` and `persist_radar_frames(station_code, frames)` across `BaseRepository`, `SQLiteLocationRepository`, and `FirestoreRepository`.
   - Included fallback to `radar_latest_cache.frames_json` if relational records have not yet been populated.
3. **`backend/app/services/tmd_radar/cache.py`**:
   - Enriched frame dicts during `update_radar_cache` with `index`, `timestamp_utc`, `epoch_millis`, and `is_verified`.
   - Added automatic persistence call to `repo.persist_radar_frames`.
4. **`backend/app/routers/radar.py`**:
   - Added `GET /api/v1/radar/stations/{station_code}/frames` returning verified timestamps and CDN URLs.
   - Validates station code against `STATIONS` and `radar_registry`, returning 404 for unknown stations.
5. **`backend/tests/test_radar_endpoint.py`**:
   - Added unit and router test suite covering success, empty cache, and 404 validation.
6. **Documentation & Versioning**:
   - Bumped `VERSION`, `backend/VERSION`, and `README.md` to `0.77.4`.
   - Updated `CHANGELOG.md` with release notes for Issue #355.

## 🧪 Verification
- `test_radar_endpoint.py`: 5/5 passed.
- `test_radar_*.py`: 42/42 passed.
- `test_tmd_*.py`: 38/38 passed.
- `test_deploy_env_sync.py`: 1/1 passed.
