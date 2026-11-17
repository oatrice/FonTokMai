# Walkthrough - Prevent Cloud Run Container Queuing Starvation & Document Pub/Sub Push Setup

- **Issues**: [#352](https://gitlab.com/oatricedev/FonMaYang/-/work_items/352), [#353](https://gitlab.com/oatricedev/FonMaYang/-/work_items/353)
- **Branch**: `fix/352-353-cloudrun-pubsub`
- **Target Branch**: `dev`

## 🔍 Context & Problem
1. **Cloud Run Queue Starvation (#352)**:
   During peak execution periods, heavy background worker tasks (`/worker/check-rain` and `/worker/fetch-tmd-radar`) saturated container slots for up to 300 seconds. With `maxScale: 2` and `concurrency: 40`, the Cloud Run incoming request queue overflowed and dropped over 433 requests with HTTP 429 ("The request was aborted after waiting too long for an available instance"), 395 of which were on `/health`. This triggered false downtime alerts on external monitoring (UptimeRobot and Better Stack).
2. **Missing Pub/Sub Push Subscription (#353)**:
   GCP Cloud Billing has a budget configured (`fontokmai-api-monthly-budget`) publishing to `projects/fonmayang/topics/billing-alerts`. The backend implementation (`backend/app/routers/budget_webhook.py`) already handles Pub/Sub payloads to pause Cloud Scheduler jobs and revoke public access at 100% spend. However, the Pub/Sub push subscription was never provisioned in GCP, preventing automated emergency shutdown triggers when budgets were exceeded.

## 🛠️ Changes Implemented
1. **Cloud Run Concurrency & Max Scale Tuning (#352)**:
   - `backend/deploy/deploy_cloudrun.sh`: Updated `CLOUD_RUN_MAX_INSTANCES` default from 2 to 4 and `CLOUD_RUN_CONCURRENCY` default from 40 to 20.
   - `backend/deploy/apply_cloudrun_config.sh`: Updated `CLOUD_RUN_MAX_INSTANCES` default to 4 and `CLOUD_RUN_CONCURRENCY` default to 20.
   - `backend/deploy/cloudrun.env`: Updated `CLOUD_RUN_MAX_INSTANCES=4` and `CLOUD_RUN_CONCURRENCY=20`. This ensures headroom: 2 instances can run heavy workers while 2 instances remain responsive for API and `/health` probes.
2. **Pub/Sub Setup Runbook & Worker Rate Limiting (#353 & #352)**:
   - `docs/runbook_pubsub_setup.md`: Added operational runbook detailing:
     - Exact `gcloud pubsub subscriptions create billing-alerts-push-sub` command targeting `/api/v1/internal/budget-alert`.
     - Required IAM permissions for billing service account and Cloud Run runtime service account (`roles/cloudscheduler.admin`, `roles/run.admin`).
     - Mock payload publication and log verification procedures.
     - Cloud Tasks `webhook-worker-queue` tuning (`--max-concurrent-dispatches=5`, `--max-dispatches-per-second=2`) to prevent container saturation.
3. **Documentation**:
   - `CHANGELOG.md`: Added release notes under `## [Unreleased]`.

## 🧪 Verification
- `pytest backend/tests/test_deploy_env_sync.py backend/tests/test_budget_webhook.py`: 12 passed.
