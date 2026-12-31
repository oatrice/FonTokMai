# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Changed
- **Local scripts/tests paths (#208)**: milestone lock scripts, QA report generator, and e2e test suites now resolve paths from the repo location (`REPO_ROOT`) instead of a hardcoded machine-specific `FonMaYang` path, so they work after the folder rename and on other machines.

### Added
- **Ranong (rng) radar preset (#371)**: added the 240 km Ranong station (1209×945 static/loop frames, 945×945 map crop) to the backend catalog and runtime station registry so the upper Gulf/Andaman coast stays covered after the stale Chumphon (`cmp`) feed is deactivated.

### Fixed
- **Global-model false positives in proactive alerts (#27)**: the alert scheduler now skips `rainbow-global` by default (`ALERT_BLOCKED_ENDPOINTS`, comma-separated) and falls through to the next provider, so a coarse global forecast can no longer trigger a rain push when TMD radar/local data is available. User-triggered lookups still use every provider.
- **Telegram callback answered after slow work (#22)**: every callback query is now answered immediately on receipt, before any database or weather work, so a Cloud Run cold start plus API latency can no longer expire the query and return `400 Bad Request`. Weather-bound buttons (`presence_ans_*` included) then run in Cloud Tasks with `already_answered=True`; cheap DB actions run inline without answering a second time.
- **Admin login had no feedback or redirect (#372)**: `/admin/login` now keeps a "redirecting" state after a successful login and performs a full navigation to the target page, instead of an interrupted `router.replace()` that left the user on the form. Wrong passwords and network errors still show a visible alert.
- **Admin radar e2e flake (#345)**: the admin radar spec now logs in through Playwright's `baseURL`, waits for `domcontentloaded`, and gates on the map SVG with a 30 s budget while the suite runs with `test.slow()`, so a heavy first paint on a shared MR runner no longer fails as a `page.goto` timeout.

## [0.81.10] - 2026-12-12

### Added
- **Admin sync reasons on the radar page (#383)**: after a live sync, the summary banner now breaks down per-station reasons (`updated`/`fresh`/`unchanged`/`error`) with each station's last frame time, from the existing `station_details` sync payload. No backend or sync behavior change.


## [0.81.9] - 2026-12-11

### Fixed
- **Radar smoke secret precedence**: the post-deploy smoke check now prefers `CRON_SECRET` (the value `deploy_cloudrun.sh` sets on Cloud Run) over `CRON_SECRET_PROD`, whose current CI value diverges and caused a false 401. Unifying the two variables remains phase 2 of #381.


## [0.81.8] - 2026-12-11

### Added
- **Per-station sync reasons (#383)**: the radar sync summary now includes `skipped` and `station_details` with `reason` (`updated`/`fresh`/`unchanged`/`error`), `updated`, `error`, and `last_frame_timestamp` per station. The legacy `stations` map (`ok` / `error: ...`) is unchanged, and `succeeded` still counts only stations that stored a new frame.
- **Report-only post-deploy smoke check**: `backend/scripts/smoke_radar_prod.py` checks health, the public stations list (12 active stations, no DB-unavailable payload), and that the admin endpoint does not return 401. Runs in CI as an allow-failure job on `main` until the owner decides to make it blocking.


## [0.81.7] - 2026-12-11

### Fixed
- **#382 retirement migration on Postgres**: bind real datetimes for the TIMESTAMP columns and run the data update inside a savepoint, so a failed update can never roll back the added columns and break every radar station query.


## [0.81.6] - 2026-12-11

### Fixed
- **Radar test isolation**: the #382 station test now invalidates the radar registry cache after cleanup, so later TMD radar e2e tests no longer see temporary test stations and fail with "Location out of bounds".


## [0.81.5] - 2026-12-11

### Fixed
- **Radar station retirement (#382)**: `kkn120` is retired in the DB (`is_active=0` with `retired_at`, `retired_reason`, `last_data_at`) instead of being hidden by a hardcoded frontend filter. Default public/admin APIs and the admin UI now show the 12 active stations, while `?include_inactive=true` keeps the history searchable. Reactivate by setting `is_active=1` only, with no code change or new row.


## [0.81.4] - 2026-12-07

### Added
- **Radar trial auto-stop (`RADAR_TRIAL_UNTIL`)**: `/cron/fetch-tmd-radar` and `/cron/check-rain` return `skipped` before enqueuing once the configured date passes, so no TMD download, snapshot upload, or external call happens; the two radar Cloud Scheduler jobs are paused best-effort (once an hour) and Telegram warns 24 h ahead and on expiry. Empty value = no expiry.

### Changed
- Radar cron cadence halved: `fetch-radar` every 30 min at `:05/:35` (96 → 48 runs/day) and `check-rain` every 30 min (72 → 48), 168 → 96 runs/day total.

## [0.81.3] - 2026-12-03

### Fixed
- **Future-dated radar frames (#370)**: OCR now ignores timestamps more than 24 hours ahead (a misread year such as 2036 falls back to the TMD page timestamp), and `update_radar_cache` drops future-dated frames from the station cache so a station can no longer be pinned online forever.

## [0.81.2] - 2026-12-02

### Fixed
- **TMD radar fetching stalled since 2026-12-01 (#369)**: `/worker/fetch-tmd-radar` now fans out one Cloud Tasks task per station (`?station=<code>`) instead of polling all 12 inside a single 55 s-guarded request; each station task has its own 50 s guard and asks Cloud Tasks to retry only that station (5xx) when it runs long.
- **TMD timestamp formats**: OCR now parses the `DD.MM.YYYY HH:MM:SS` format printed on current TMD frames (and a `.` misread in the seconds field), so static images are accepted instead of always falling back to the loop GIF. `parse_html_timestamp` accepts the `v= 261202_2230` variant (space after `=`).
- **GIF fallback crash**: fixed an `UnboundLocalError` on `fallback_file_size` that failed whole stations (phs/srt/svp240) whenever WebP encoding succeeded.
- **Cache freshness window**: reduced from 20 min to `RADAR_FRESH_SKIP_SECONDS` (default 600 s) so each 15-minute scheduler tick stores the new frame instead of skipping it.

### Changed
- GIF fallback OCRs only the newest frame and derives the rest from the 15-minute cadence (was six OCR calls per station).
- Per-station time budget: bottom timestamp crop is tried before the full frame, GCS uploads run concurrently with a reused storage client, and GCS cleanup is throttled to once per hour per station (`RADAR_CLEANUP_INTERVAL_SECONDS`).
- GIF fallback trusts the TMD page timestamp (`v=YYMMDD_HHMM`) instead of spending an ocr.space call per station (the shared free tier returned 429 under the 13-station fan-out), and skips uploading frames that are not newer than the cached ones.
- Lowered the ocr.space request timeout to 6 s so a slow OCR backend cannot eat a station's 50 s budget.


## [0.81.1] - 2026-12-02

### Fixed
- **Admin radar proxies reachable again**: narrowed the Next.js backend rewrite to `/api/v1/:path*`. The previous `/api/:path*` afterFiles rewrite ran before dynamic routes and forwarded `/api/admin/radar/stations`, `/presets`, `/preview`, `/seed`, `/toggle`, and `/proxy-image/*` to the backend at the wrong path (404).

## [0.81.0] - 2026-12-02

### Added
- **Admin Dashboard Authentication**:
  - Added `ADMIN_DASHBOARD_PASSWORD`-protected login at `/admin/login` with an HMAC-signed, HttpOnly session cookie (12-hour TTL, `ADMIN_SESSION_SECRET` optional). Falls back to `CRON_SECRET` when no dedicated password is configured.
  - Added `proxy.ts` guarding every `/admin/*` page and `/api/admin/*` route; anonymous visitors are redirected to the login page and API calls receive `401`.
  - Added a Logout action to the admin navigation and a session check inside each admin proxy route (defence in depth).

### Security
- **Admin API secret enforcement**:
  - `GET /api/v1/admin/rain-alert-log`, its snapshot redirect, and every `/api/v1/admin/radar/*` endpoint (including `health-timeline`) now require the `x-cron-secret` header; the guard fails closed when `CRON_SECRET` is unset.
  - All browser calls to admin radar endpoints now go through server-side Next.js proxies that attach the secret, so `CRON_SECRET` is never exposed to the client.

## [0.80.0] - 2026-12-02

### Added
- **Rain Alert History with Radar Snapshots (#348, #349)**:
  - Added `RainAlertLog` model storing station, trigger time, rain level, evaluation payload, and the GCS blob path of the radar frame served at alert time.
  - Added `app/services/radar_snapshot_service.py` that captures the nearest station's latest WebP frame, uploads it to `fonmayang-radar-snapshots`, and never raises into the alert delivery path.
  - Added `GET /api/v1/admin/rain-alert-log` returning the 30-day history with freshly minted 1-hour signed URLs, plus `GET /api/v1/admin/rain-alert-log/{id}/snapshot` redirect for stored snapshots.
  - Added `/admin/rain-alert-history` admin page with station filter, alert table, and snapshot preview modal; added navigation entry and Next.js API proxy.

### Fixed
- **Worker Timeout Guard for Cloud Tasks (#351)**:
  - Wrapped `check_rain_and_alert()` and `fetch_tmd_radar_routine()` in a 55s `asyncio.wait_for` guard (`WORKER_TASK_TIMEOUT_SECONDS`), returning HTTP 200 `{"status": "skipped", "reason": "timeout"}` instead of letting Cloud Run hit its 300s request limit.
  - Codified Cloud Tasks retry policy in `scripts/setup_gcp.sh` (`--min-backoff=10s --max-backoff=300s --max-doublings=3`) and added the snapshot bucket provisioning step.

## [0.79.0] - 2026-12-02

### Added
- **OCR.space Global Rate-Limit Cooldown & Circuit Breaker (#361)**:
  - Added in-memory global circuit breaker in `OCRService` (`_cooldown_until`) to immediately bypass doomed OCR requests upon receiving HTTP 429 (Too Many Requests).
  - Automatically parses `Retry-After` response header or applies configurable cooldown (`OCR_SPACE_COOLDOWN_SECONDS`, default 900s).
  - Bypasses external HTTP calls during active cooldown, instantly falling back to default interval timestamps without server log spam.
  - Added unit tests in `backend/tests/test_ocr_service.py` covering cooldown trigger, bypass verification, and expiration behavior.

### Changed
- **RadarFrameItem Schema Consolidation & file_size_bytes Population (#362)**:
  - Standardized on `timestamp_iso` as canonical ISO 8601 UTC timestamp in `RadarFrameItem`, preserving `timestamp_utc` as deprecated alias.
  - Removed redundant `content_type` field from `RadarFrameItem` and `RadarFrameService`.
  - Populated `file_size_bytes` with actual WebP frame byte lengths recorded at conversion time in `TMDCacheMixin` (`update_radar_cache`).
  - Added unit tests in `backend/tests/test_radar_frames.py` asserting schema consolidation and non-null `file_size_bytes`.

## [0.78.0] - 2026-12-01

### Added
- **Radar Frames WebP Proxy & Caching Endpoint (#354)**:
  - Added REST endpoint `GET /api/v1/radar/stations/{station_code}/frames` returning metadata and WebP URLs for the latest 6 consecutive radar frames with `Cache-Control: public, max-age=300`.
  - Added image proxy endpoint `GET /api/v1/radar/stations/{station_code}/frames/{frame_id}.webp` streaming high-performance WebP images with in-memory LRU caching and HTTP cache headers.
  - Upgraded TMD radar caching pipeline (`TMDCacheMixin`) to compress raw radar frames into WebP format (>60% bandwidth reduction compared to raw TMD JPG/PNG).
  - Added Pydantic schemas `RadarFrameItem` and `RadarFramesResponse` in `app/schemas/radar.py` with full OpenAPI documentation support.
- **Vercel Dual Deployment in GitLab CI**:
  - Added `deploy_vercel` job in `.gitlab-ci.yml` supporting Vercel CLI deployments for `dev`, `staging`, and `main` (`--prod`).
  - Configured project-level variables `VERCEL_ORG_ID` and `VERCEL_PROJECT_ID` with automatic token checking.
- **Live TMD Radar Sync Result Summary & Progress (#360)**:
  - Updated `fetch_tmd_radar_routine()` in `backend/app/scheduler_tasks.py` to record per-station execution outcomes and return a comprehensive summary dictionary (`total`, `succeeded`, `failed`, `duration_s`, `stations`).
  - Updated `POST /api/v1/admin/radar/sync` in `backend/app/routers/admin_radar.py` to return the execution summary payload.
  - Added real-time sync result banner to `/admin/radar` dashboard displaying total/succeeded station counts, execution duration, and badges for any failed stations.
  - Added unit test `test_admin_radar_sync_endpoint_returns_summary` in `backend/tests/test_admin_radar_router.py`.

- **24-Hour Radar Station Health Timeline Dedicated Refresh Button & Auto-Polling (#359)**:
  - Added dedicated section-level refresh button ("รีเฟรชไทม์ไลน์") in Section 1.5 of `/admin/radar` allowing operators to re-fetch station health timeline data without reloading the entire page.
  - Added optional 60-second auto-refresh polling toggle ("Auto 60s") with active visual pulse indicator and automatic timer cleanup on unmount.

### Fixed
- **Radar Health Timeline & Stations Endpoint Resilience**:
  - Added exception handling and automatic fallback to `KNOWN_TMD_RADAR_PRESETS` in `backend/app/routers/admin_radar_health.py` and `backend/app/routers/admin_radar.py` when database connection is slow, sleeping, or unreachable.
  - Added 5-second connection timeout to asyncpg engine kwargs in `backend/app/database.py` to prevent hanging requests.
  - Fixed empty `stations: []` fallback on `/api/admin/radar/health-timeline` and aligned station counts between top KPI cards and coverage map.
- **Automated Git Tagging in GitLab CI (#358)**:
  - Updated `auto_git_tag` job in `.gitlab-ci.yml` to authenticate using `CI_GITLAB_TOKEN` variable with `PRIVATE-TOKEN:` header.
  - Added strict HTTP status validation (`HTTP 201 Created`) and error handling to prevent silent 403 failures.
- **24-Hour Radar Station Health & Uptime Reconciliation**:
  - Fixed false 100% uptime survivor bias in `backend/app/routers/admin_radar_health.py` by reconciling stale radar cache (>60m latency) with actual `offline` status across past buckets and the current 15-minute slot.
  - Aligned permanently disabled stations (e.g. `cmi240`) to evaluate to 0% uptime and offline segments matching the live dashboard overview cards.
  - Added continuous health check recording across fresh and unchanged cache skips in `backend/app/services/tmd_radar/cache.py` and `backend/app/scheduler_tasks.py`.
  - Added sampling interval indicators `({total_polls}/96 ช่วง)` to the timeline station cards on `/admin/radar`.
- **Prevent Test Suite Side Effects on GCP Cloud Scheduler (#363)**:
  - Added root `backend/conftest.py` and `backend/pytest.ini` so `pytest` blocks live `googleapis.com` / GCP calls and isolates test runs from GCP Cloud Scheduler state.
  - Added `backend/tests/test_gcp_test_guard.py` and expanded `backend/tests/test_worker_shutdown.py` and `backend/test_budget_webhook.py` to enforce the test isolation guard.
- **Non-Expiring Pub/Sub Budget Alert Push Subscription (#364)**:
  - Updated `backend/scripts/setup_budget_alert.sh` and `docs/runbook_pubsub_setup.md` to provision `billing-alerts-push-sub` with non-expiring configuration and document IAM `roles/cloudscheduler.admin` permissions.
  - Added `backend/tests/test_setup_budget_alert.py` to test script flags and dry-run behavior.


## [0.77.6] - 2026-11-17

### Fixed
- **GitLab CI Vercel Deployment Path**:
  - Removed redundant `cd frontend` in `deploy_vercel` job in `.gitlab-ci.yml`.
  - Fixes path duplication error `/builds/.../frontend/frontend` when Vercel project root directory is configured as `frontend`.
  - Added `.gitlab-ci.yml` to changes filter for automatic CI deployment triggers.

### Changed
- **Cloud Run Concurrency & Max Scale Defaults (#352)**:
  - Updated `backend/deploy/deploy_cloudrun.sh`, `backend/deploy/apply_cloudrun_config.sh`, and `backend/deploy/cloudrun.env` to increase default `CLOUD_RUN_MAX_INSTANCES` from 2 to 4 and decrease `CLOUD_RUN_CONCURRENCY` from 40 to 20.
  - Prevents queue starvation and HTTP 429 drops on `/health` during heavy background worker execution (`/worker/check-rain` and `/worker/fetch-tmd-radar`).

### Added
- **Pub/Sub Budget Alert Push Setup Runbook (#353)**:
  - Added `docs/runbook_pubsub_setup.md` documenting manual GCP configuration for Pub/Sub push subscription `billing-alerts-push-sub` targeting `/api/v1/internal/budget-alert`.
  - Documented Cloud Tasks `webhook-worker-queue` rate limiting tuning to keep dispatch rates within container concurrency capacity (#352).

## [0.77.5] - 2026-11-17

### Added
- **Radar Station Health Check & 24-Hour Uptime Timeline (#347)**:
  - Added `RadarStationHealth` model mapping to `radar_station_health` table with composite index on `(station_code, polled_at)` to record station status (`online`, `delayed`, `offline`), latency, and polling timestamps.
  - Implemented `persist_health_record` and `get_health_timeline` across `LocationRepository`, `SQLiteLocationRepository`, and `FirestoreLocationRepository`.
  - Added REST endpoint `GET /api/v1/admin/radar/health-timeline` returning 96 15-minute segmented bucket slots per station over the rolling 24-hour period, with uptime percentage calculation.
  - Added automatic station health persistence hook in `TMDCacheMixin.update_radar_cache` during radar polling.
  - Added Next.js API proxy route `/api/admin/radar/health-timeline` and 24-hour horizontal segmented timeline uptime visualization card to `/admin/radar` dashboard.
  - Added unit test suite in `backend/tests/test_radar_health_timeline.py`.

## [0.77.4] - 2026-11-17

### Added
- **Persist OCR Timestamps to Database and Expose via Frame Metadata API (#355)**:
  - Added `RadarFrame` SQLAlchemy model mapping to `radar_frames` table to store individual radar frames with verified OCR timestamps (`ocr_timestamp_utc`, `epoch_millis`, `is_verified`).
  - Added `get_radar_frames` and `persist_radar_frames` to `BaseRepository`, `SQLiteLocationRepository`, and `FirestoreRepository`.
  - Added REST endpoint `GET /api/v1/radar/stations/{station_code}/frames` returning verified ISO UTC timestamps and epoch millis for all available frames.
  - Updated `TMDCacheMixin.update_radar_cache` to enrich stored frame metadata and persist verified OCR timestamps to `radar_frames` table during background radar polling.
  - Added unit and router test suite in `backend/tests/test_radar_endpoint.py`.

## [0.77.3] - 2026-11-17

### Added
- **Dynamic Weather Mock State & Prediction Testing**:
  - Added `mock_state` query parameter to `GET /api/v1/weather/predict` and `MOCK_WEATHER_STATE` environment variable fallback in `RainbowService` for testing client rain alerts without relying on live radar.
  - Added REST endpoint `POST /api/v1/weather/mock` to set runtime dynamic mock state (`rain`, `cloudy`, `clear`, `reset`).
