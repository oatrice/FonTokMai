# Manual Verification — feat/359-360-radar-sync-progress-and-refresh

## Overview
This MR implements real-time live TMD radar sync summary/progress reporting (Issue #360), interactive slot hover inspection, and 24-Hour Radar Station Health & Uptime Timeline live reconciliation with `kkn120` exclusion. Redundant section-level refresh controls (Issue #359) were evaluated and removed in favor of unified global controls.

---

## 🎯 Verification Scope

### 1. Live TMD Radar Sync Summary & Status (Issue #360)
- **Backend Components**:
  - `fetch_tmd_radar_routine()` (`backend/app/scheduler_tasks.py`): tracks per-station execution status and returns detailed sync summary `{total, succeeded, failed, duration_s, stations}`.
  - `POST /api/v1/admin/radar/sync` (`backend/app/routers/admin_radar.py`): includes `summary` in response payload.
- **Frontend Component**:
  - `/admin/radar` (`frontend/src/app/admin/radar/page.tsx`): displays animated TMD sync button state and rendered result summary banner showing total/succeeded station counts, execution duration, and failed station indicators.

#### Steps to Verify:
1. Navigate to `http://localhost:3000/admin/radar` in your browser.
2. In the top action bar, click **"ดึงภาพสดจาก TMD"**.
3. **During Sync:**
   - Button shows spinning indicator and changes label to `"กำลังดึงภาพ TMD..."`.
   - Button is disabled to prevent duplicate concurrent triggers.
4. **On Sync Completion:**
   - Dedicated sync result banner appears: `📡 สรุปผลการซิงค์ภาพสด TMD: X / Y สถานีสำเร็จ (<duration>s)`.
   - If any stations timed out or failed, individual station chips are displayed in red/amber with tooltip error details.
   - Banner can be dismissed via `✕ ปิด`.
   - Overall page status message updates cleanly.

---

### 2. 24-Hour Radar Station Health Timeline & Live Hover Inspection
- **Backend Components**:
  - `get_radar_health_timeline()` (`backend/app/routers/admin_radar_health.py`): reconciles stale cache frames (>60m) into explicit `offline` statuses across past buckets and the current 15-minute slot ("ปัจจุบัน"), avoiding misleading 100% false uptime when stations have been silent for hours. Excludes test station `kkn120`.
  - `cmi240` (Chiang Mai disabled feed): correctly evaluates to 0% uptime and offline status matching live KPI cards.
  - `update_radar_cache()` (`backend/app/services/tmd_radar/cache.py`): records continuous health entries even on cache skip (`fresh` or `unchanged`).
- **Frontend Component**:
  - `/admin/radar` Section 1.5 ("ประวัติความพร้อมและสถานะการทำงาน 24 ชั่วโมง"):
    - Interactive slot hover: hovering any 15-minute segment instantly updates the card header with time range (e.g., `18:00 - 18:15 น.`) and status label.
    - Simplified header: clean status legend without redundant polling or section-level buttons.
    - Global refresh integration: top header "รีเฟรชข้อมูล" and "ดึงภาพสดจาก TMD" refresh timeline data automatically.
- **API Proxy**: `/api/admin/radar/health-timeline`

#### Steps to Verify:
1. Scroll down to **Section 1.5: 24-Hour Radar Station Health & Uptime Timeline**.
2. Notice the clean status legend without redundant buttons.
3. Observe station uptime badges and rightmost segments ("ปัจจุบัน"):
   - Stations that haven't received fresh frames in >60m accurately display `offline` (rose red) on the rightmost bucket instead of blank `no_data`, perfectly matching the top KPI summary card.
   - Uptime percentages no longer show false `100% Uptime` for unmonitored/offline stations, and display clear interval counts e.g. `(7/96 ช่วง)`.
   - Disabled stations (`cmi240`) show `0.0% Uptime` and all-red segments rather than `N/A`.
   - Test station `kkn120` is hidden from the timeline.
4. **Interactive Hover Inspection**:
   - Hover cursor over any of the 96 segments for any station.
   - The station card header instantly displays the exact time window (e.g. `12:15 - 12:30 น. • พร้อมใช้งาน`) with scale pop-up.
5. Click **"รีเฟรชข้อมูล"** or **"ดึงภาพสดจาก TMD"** at top:
   - Timeline data is refreshed alongside all radar dashboards without requiring separate controls.

---

## 🧪 Automated Tests
- `pytest backend/tests/test_radar_health_timeline.py`: 8/8 passing (includes `test_health_timeline_reconciles_stale_cache_as_offline`, `test_health_timeline_disabled_cmi240`, and `test_health_timeline_excludes_kkn120`)
- `pytest backend/tests/test_admin_radar_router.py`: 4/4 passing (includes `test_admin_radar_sync_endpoint_returns_summary`)
- Full backend pytest suite passing.
- Next.js production build (`npm run build`): Compiled successfully with 0 TypeScript errors.
