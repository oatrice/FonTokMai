# Manual Verification: CI Vercel Deployment, Cloud Scheduler Scoping & Duration Optimization

## 📌 Overview
This verification covers the CI/CD and infrastructural improvements implemented across the FonTokMai platform:
1. **Cloud Scheduler & Telegram Webhook Scoping**: Restricting production webhook updates and Cloud Scheduler configuration strictly to `main` branch deployments, while resolving dynamic service names for `dev` and `staging`.
2. **Vercel Dual Deployment**: Adding automated Vercel CLI deployment jobs in GitLab CI (`dev`, `staging`, `main`), with graceful skipping when `VERCEL_TOKEN` is unset.
3. **CI Duration & Flakiness Optimizations**:
   - Fixing unmocked `WeatherManager` in `test_line_integration.py` (`test_line_webhook_success_flow`), dropping test duration from 61.5s to 0.02s.
   - Pre-building Next.js in `test_e2e` and configuring Playwright to start `next start` on CI, eliminating dev-server compilation delays and flaky navigation timeouts (#345).
   - Switching Android `CI_RUNNER_TAG` back to `docker` (local runner) to resolve 8-10 minute bottleneck on GitLab SaaS.

---

## 🧪 Verification Scenarios

### Scenario 1: GitLab CI Configuration Validation
- **Prerequisites**: `glab` CLI installed and authenticated.
- **Step 1**: Run GitLab CI configuration linting:
  ```bash
  glab ci lint
  ```
- **Expected Outcome**:
  - `✓ CI/CD YAML is valid!`
  - YAML parses without schema errors or syntax violations.

### Scenario 2: Test Duration Benchmark (`test_line_integration.py`)
- **Prerequisites**: Python 3.11/3.14 virtualenv with backend requirements.
- **Step 1**: Run `test_line_integration.py` with duration reporting:
  ```bash
  cd backend
  pytest tests/test_line_integration.py --durations=5
  ```
- **Expected Outcome**:
  - All 8 tests pass in < 2.0s (previously ~62.9s).
  - `test_line_webhook_success_flow` completes in < 0.05s instead of hanging on external network timeouts.

### Scenario 3: Next.js Production Build & Playwright E2E Suite
- **Prerequisites**: Node.js 20+ with frontend dependencies installed.
- **Step 1**: Run production build:
  ```bash
  cd frontend
  npm run build
  ```
- **Step 2**: Run Playwright test suite in CI mode:
  ```bash
  CI=true npx playwright test e2e/home.spec.ts --project=chromium
  CI=true npx playwright test e2e/admin-radar.spec.ts --project=chromium
  ```
- **Expected Outcome**:
  - `npm run build` compiles in ~3-4s.
  - Playwright starts `next start` on port 3005 in ~100ms.
  - All 13 tests in `admin-radar.spec.ts` and 1 test in `home.spec.ts` pass without page navigation timeouts.

### Scenario 4: Cloud Run & Scheduler Environment Scoping Verification
- **Prerequisites**: Inspect `.gitlab-ci.yml` and `setup_schedulers.sh`.
- **Step 1**: Verify `deploy_cloud_run` logic for non-main branches:
  - When `$CI_COMMIT_BRANCH` is `dev` -> `DEPLOYED_SERVICE="fontokmai-api-dev"`
  - When `$CI_COMMIT_BRANCH` is `staging` -> `DEPLOYED_SERVICE="fontokmai-api-staging"`
  - When `$CI_COMMIT_BRANCH` is `main` -> `DEPLOYED_SERVICE="fontokmai-api"`
- **Step 2**: Verify Telegram webhook and Cloud Scheduler execution guard:
  - Branch `main` executes `curl .../setWebhook` and `./scripts/setup_schedulers.sh`.
  - Branch `dev` or `staging` outputs `ℹ️ Skipping Production Webhook and Cloud Scheduler update on non-main branch` without modifying production services.

### Scenario 5: Vercel CLI Token Presence & Deployment Guard
- **Prerequisites**: Inspect `deploy_vercel` job in `.gitlab-ci.yml`.
- **Step 1**: Verify behavior when `VERCEL_TOKEN` is unset:
  - Job logs `⚠️ VERCEL_TOKEN variable is not set in GitLab CI/CD Variables. Skipping Vercel deployment.` and exits with code 0 (non-blocking).
- **Step 2**: Verify behavior when `VERCEL_TOKEN` is set:
  - Pushes to `main` trigger `vercel deploy --prod --token="$VERCEL_TOKEN" --yes`.
  - Pushes to `staging`/`dev` trigger `vercel deploy --token="$VERCEL_TOKEN" --yes`.
