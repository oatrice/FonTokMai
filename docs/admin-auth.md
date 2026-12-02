# Admin Dashboard Authentication

The admin surface has two independent layers:

1. **Human login** — `/admin/*` pages and `/api/admin/*` proxies require a signed session cookie.
2. **Service secret** — the FastAPI admin endpoints (`/api/v1/admin/radar/*`, `/api/v1/admin/rain-alert-log`) require the `x-cron-secret` header. Only the Next.js server proxies hold that secret; it is never sent to the browser.

## Configuration

| Variable | Where | Required | Purpose |
|---|---|---|---|
| `ADMIN_DASHBOARD_PASSWORD` | Vercel (all environments) | Recommended | Password shown at `/admin/login`. |
| `ADMIN_SESSION_SECRET` | Vercel (all environments) | Optional | HMAC key for the session cookie; defaults to a value derived from the password. |
| `CRON_SECRET` | Vercel + Cloud Run + CI | Yes | API secret; also the fallback login password when `ADMIN_DASHBOARD_PASSWORD` is unset. |

Changing `ADMIN_DASHBOARD_PASSWORD` or `ADMIN_SESSION_SECRET` invalidates existing sessions immediately.

## Login

1. Open `https://<frontend>/admin/login`.
2. Enter `ADMIN_DASHBOARD_PASSWORD` (or `CRON_SECRET` when the dedicated password is unset).
3. The session lasts 12 hours; use **Logout** in the admin navbar to end it early.

If login returns 503, the server has neither `ADMIN_DASHBOARD_PASSWORD` nor `CRON_SECRET` configured.

## API access

```bash
curl -H "x-cron-secret: $CRON_SECRET" \
  "https://<backend>/api/v1/admin/rain-alert-log?days=7&limit=5"
```

Missing or wrong header returns `401 Unauthorized`. If `CRON_SECRET` is not set on the backend, every request is rejected (fail closed).

## Test notes

- Browser-facing admin routes are covered by `src/__tests__/admin-proxy.test.ts` and `src/lib/__tests__/admin-auth.test.ts`.
- Backend guard coverage lives in `backend/tests/test_admin_auth.py`.
- Playwright logs in once per test through `/api/admin/login`; its web server uses `ADMIN_DASHBOARD_PASSWORD=e2e-admin-password` unless overridden.
