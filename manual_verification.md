# Manual Verification — feat/359-360-radar-sync-progress-and-refresh

## Overview
This MR implements real-time live TMD radar sync summary/progress reporting (Issue #360) and adds a dedicated section-level refresh button with auto-refresh polling to the 24-Hour Radar Station Health & Uptime Timeline card (Issue #359).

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

### 2. 24-Hour Radar Station Health Timeline Dedicated Refresh & Live Reconciliation (Issue #359 & Systematic Debugging)
- **Backend Components**:
  - `get_radar_health_timeline()` (`backend/app/routers/admin_radar_health.py`): reconciles stale cache frames (>60m) into explicit `offline` statuses across past buckets and the current 15-minute slot ("ปัจจุบัน"), avoiding misleading 100% false uptime when stations have been silent for hours.
  - `cmi240` (Chiang Mai disabled feed): correctly evaluates to 0% uptime and offline status matching live KPI cards.
  - `update_radar_cache()` (`backend/app/services/tmd_radar/cache.py`): records continuous health entries even on cache skip (`fresh` or `unchanged`).
- **Frontend Component**:
  - `/admin/radar` Section 1.5 ("ประวัติความพร้อมและสถานะการทำงาน 24 ชั่วโมง"): displays sampling coverage `({total_polls}/96 ช่วง)`.
- **API Proxy**: `/api/admin/radar/health-timeline`

#### Steps to Verify:
1. Scroll down to **Section 1.5: 24-Hour Radar Station Health & Uptime Timeline**.
2. Notice the new header control group adjacent to the status legend:
   - **"รีเฟรชไทม์ไลน์"** button with `RefreshCw` icon.
   - **"Auto 60s"** toggle button.
3. Observe station uptime badges and rightmost segments ("ปัจจุบัน"):
   - Stations that haven't received fresh frames in >60m accurately display `offline` (rose red) on the rightmost bucket instead of blank `no_data`, perfectly matching the top KPI summary card.
   - Uptime percentages no longer show false `100% Uptime` for unmonitored/offline stations, and display clear interval counts e.g. `(7/96 ช่วง)`.
   - Disabled stations (`cmi240`) show `0.0% Uptime` and all-red segments rather than `N/A`.
4. Click **"รีเฟรชไทม์ไลน์"**:
   - The icon spins smoothly and button text shows `"กำลังโหลด..."`.
   - Only `/api/admin/radar/health-timeline` is requested (verifiable in Browser DevTools Network tab).
   - The rest of the page (Fine-Tuning, Map, Stations table) does NOT re-fetch.
5. Click **"Auto 60s"**:
   - The indicator turns glowing sky-blue with a pulsing beacon dot.
   - Every 60 seconds, the timeline silently refreshes without shifting scroll position or reloading other sections.
   - Click again to turn off auto-refresh.
   - Navigate away from `/admin/radar`: interval timer is cleanly cancelled on unmount without memory leaks.

---

## 🧪 Automated Tests
- `pytest backend/tests/test_radar_health_timeline.py`: 7/7 passing (includes `test_health_timeline_reconciles_stale_cache_as_offline` and `test_health_timeline_disabled_cmi240`)
- `pytest backend/tests/test_admin_radar_router.py`: 4/4 passing (includes new `test_admin_radar_sync_endpoint_returns_summary`)
- Full backend pytest suite passing.
- Next.js production build (`npm run build`): Compiled successfully in 2.3s, 0 TypeScript errors.
