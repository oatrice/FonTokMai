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

### 2. 24-Hour Radar Station Health Timeline Dedicated Refresh (Issue #359)
- **Frontend Component**:
  - `/admin/radar` Section 1.5 ("ประวัติความพร้อมและสถานะการทำงาน 24 ชั่วโมง")
- **API Proxy**: `/api/admin/radar/health-timeline`

#### Steps to Verify:
1. Scroll down to **Section 1.5: 24-Hour Radar Station Health & Uptime Timeline**.
2. Notice the new header control group adjacent to the status legend:
   - **"รีเฟรชไทม์ไลน์"** button with `RefreshCw` icon.
   - **"Auto 60s"** toggle button.
3. Click **"รีเฟรชไทม์ไลน์"**:
   - The icon spins smoothly and button text shows `"กำลังโหลด..."`.
   - Only `/api/admin/radar/health-timeline` is requested (verifiable in Browser DevTools Network tab).
   - The rest of the page (Fine-Tuning, Map, Stations table) does NOT re-fetch.
4. Click **"Auto 60s"**:
   - The indicator turns glowing sky-blue with a pulsing beacon dot.
   - Every 60 seconds, the timeline silently refreshes without shifting scroll position or reloading other sections.
   - Click again to turn off auto-refresh.
   - Navigate away from `/admin/radar`: interval timer is cleanly cancelled on unmount without memory leaks.

---

## 🧪 Automated Tests
- `pytest backend/tests/test_admin_radar_router.py`: 4/4 passing (includes new `test_admin_radar_sync_endpoint_returns_summary`)
- Full backend pytest suite passing.
- Next.js production build (`npm run build`): Compiled successfully in 2.3s, 0 TypeScript errors.
