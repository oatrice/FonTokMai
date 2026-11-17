#!/bin/bash
set -eo pipefail
# Script to create/update Google Cloud Scheduler jobs pointing to Cloud Run

PROJECT_ID=${GCP_PROJECT:-"fonmayang"}
LOCATION=${GCP_LOCATION:-"asia-southeast1"}
SERVICE_NAME="${CLOUD_RUN_SERVICE:-fontokmai-api}"

# 1. Fetch Cloud Run URL (supports environment override for test/isolated runs)
if [ -z "${BASE_URL:-}" ]; then
  echo "Fetching Cloud Run URL for service '$SERVICE_NAME' in '$LOCATION'..."
  BASE_URL=$(gcloud run services describe $SERVICE_NAME \
    --platform managed \
    --region $LOCATION \
    --project $PROJECT_ID \
    --format 'value(status.url)' 2>/dev/null || true)
fi

if [ -z "$BASE_URL" ]; then
  echo "Error: Could not determine BASE_URL for service '$SERVICE_NAME'."
  exit 1
fi

echo "Found Cloud Run URL: $BASE_URL"

# 2. Get CRON_SECRET from .env or env var
if [ -z "$CRON_SECRET" ]; then
  # Try to read from .env if running locally
  if [ -f "../.env" ]; then
    CRON_SECRET=$(grep -E '^CRON_SECRET=' ../.env | cut -d '=' -f2 | tr -d '"' | tr -d "'")
  elif [ -f "./.env" ]; then
    CRON_SECRET=$(grep -E '^CRON_SECRET=' ./.env | cut -d '=' -f2 | tr -d '"' | tr -d "'")
  fi
fi

if [ -z "$CRON_SECRET" ]; then
  echo "CRON_SECRET not found in environment or .env. Using fallback."
  CRON_SECRET="default_secret_for_local_testing"
fi

# Function to setup a scheduler job
setup_job() {
  local JOB_NAME=$1
  local SCHEDULE=$2
  local ENDPOINT=$3
  local DESCRIPTION=${4:-"⚠️ DO NOT EDIT - Managed by CI/CD setup_schedulers.sh"}
  local STATE=${5:-""}
  local FORCE_RESUME=${6:-"false"}

  local FULL_URL="${BASE_URL}/api/v1/cron/${ENDPOINT}"
  
  echo "--------------------------------------------------"
  echo "Configuring job: $JOB_NAME (Target State: ${STATE:-DEFAULT}, Force Resume: $FORCE_RESUME)"
  echo "Schedule: $SCHEDULE"
  echo "Target: $FULL_URL"
  
  # Check if exists and retrieve current live state in a single describe call
  local LIVE_STATE
  LIVE_STATE=$(gcloud scheduler jobs describe "$JOB_NAME" \
    --location="$LOCATION" \
    --project="$PROJECT_ID" \
    --format="value(state)" 2>/dev/null || true)

  if [ -n "$LIVE_STATE" ]; then
    echo "Updating existing job in GCP (Current live state: $LIVE_STATE)..."
    gcloud scheduler jobs update http "$JOB_NAME" \
      --location="$LOCATION" \
      --project="$PROJECT_ID" \
      --schedule="$SCHEDULE" \
      --uri="$FULL_URL" \
      --http-method="POST" \
      --update-headers="Content-Type=application/json,X-Cron-Secret=$CRON_SECRET" \
      --time-zone="Asia/Bangkok" \
      --max-retry-attempts=0 \
      --description="$DESCRIPTION"
  else
    echo "Creating new job in GCP..."
    gcloud scheduler jobs create http "$JOB_NAME" \
      --location="$LOCATION" \
      --project="$PROJECT_ID" \
      --schedule="$SCHEDULE" \
      --uri="$FULL_URL" \
      --http-method="POST" \
      --headers="Content-Type=application/json,X-Cron-Secret=$CRON_SECRET" \
      --time-zone="Asia/Bangkok" \
      --max-retry-attempts=0 \
      --description="$DESCRIPTION"
  fi

  # Apply state logic
  if [ "$STATE" = "PAUSED" ]; then
    echo "Pausing job $JOB_NAME as configured in schedulers.json..."
    gcloud scheduler jobs pause "$JOB_NAME" --location="$LOCATION" --project="$PROJECT_ID" || true
  elif [ -z "$LIVE_STATE" ]; then
    # New job defaults to ACTIVE unless configured otherwise
    echo "Activating new job $JOB_NAME..."
    gcloud scheduler jobs resume "$JOB_NAME" --location="$LOCATION" --project="$PROJECT_ID" || true
  elif [ "$LIVE_STATE" = "PAUSED" ]; then
    if [ "$STATE" = "ACTIVE" ] || [ "$FORCE_RESUME" = "true" ]; then
      echo "Force resuming job $JOB_NAME (state=$STATE, force_resume=$FORCE_RESUME)..."
      gcloud scheduler jobs resume "$JOB_NAME" --location="$LOCATION" --project="$PROJECT_ID" || true
    else
      echo "Job $JOB_NAME is currently PAUSED in GCP. Preserving paused state."
    fi
  else
    echo "Resuming job $JOB_NAME..."
    gcloud scheduler jobs resume "$JOB_NAME" --location="$LOCATION" --project="$PROJECT_ID" || true
  fi
}

# 3. Setup Jobs from JSON config
CONFIG_FILE="${CONFIG_FILE:-$(dirname "$0")/../config/schedulers.json}"

if [ ! -f "$CONFIG_FILE" ]; then
  echo "Error: Configuration file not found at $CONFIG_FILE"
  exit 1
fi

echo "Loading jobs from $CONFIG_FILE..."

# Ensure jq or python3 is available
if [ "${FORCE_PYTHON_PARSER:-}" != "true" ] && ! command -v jq >/dev/null 2>&1 && ! command -v python3 >/dev/null 2>&1; then
  if command -v apk >/dev/null 2>&1; then
    echo "Installing jq via apk..."
    apk add --no-cache jq >/dev/null 2>&1 || true
  elif command -v apt-get >/dev/null 2>&1; then
    echo "Installing jq via apt-get..."
    apt-get update -qq && apt-get install -y -qq jq >/dev/null 2>&1 || true
  fi
fi

if [ "${FORCE_PYTHON_PARSER:-}" != "true" ] && command -v jq >/dev/null 2>&1; then
  jq -c '.[]' "$CONFIG_FILE" | while read -r j; do
    job_name=$(echo "$j" | jq -r '.job_name')
    schedule=$(echo "$j" | jq -r '.schedule')
    endpoint=$(echo "$j" | jq -r '.endpoint_path')
    desc=$(echo "$j" | jq -r '.description // "⚠️ DO NOT EDIT - Managed by CI/CD setup_schedulers.sh"')
    state=$(echo "$j" | jq -r '.state // ""')
    force_resume=$(echo "$j" | jq -r '.force_resume // false')
    setup_job "$job_name" "$schedule" "$endpoint" "$desc" "$state" "$force_resume"
  done
elif command -v python3 >/dev/null 2>&1; then
  python3 -c "
import json, sys
try:
    with open(sys.argv[1]) as f:
        jobs = json.load(f)
    for j in jobs:
        desc = j.get('description', '⚠️ DO NOT EDIT - Managed by CI/CD setup_schedulers.sh')
        state = j.get('state', '')
        force_resume = str(j.get('force_resume', False)).lower()
        job_name = j['job_name']
        schedule = j['schedule']
        endpoint = j['endpoint_path']
        print(f\"setup_job '{job_name}' '{schedule}' '{endpoint}' '{desc}' '{state}' '{force_resume}'\")
except Exception as e:
    print(f'echo \"Failed to parse JSON: {e}\"; exit 1')
" "$CONFIG_FILE" | while read -r cmd; do
    eval "$cmd"
done
else
  echo "❌ Error: Neither jq nor python3 is installed. Cannot parse $CONFIG_FILE." >&2
  exit 1
fi
echo "✅ Cloud Scheduler configuration complete!"
