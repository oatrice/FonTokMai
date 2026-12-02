#!/bin/bash
# Script to initialize and configure Google Cloud resources for FonMaYang

PROJECT_ID=${GCP_PROJECT:-"fonmayang"}
LOCATION=${GCP_LOCATION:-"asia-southeast1"}
QUEUE_NAME=${CLOUD_TASKS_QUEUE:-"webhook-worker-queue"}

echo "=================================================="
echo "☁️  Configuring Google Cloud Tasks"
echo "Project: $PROJECT_ID | Location: $LOCATION"
echo "=================================================="

# Check if queue exists
gcloud tasks queues describe $QUEUE_NAME --location=$LOCATION > /dev/null 2>&1

if [ $? -eq 0 ]; then
  echo "🔄 Queue '$QUEUE_NAME' already exists. Updating configuration..."
  gcloud tasks queues update $QUEUE_NAME \
    --location=$LOCATION \
    --max-attempts=3 \
    --min-backoff=10s \
    --max-backoff=300s \
    --max-doublings=3
  echo "✅ Update successful!"
else
  echo "✨ Creating new queue '$QUEUE_NAME'..."
  gcloud tasks queues create $QUEUE_NAME \
    --location=$LOCATION \
    --max-attempts=3 \
    --min-backoff=10s \
    --max-backoff=300s \
    --max-doublings=3
  echo "✅ Creation successful!"
fi

# ─────────────────────────────────────────────────────
# Radar snapshot bucket for rain alert history (Issue #348)
# ─────────────────────────────────────────────────────
SNAPSHOT_BUCKET=${RADAR_SNAPSHOT_BUCKET:-"fonmayang-radar-snapshots"}
echo ""
echo "🖼️  Ensuring radar snapshot bucket 'gs://$SNAPSHOT_BUCKET'..."
if gcloud storage buckets describe "gs://$SNAPSHOT_BUCKET" --project="$PROJECT_ID" > /dev/null 2>&1; then
  echo "  ✅ Bucket already exists."
else
  gcloud storage buckets create "gs://$SNAPSHOT_BUCKET" \
    --project="$PROJECT_ID" \
    --location="$LOCATION" \
    --uniform-bucket-level-access
  echo "  ✅ Bucket created."
fi

# ─────────────────────────────────────────────────────
# Cloud Logging Exclusion Filters (Issue #69)
# Reduce billing leak from high-frequency log ingestion
# ─────────────────────────────────────────────────────
echo ""
echo "📋 Configuring Cloud Logging exclusion filters..."

# Exclusion 1: EMSC WebSocket high-frequency streaming noise
EXCLUSION_NAME="emsc-websocket-debug-noise"
if gcloud logging sinks describe _Default --project="$PROJECT_ID" | grep -q "$EXCLUSION_NAME"; then
  echo "  🔄 Log exclusion '$EXCLUSION_NAME' already exists. Updating..."
  gcloud logging sinks update _Default \
    --project="$PROJECT_ID" \
    --update-exclusion="name=$EXCLUSION_NAME,filter=severity=DEBUG AND (jsonPayload.message:\"EMSC WebSocket\" OR jsonPayload.message:\"EMSC: non-JSON\"),description=Exclude EMSC WebSocket high-frequency DEBUG messages (Issue #69 cost optimization)" \
    --quiet
else
  gcloud logging sinks update _Default \
    --project="$PROJECT_ID" \
    --add-exclusion="name=$EXCLUSION_NAME,filter=severity=DEBUG AND (jsonPayload.message:\"EMSC WebSocket\" OR jsonPayload.message:\"EMSC: non-JSON\"),description=Exclude EMSC WebSocket high-frequency DEBUG messages (Issue #69 cost optimization)" \
    --quiet
  echo "  ✅ Created log exclusion: $EXCLUSION_NAME"
fi

# Exclusion 2: httpx request DEBUG logs (verbose HTTP client logging)
EXCLUSION_NAME_2="httpx-debug-verbose"
if gcloud logging sinks describe _Default --project="$PROJECT_ID" | grep -q "$EXCLUSION_NAME_2"; then
  echo "  🔄 Log exclusion '$EXCLUSION_NAME_2' already exists. Updating..."
  gcloud logging sinks update _Default \
    --project="$PROJECT_ID" \
    --update-exclusion="name=$EXCLUSION_NAME_2,filter=severity=DEBUG AND jsonPayload.name=\"httpx\",description=Exclude httpx DEBUG-level request/response logs in production (Issue #69)" \
    --quiet
else
  gcloud logging sinks update _Default \
    --project="$PROJECT_ID" \
    --add-exclusion="name=$EXCLUSION_NAME_2,filter=severity=DEBUG AND jsonPayload.name=\"httpx\",description=Exclude httpx DEBUG-level request/response logs in production (Issue #69)" \
    --quiet
  echo "  ✅ Created log exclusion: $EXCLUSION_NAME_2"
fi

echo "  ✅ Cloud Logging exclusion filters configured."
