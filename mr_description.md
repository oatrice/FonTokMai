# Merge Request Description

> Generated via ADLC Lifecycle Manager

## Risk & Impact Analysis


---

## Walkthrough & Changes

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


---

## Manual Verification Steps

# Manual Verification Plan - Preserve Manually Paused Cloud Scheduler States on Deployment

- **Branch**: `fix/350-preserve-paused-schedulers-on-deploy`
- **MR / Issue ID**: Issue #350
- **Date**: 2026-11-17

---

## 📌 Prerequisites & Environment Setup

1. **Environment Variables**:
   - `GCP_PROJECT`: (optional, default: `fonmayang`)
   - `GCP_LOCATION`: (optional, default: `asia-southeast1`)
   - `CLOUD_RUN_SERVICE`: (optional, default: `fontokmai-api`)
   - `CRON_SECRET`: Secret key for `/api/v1/cron/*` endpoints
2. **Tools Required**:
   - Google Cloud SDK (`gcloud`) authenticated with permission to view/manage Cloud Schedulers (`roles/cloudscheduler.admin` or `jobRunner`).
   - `jq` or `python3` for JSON parsing.

---

## 🧪 Verification Scenarios

### Scenario 1: Preserve Manually Paused Job in GCP Console
- **Goal**: Verify that a job paused manually in GCP Console (e.g. during an incident or maintenance) is NOT resumed when `setup_schedulers.sh` executes during CI/CD deployment.
- **Steps**:
  1. Manually pause a job in GCP:
     ```bash
     gcloud scheduler jobs pause fonmayang-check-rain --location=asia-southeast1 --project=fonmayang
     ```
  2. Confirm the job state is `PAUSED`:
     ```bash
     gcloud scheduler jobs describe fonmayang-check-rain --location=asia-southeast1 --project=fonmayang --format="value(state)"
     ```
  3. Execute `setup_schedulers.sh`:
     ```bash
     bash backend/scripts/setup_schedulers.sh
     ```
  4. Inspect the output logs and verify the job state in GCP:
     ```bash
     gcloud scheduler jobs describe fonmayang-check-rain --location=asia-southeast1 --project=fonmayang --format="value(state)"
     ```
- **Expected Outcome**:
  - Script output log contains:
    ```text
    Job fonmayang-check-rain is currently PAUSED in GCP. Preserving paused state.
    ```
  - `gcloud scheduler jobs describe` confirms the job remains `PAUSED`.

---

### Scenario 2: Force Resume via GitOps `force_resume: true`
- **Goal**: Verify that when an operator explicitly desires to reactivate a paused job, adding `"force_resume": true` in `schedulers.json` unpauses it.
- **Steps**:
  1. Add `"force_resume": true` to the job entry in `backend/config/schedulers.json`.
  2. Execute `setup_schedulers.sh`:
     ```bash
     bash backend/scripts/setup_schedulers.sh
     ```
  3. Verify the job state in GCP:
     ```bash
     gcloud scheduler jobs describe fonmayang-check-rain --location=asia-southeast1 --project=fonmayang --format="value(state)"
     ```
- **Expected Outcome**:
  - Script output log contains:
    ```text
    Force resuming job fonmayang-check-rain (state=, force_resume=true)...
    ```
  - GCP state updates to `ENABLED`.

---

### Scenario 3: Explicit `"state": "PAUSED"` in GitOps Config
- **Goal**: Verify that setting `"state": "PAUSED"` in `schedulers.json` pauses an active job and does not crash if the job is already paused (`FAILED_PRECONDITION`).
- **Steps**:
  1. Configure `"state": "PAUSED"` for `fonmayang-disasters-freq` in `schedulers.json`.
  2. Run `setup_schedulers.sh` twice consecutively:
     ```bash
     bash backend/scripts/setup_schedulers.sh
     bash backend/scripts/setup_schedulers.sh
     ```
- **Expected Outcome**:
  - First run pauses the job: `Pausing job fonmayang-disasters-freq as configured in schedulers.json...`.
  - Second run executes without crashing on `FAILED_PRECONDITION` error (guarded with `|| true`).
  - Both runs complete with return code `0`.

---

### Scenario 4: Automated Isolated Unit & Parity Verification
- **Goal**: Verify all 7 core scenarios using the mock environment fixture without needing GCP live access.
- **Steps**:
  ```bash
  pytest backend/tests/test_setup_schedulers.py -v
  bash -n backend/scripts/setup_schedulers.sh
  ```
- **Expected Outcome**:
  - All 7 tests pass (100% success rate):
    ```text
    backend/tests/test_setup_schedulers.py::test_preserve_paused_job_when_live_state_paused PASSED
    backend/tests/test_setup_schedulers.py::test_force_resume_when_live_state_paused_and_flag_set PASSED
    backend/tests/test_setup_schedulers.py::test_resume_when_live_state_paused_and_state_active PASSED
    backend/tests/test_setup_schedulers.py::test_job_explicitly_configured_paused PASSED
    backend/tests/test_setup_schedulers.py::test_pause_does_not_crash_when_already_paused PASSED
    backend/tests/test_setup_schedulers.py::test_new_job_defaults_to_active PASSED
    backend/tests/test_setup_schedulers.py::test_python3_parser_fallback_parity PASSED
    7 passed in 4.37s
    ```


