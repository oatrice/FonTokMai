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
