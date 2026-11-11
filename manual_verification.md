# Manual Verification: Cloud Scheduler CI Alpine Execution & JSON Parser Fix

## 📌 Overview
This verification covers the resolution of the silent failure in `backend/scripts/setup_schedulers.sh` when executed in Alpine Linux container environments (`google/cloud-sdk:alpine`) during GitLab CI deployment.

---

## 🔍 Root Cause Analysis
- **Missing Dependencies**: `google/cloud-sdk:alpine` runs Alpine Linux which lacks `python3` and `jq` by default.
- **Silent Pipe Failure**: `python3 -c ... | while read ...` exited with code 127 from python3, but because `pipefail` was not enabled, the pipeline returned code 0 and printed a false "Success" message while creating 0 scheduler jobs.
- **Resolution**:
  1. Added `set -eo pipefail`.
  2. Implemented `jq` JSON parsing with auto-installation via `apk add --no-cache jq` (or `apt-get` for Debian).
  3. Preserved `python3` fallback.
  4. Explicit error exit when neither parser is available.

---

## 🧪 Verification Scenarios

### Scenario 1: Local / Alpine Container Syntax & Execution Verification
- **Command**:
  ```bash
  docker run --rm -v "$(pwd)/backend:/backend" -w /backend google/cloud-sdk:alpine sh -c "
    bash -n scripts/setup_schedulers.sh
  "
  ```
- **Expected Outcome**:
  - Script passes syntax checks without error.

### Scenario 2: Alpine Container JSON Parsing
- **Command**:
  ```bash
  docker run --rm -v "$(pwd)/backend:/backend" -w /backend google/cloud-sdk:alpine sh -c "
    CONFIG_FILE='./config/schedulers.json'
    if ! command -v jq >/dev/null 2>&1; then apk add --no-cache jq >/dev/null 2>&1; fi
    jq -c '.[]' \"\$CONFIG_FILE\" | while read -r j; do
      echo \"Parsed: \$(echo \"\$j\" | jq -r '.job_name')\"
    done
  "
  ```
- **Expected Outcome**:
  - All 5 jobs (`fonmayang-disasters-freq`, `fonmayang-fetch-radar`, `fonmayang-check-rain`, `fonmayang-disasters-infreq`, `fonmayang-sync-burn-rate`) are parsed cleanly.

### Scenario 3: Live GCP Verification
- **Command**:
  ```bash
  gcloud scheduler jobs list --location=asia-southeast1 --project=fonmayang
  ```
- **Expected Outcome**:
  - All 5 Cloud Scheduler jobs are created, displaying their expected schedule, HTTP target, and initial state (`ENABLED` / `PAUSED`).
