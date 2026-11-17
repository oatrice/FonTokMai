# Manual Verification Plan - Prevent Cloud Run Queuing Starvation & Setup Pub/Sub Webhook

- **Branch**: `fix/352-353-cloudrun-pubsub`
- **MR / Issue IDs**: #352, #353
- **Date**: 2026-11-17

---

## 📌 Prerequisites & Environment Setup
1. Python virtualenv: `/Users/oatrice/Software Project/FonMaYang/backend/venv`
2. `gcloud` CLI authenticated with access to project `fonmayang` (for GCP commands).

---

## 🧪 Verification Scenarios

### Scenario 1: Deploy Scripts & Environment Configuration Sync (#352)
- **Goal**: Verify that updating `CLOUD_RUN_MAX_INSTANCES` and `CLOUD_RUN_CONCURRENCY` maintains consistency across deploy scripts and tests.
- **Steps**:
  ```bash
  /Users/oatrice/Software Project/FonMaYang/backend/venv/bin/pytest backend/tests/test_deploy_env_sync.py
  ```
- **Expected Outcome**:
  - `test_deploy_env_sync.py` passes with code 0.
  - Defaults in `backend/deploy/deploy_cloudrun.sh` match `backend/deploy/cloudrun.env` (`MAX_INSTANCES=4`, `CONCURRENCY=20`).

---

### Scenario 2: Pub/Sub Webhook Payload Processing (#353)
- **Goal**: Verify `POST /api/v1/internal/budget-alert` correctly decodes base64 Pub/Sub push payloads and executes budget actions (warning at 80%, shutdown at 100%).
- **Steps**:
  ```bash
  /Users/oatrice/Software Project/FonMaYang/backend/venv/bin/pytest backend/tests/test_budget_webhook.py -v
  ```
- **Expected Outcome**:
  - All 11 test cases in `test_budget_webhook.py` pass.
  - Base64 payload decoding, threshold checks, Cloud Scheduler pause mocks, and Telegram alerts pass.

---

### Scenario 3: Manual GCP Provisioning Verification (#353 & #352)
- **Goal**: Verify the commands in `docs/runbook_pubsub_setup.md` can be inspected and run on GCP.
- **Steps**:
  1. Inspect the runbook:
     ```bash
     cat docs/runbook_pubsub_setup.md
     ```
  2. Verify command syntax for Pub/Sub push subscription creation:
     ```bash
     gcloud pubsub subscriptions create billing-alerts-push-sub \
       --topic=billing-alerts \
       --push-endpoint="https://fontokmai-api-oasq6q44pq-as.a.run.app/api/v1/internal/budget-alert" \
       --ack-deadline=60 \
       --project=fonmayang
     ```
  3. Verify Cloud Tasks queue tuning syntax:
     ```bash
     gcloud tasks queues update webhook-worker-queue \
       --max-concurrent-dispatches=5 \
       --max-dispatches-per-second=2 \
       --project=fonmayang \
       --location=asia-southeast1
     ```
- **Expected Outcome**:
  - Runbook contains unambiguous, copy-pasteable commands with error recovery instructions.

---

## 📸 Proof of Verification (Automated Test Execution)

```text
============================= test session starts ==============================
platform darwin -- Python 3.14.7, pytest-9.1.0, pluggy-1.6.0
rootdir: /Users/oatrice/Software Project/FonMaYang/.worktrees/fix-352-353-cloudrun-pubsub
plugins: anyio-4.14.0, mock-3.15.1, cov-7.1.0, asyncio-1.4.0, respx-0.23.1
asyncio: mode=Mode.STRICT, debug=False, asyncio_default_fixture_loop_scope=None, asyncio_default_test_loop_scope=function
collected 12 items

backend/tests/test_deploy_env_sync.py .                                  [  8%]
backend/tests/test_budget_webhook.py ...........                         [100%]

======================== 12 passed, 2 warnings in 1.45s ========================
```
