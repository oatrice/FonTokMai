# Manual Verification: Radar Frame Schema Consolidation & OCR Circuit Breaker (#361, #362)

## Prerequisites
- Working directory: `backend/`
- Python 3.11+ with project dependencies installed (`pytest`, `httpx`, `fastapi`)
- Active local or remote test database

---

## Step 1: Verify Schema Consolidation & file_size_bytes via Pytest
Run the unit test verifying that `RadarFrameItem` schema exposes `timestamp_iso`, omits `content_type`, and populates `file_size_bytes`:

```bash
pytest backend/tests/test_radar_frames.py -v -k "test_get_radar_frames_with_seeded_cache"
```

**Expected Outcome:**
- Output shows `PASSED`
- Response frames verify:
  - `timestamp_iso` is formatted with ISO 8601 offset (e.g. `2026-11-19T04:18:47+00:00`)
  - `timestamp_utc` is preserved as backward-compatible alias
  - `content_type` is absent from frame dictionary
  - `file_size_bytes` is a non-null integer representing image byte length

---

## Step 2: Verify OCR.space HTTP 429 Circuit Breaker & Cooldown
Run the unit tests verifying OCR.space cooldown activation and bypass behavior:

```bash
pytest backend/tests/test_ocr_service.py -v -k "test_ocr_space"
```

**Expected Outcome:**
- All 3 tests pass:
  - `test_ocr_space_429_triggers_cooldown`: 429 sets `is_ocr_space_in_cooldown() == True` and parses `Retry-After: 600`.
  - `test_ocr_space_bypasses_call_during_cooldown`: Subsequent calls during cooldown immediately return `None` without dispatching HTTP calls.
  - `test_ocr_space_resumes_after_cooldown_expires`: Network calls resume cleanly once cooldown timestamp has passed.

---

## Step 3: Run Full Radar & OCR Test Suite
Verify that no regressions were introduced to existing radar or OCR logic:

```bash
pytest backend/tests/test_radar_frames.py backend/tests/test_ocr_service.py
```

**Expected Outcome:**
- 14 passed, 3 skipped, 0 failed.
