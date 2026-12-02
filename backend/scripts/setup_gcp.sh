#!/bin/bash
# Script to initialize and configure Google Cloud resources for FonMaYang

PROJECT_ID=${GCP_PROJECT:-"fonmayang"}
LOCATION=${GCP_LOCATION:-"asia-southeast1"}
QUEUE_NAME=${CLOUD_TASKS_QUEUE:-"webhook-worker-queue"}
RUNTIME_SA=${CLOUD_RUN_SERVICE_ACCOUNT:-"cloud-run-runtime@${PROJECT_ID}.iam.gserviceaccount.com"}

echo "=================================================="
echo "☁️  Configuring Google Cloud Tasks"
echo "Project: $PROJECT_ID | Location: $LOCATION"
echo "=================================================="

# Check if queue exists
gcloud tasks queues describe $QUEUE_NAME --location=$LOCATION --project="$PROJECT_ID" > /dev/null 2>&1

if [ $? -eq 0 ]; then
  echo "🔄 Queue '$QUEUE_NAME' already exists. Updating configuration..."
  gcloud tasks queues update $QUEUE_NAME \
    --location=$LOCATION \
    --project="$PROJECT_ID" \
    --max-attempts=3 \
    --min-backoff=10s \
    --max-backoff=300s \
    --max-doublings=3
  echo "✅ Update successful!"
else
  echo "✨ Creating new queue '$QUEUE_NAME'..."
  gcloud tasks queues create $QUEUE_NAME \
    --location=$LOCATION \
    --project="$PROJECT_ID" \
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
    --uniform-bucket-level-access \
    --public-access-prevention
  echo "  ✅ Bucket created."
fi

# Retention: keep radar snapshots for 90 days, then delete (Issue #366).
# Scoped to the snapshot prefix so unrelated objects in the bucket are untouched.
LIFECYCLE_FILE=$(mktemp)
cat > "$LIFECYCLE_FILE" <<'JSON'
{"rule":[{"action":{"type":"Delete"},"condition":{"age":90,"matchesPrefix":["radar_snapshots/"]}}]}
JSON
echo "  🗓️  Applying 90-day lifecycle rule..."
gcloud storage buckets update "gs://$SNAPSHOT_BUCKET" \
  --project="$PROJECT_ID" \
  --lifecycle-file="$LIFECYCLE_FILE" > /dev/null
rm -f "$LIFECYCLE_FILE"
echo "  ✅ 90-day lifecycle for radar_snapshots/"

# The Cloud Run runtime SA needs object access on the bucket, and the ability to
# sign V4 URLs for itself (V4 signing calls iam.serviceAccounts.signBlob).
echo "  🔐 Granting bucket access to $RUNTIME_SA..."
gcloud storage buckets add-iam-policy-binding "gs://$SNAPSHOT_BUCKET" \
  --project="$PROJECT_ID" \
  --member="serviceAccount:$RUNTIME_SA" \
  --role="roles/storage.objectAdmin" > /dev/null
echo "  ✅ Storage Object Admin on gs://$SNAPSHOT_BUCKET"

gcloud iam service-accounts add-iam-policy-binding "$RUNTIME_SA" \
  --project="$PROJECT_ID" \
  --member="serviceAccount:$RUNTIME_SA" \
  --role="roles/iam.serviceAccountTokenCreator" > /dev/null
echo "  ✅ Service Account Token Creator (signed URL support)"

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
