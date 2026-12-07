# Manual Verification Plan - Backend Reliability + Rain Alert History (Plan C)

- **Branch**: `feat/351-348-349-backend-reliability-and-alert-history`
- **MR / Issue ID**: Issues `#351`, `#348`, `#349`
- **Date**: 2026-12-02

---

## 📌 Prerequisites & Environment Setup

1. Required environment variables (backend):
   ```bash
   DATABASE_URL=postgresql+asyncpg://...           # Neon connection
   WORKER_SECRET=<same value as Cloud Tasks header>
   WORKER_TASK_TIMEOUT_SECONDS=55                  # optional override
   RAIN_ALERT_LOG_ENABLED=true                     # optional kill switch
   RAIN_ALERT_SNAPSHOT_TIMEOUT_SECONDS=8           # optional
   RADAR_SNAPSHOT_BUCKET=fonmayang-radar-snapshots  # optional override
   ```
2. GCP credentials with `storage.objects.create` + `storage.objects.get` on the snapshot bucket.
3. Start the backend locally:
   ```bash
   cd backend
   uvicorn app.main:app --reload --port 8000
   ```
4. Start the frontend:
   ```bash
   cd frontend
   npm ci && npm run dev
   ```

---

## 🧪 Verification Scenarios

### Scenario 1: Timeout guard returns a clean skipped status (`#351`)

- **Goal**: A slow routine must not produce a Cloud Run 504 + Cloud Tasks retry storm.
- **Steps**:
  1. Temporarily set `WORKER_TASK_TIMEOUT_SECONDS=1`.
  2. Send a worker request:
     ```bash
     curl -X POST http://localhost:8000/worker/check-rain \
       -H "X-Worker-Secret: $WORKER_SECRET"
     ```
- **Expected Outcome**:
  - HTTP status `200`, body `{"status": "skipped", "reason": "timeout"}`.
  - Log contains `Worker check-rain exceeded 1.0s`.
  - Restore `WORKER_TASK_TIMEOUT_SECONDS=55` afterwards.

### Scenario 2: Normal worker run is unchanged

- **Steps**:
  1. With normal timeout, call `POST /worker/check-rain`.
- **Expected Outcome**:
  - HTTP `200`, body `{"status": "ok"}`, alerts still delivered.

### Scenario 3: Rain alert persists an audit row + snapshot (`#348`)

- **Steps**:
  1. Trigger a real alert for an active location (or wait for the next scheduler run).
  2. Query the audit trail:
     ```bash
     curl "http://localhost:8000/api/v1/admin/rain-alert-log?limit=5"
     ```
  3. Check the database:
     ```sql
     SELECT id, station_id, triggered_at, rain_level, storage_path
     FROM rain_alert_logs ORDER BY triggered_at DESC LIMIT 5;
     ```
  4. Confirm the blob exists:
     ```bash
     gcloud storage ls gs://fonmayang-radar-snapshots/radar_snapshots/
     ```
- **Expected Outcome**:
  - Alert notification is delivered exactly as before.
  - One new row per alerted rain location, with `storage_path` set (or `NULL` when capture failed).
  - No error escapes the alert path if GCS is unreachable — only a warning log.

### Scenario 4: Snapshot failure never blocks alerts (`#348` safety)

- **Steps**:
  1. Revoke/blank GCP credentials for the backend process (or point `RADAR_SNAPSHOT_BUCKET` at a bucket the account cannot write).
  2. Trigger an alert.
- **Expected Outcome**:
  - The Telegram/LINE alert still arrives.
  - Server log shows `[snapshot] Failed to upload snapshot ...` and the row is written with `storage_path = NULL`.

### Scenario 5: Admin history page renders fresh signed URLs (`#349`)

- **Steps**:
  1. Open `http://localhost:3000/admin/rain-alert-history`.
  2. Change the station filter and the 7/30/90-day window.
  3. Click `ดูภาพ` on a row that has a snapshot.
- **Expected Outcome**:
  - Table lists alerts newest first with Bangkok timestamps.
  - Rows without a snapshot show `ไม่มีภาพ`.
  - The modal shows the stored radar frame; the `snapshot_url` in the API response changes on every page load (fresh signature, 1-hour TTL).

### Scenario 6: Old history still works past the 7-day signing limit (`#349`)

- **Steps**:
  1. Insert a doc row with an old `triggered_at` (e.g. 20 days ago) and a valid `storage_path`.
  2. Reload the page and open the snapshot.
- **Expected Outcome**:
  - The image loads, proving the URL is minted at read time instead of stored.

### Scenario 7: Cloud Tasks queue policy is codified (`#351`)

- **Steps**:
  1. Run the provisioning script against a scratch project:
     ```bash
     bash backend/scripts/setup_gcp.sh
     gcloud tasks queues describe webhook-worker-queue --location=asia-southeast1
     ```
- **Expected Outcome**:
  - Queue shows `maxAttempts: 3`, `minBackoff: 10s`, `maxBackoff: 300s`, `maxDoublings: 3`.
  - Snapshot bucket exists (`gs://fonmayang-radar-snapshots`).

---

## ✅ Automated Coverage

- `backend/tests/test_worker_timeout.py` — timeout skip, normal path, real-error path.
- `backend/tests/test_rain_alert_log.py` — model persistence, nullable snapshot, upload/sign failure isolation, admin list + filters, alert-path non-fatal hook.
- Full backend suite and frontend lint/build run in CI.

## 🚫 Not Covered

- Real GCS V4 signing requires a service-account key or `iam.serviceAccounts.signBlob`; unsigned environments return `snapshot_url = null` and the UI shows `ไม่มีภาพ`.
- Cloud Tasks queue settings were not applied to production by this MR; the script must be run deliberately.
