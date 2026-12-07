# Runbook: Pub/Sub Budget Alert Push Subscription & Worker Queue Setup

This runbook covers the manual GCP provisioning steps for:
1. **Issue #353**: Configuring the Pub/Sub push subscription for the automated budget alert / emergency shutdown webhook (`/api/v1/internal/budget-alert`).
2. **Issue #352**: Tuning the Cloud Tasks worker queue rate limits to prevent Cloud Run container queuing starvation.

---

## 1. Prerequisites

- GCP Project ID: `fonmayang`
- GCP Region: `asia-southeast1`
- Cloud Run Service: `fontokmai-api`
- IAM Roles needed:
  - `roles/pubsub.admin` or `roles/pubsub.editor`
  - `roles/cloudtasks.admin` or `roles/cloudtasks.queueAdmin`
  - `roles/iam.serviceAccountUser`

---

## 2. Pub/Sub Push Subscription Provisioning (#353)

GCP Cloud Billing publishes budget threshold notifications (80%, 100%) to the Pub/Sub topic `projects/fonmayang/topics/billing-alerts`. A push subscription delivers these notifications as HTTP POST requests to `fontokmai-api`.

### Step 2.1: Retrieve Cloud Run Endpoint URL

```bash
CLOUD_RUN_URL=$(gcloud run services describe fontokmai-api \
  --region asia-southeast1 \
  --project fonmayang \
  --format 'value(status.url)')

echo "Target Cloud Run URL: ${CLOUD_RUN_URL}"
```

### Step 2.2: Ensure Billing Service Account Has Publisher Permissions

```bash
BILLING_SA="serviceAccount:billing-budget-alert@system.gserviceaccount.com"

gcloud pubsub topics add-iam-policy-binding billing-alerts \
  --project=fonmayang \
  --member="${BILLING_SA}" \
  --role="roles/pubsub.publisher"
```

### Step 2.3: Create or Update the Non-Expiring Push Subscription

> [!NOTE]
> Always set `--expiration-period=never`. Without it, GCP auto-deletes inactive Pub/Sub subscriptions after 31 days (`Subscriber.InternalExpireInactiveSubscription`).
> If migrating from a legacy `billing-alerts-sub` subscription, delete `billing-alerts-sub` after verifying `billing-alerts-push-sub` to prevent duplicate deliveries.

Execute the following command to create the subscription targeting `/api/v1/internal/budget-alert`:

```bash
gcloud pubsub subscriptions create billing-alerts-push-sub \
  --topic=billing-alerts \
  --push-endpoint="${CLOUD_RUN_URL}/api/v1/internal/budget-alert" \
  --ack-deadline=60 \
  --message-retention-duration=10m \
  --expiration-period=never \
  --project=fonmayang
```

If the subscription `billing-alerts-push-sub` already exists, update both its push endpoint and expiration policy:

```bash
gcloud pubsub subscriptions modify-push-config billing-alerts-push-sub \
  --project=fonmayang \
  --push-endpoint="${CLOUD_RUN_URL}/api/v1/internal/budget-alert"

gcloud pubsub subscriptions update billing-alerts-push-sub \
  --project=fonmayang \
  --expiration-period=never
```

> [!IMPORTANT]
> **OIDC Push Auth Note:** Without `--push-auth-service-account`, Pub/Sub push relies on `allUsers` invoker access on `fontokmai-api`. Once a 100% budget breach revokes `allUsers`, subsequent push deliveries receive HTTP `403` even though `gcp-sa-pubsub` holds `roles/run.invoker`, until `/restore_public_access` restores `allUsers`.

### Step 2.4: Verify Cloud Run Runtime Permissions

Ensure the Cloud Run runtime service account (`cloud-run-runtime@fonmayang.iam.gserviceaccount.com`) has permissions to pause Cloud Scheduler jobs and modify IAM policies upon budget breach:

```bash
# Cloud Scheduler Admin to pause active jobs
gcloud projects add-iam-policy-binding fonmayang \
  --member="serviceAccount:cloud-run-runtime@fonmayang.iam.gserviceaccount.com" \
  --role="roles/cloudscheduler.admin"

# Cloud Run Admin to revoke public access
gcloud run services add-iam-policy-binding fontokmai-api \
  --region=asia-southeast1 \
  --project=fonmayang \
  --member="serviceAccount:cloud-run-runtime@fonmayang.iam.gserviceaccount.com" \
  --role="roles/run.admin"
```

### Step 2.5: Safe Dry-Run Verification

> [!WARNING]
> Pass **raw JSON** (NOT pre-`base64`-encoded) to `gcloud pubsub topics publish --message=...`, because Pub/Sub base64-encodes `message.data` automatically on push delivery.
> Use a safe `0.50` (`< 80%`) payload when testing Production so it neither revokes `allUsers` (`>= 100%`) nor dispatches a warning alert (`80%..99%`). Note that any `ratio < 0.80` payload resets `budget_alert_80_sent` / `emergency_shutdown` to `False` if currently `True` in DB (`budget_webhook.py`), so inspect `system_settings` before and after testing.

Send a safe mock budget message (50% threshold) to verify end-to-end delivery:

```bash
gcloud pubsub topics publish billing-alerts \
  --project=fonmayang \
  --message='{"budgetDisplayName":"fontokmai-api-monthly-budget","alertThresholdExceeded":0.50,"costAmount":15.0,"budgetAmount":30.0,"currencyCode":"THB"}'
```

Verify in Cloud Run logs that the warning notification is processed and Telegram alert is dispatched:

```bash
gcloud logging read 'resource.type="cloud_run_revision" AND resource.labels.service_name="fontokmai-api" AND textPayload=~"BudgetAlert"' \
  --limit 20 \
  --project fonmayang
```

---

## 3. Cloud Tasks Queue Rate Limiting (#352)

To prevent heavy background workers (`/worker/check-rain` and `/worker/fetch-tmd-radar`) from exhausting all Cloud Run container concurrency slots, tune the Cloud Tasks queue dispatch rate:

```bash
gcloud tasks queues update webhook-worker-queue \
  --max-concurrent-dispatches=5 \
  --max-dispatches-per-second=2 \
  --project=fonmayang \
  --location=asia-southeast1
```

### Verify Queue Configuration

```bash
gcloud tasks queues describe webhook-worker-queue \
  --project=fonmayang \
  --location=asia-southeast1
```
