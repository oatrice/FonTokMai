# Walkthrough: Preserve Manually Paused Cloud Scheduler Job States on Deployment

This Merge Request addresses Issue #350 by ensuring that CI/CD deployments (`setup_schedulers.sh`) do not forcefully unpause Google Cloud Scheduler jobs that were manually paused via the Google Cloud Console.

Closes #350

---

## 1. Background & Root Cause (Issue #350)
- During incident response, cost surges, or maintenance, on-call engineers manually pause Cloud Scheduler jobs (such as `fonmayang-check-rain` or `fonmayang-fetch-radar`) in GCP Console.
- Previously, `backend/scripts/setup_schedulers.sh` defaulted omitted `state` in `schedulers.json` to `"ACTIVE"` and unconditionally ran:
  ```bash
  gcloud scheduler jobs resume $JOB_NAME --location=$LOCATION --project=$PROJECT_ID || true
  ```
- Any subsequent code deployment or CI run immediately reactivated the paused jobs without operator consent, undoing critical incident mitigations.

---

## 2. Technical Implementation

### A. Single-Query Live State Detection & Latency Optimization
- In `backend/scripts/setup_schedulers.sh`, consolidated job existence checking and live state retrieval into a single `gcloud` command:
  ```bash
  LIVE_STATE=$(gcloud scheduler jobs describe "$JOB_NAME" \
    --location="$LOCATION" \
    --project="$PROJECT_ID" \
    --format="value(state)" 2>/dev/null || true)
  ```
- Halves network roundtrips during CI/CD scheduler deployment.

### B. Safe Precedence & State Parsing Logic
- In `jq` and `python3` parsers, omitted state in `schedulers.json` now defaults to empty string `""` rather than `"ACTIVE"`.
- If `LIVE_STATE` is `"PAUSED"`:
  - If the job explicitly specifies `"force_resume": true` or `"state": "ACTIVE"`, `gcloud scheduler jobs resume` is invoked.
  - Otherwise, logs `Job $JOB_NAME is currently PAUSED in GCP. Preserving paused state.` and skips `resume`.
- Newly created jobs (empty `LIVE_STATE`) default to `ACTIVE` unless declared as `PAUSED`.

### C. Guard Against Exit Code 1 on Already-Paused Jobs
- Added safe error handling (`|| true`) to `gcloud scheduler jobs pause` to prevent CI pipeline crashes under `set -eo pipefail` when GCP returns `FAILED_PRECONDITION: Job is already paused`.

### D. Offline / Subprocess Test Harness
- Added `CONFIG_FILE` and `BASE_URL` environment overrides in `setup_schedulers.sh`.
- Created comprehensive test suite in `backend/tests/test_setup_schedulers.py` using a `tmp_path` mock executable `gcloud` script in `PATH`, testing all 7 state combinations and parity between `jq` and `python3`.

---

## 3. Verification & Testing Summary
- **Syntax Check**: `bash -n backend/scripts/setup_schedulers.sh` passed cleanly.
- **Unit & Mock Tests**: All 7 scenarios in `backend/tests/test_setup_schedulers.py` passed in 4.37s.
- **Regression Tests**: `test_deploy_env_sync.py` and `test_scheduler.py` (19 passed) with zero failures.
