"""Radar trial window guard.

Stops the scheduled radar work automatically when the owner's trial period ends.
The trial date is configured with ``RADAR_TRIAL_UNTIL`` (ISO-8601 date or
datetime; a bare date means 00:00 Asia/Bangkok).

Behaviour:
- before the date: radar jobs run as usual, with one Telegram warning in the
  last 24 hours;
- after the date: cron endpoints return ``skipped`` immediately, so no TMD
  download, upload or external API call is made; the two radar Cloud Scheduler
  jobs are paused best-effort once per hour and Telegram is notified once a day.

Every external action is best-effort: a failure only logs and never blocks the
skip response.
"""

import logging
import os
from datetime import datetime, timedelta, timezone
from typing import Any, Optional
from zoneinfo import ZoneInfo

import httpx

logger = logging.getLogger(__name__)

BKK_TZ = ZoneInfo("Asia/Bangkok")
RADAR_SCHEDULER_JOBS = ("fonmayang-fetch-radar", "fonmayang-check-rain")
WARN_WINDOW = timedelta(hours=24)
PAUSE_RETRY_WINDOW = timedelta(hours=1)

_pause_attempted_at: Optional[datetime] = None
_warned_for_day: Optional[str] = None


def trial_until() -> Optional[datetime]:
    """Return the configured trial end in UTC, or None when unset/invalid."""
    raw = os.getenv("RADAR_TRIAL_UNTIL", "").strip()
    if not raw:
        return None
    try:
        if len(raw) == 10:
            parsed = datetime.strptime(raw, "%Y-%m-%d").replace(tzinfo=BKK_TZ)
        else:
            parsed = datetime.fromisoformat(raw.replace("Z", "+00:00"))
    except ValueError:
        logger.error("[Trial] RADAR_TRIAL_UNTIL is not a valid ISO date: %r", raw)
        return None
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=BKK_TZ)
    return parsed.astimezone(timezone.utc)


def trial_state(now: Optional[datetime] = None) -> dict[str, Any]:
    """Describe the trial window at ``now`` (UTC)."""
    now = now or datetime.now(timezone.utc)
    until = trial_until()
    if until is None:
        return {"configured": False, "expired": False, "warn": False, "until": None}
    return {
        "configured": True,
        "expired": now >= until,
        "warn": now < until <= now + WARN_WINDOW,
        "until": until,
    }


def _reset_state_for_tests() -> None:
    global _pause_attempted_at, _warned_for_day
    _pause_attempted_at = None
    _warned_for_day = None


def _should_attempt_pause(now: datetime) -> bool:
    global _pause_attempted_at
    if _pause_attempted_at and now - _pause_attempted_at < PAUSE_RETRY_WINDOW:
        return False
    _pause_attempted_at = now
    return True


def pause_radar_scheduler_jobs() -> dict[str, str]:
    """Pause the two radar scheduler jobs. Best-effort; never raises."""
    results: dict[str, str] = {}
    try:
        from app.routers.webhook_utils import get_gcp_access_token, get_gcp_project_id, get_gcp_region

        token = get_gcp_access_token()
        project = get_gcp_project_id()
        region = get_gcp_region()
    except Exception as exc:  # pragma: no cover - depends on GCP creds
        logger.error("[Trial] cannot build Cloud Scheduler request: %s", exc)
        return {name: f"ERROR: {exc}" for name in RADAR_SCHEDULER_JOBS}

    headers = {"Authorization": f"Bearer {token}", "Content-Type": "application/json"}
    with httpx.Client(timeout=10) as client:
        for job_name in RADAR_SCHEDULER_JOBS:
            url = (
                "https://cloudscheduler.googleapis.com/v1/projects/"
                f"{project}/locations/{region}/jobs/{job_name}:pause"
            )
            try:
                resp = client.post(url, headers=headers)
                if resp.status_code == 200:
                    results[job_name] = "PAUSED"
                else:
                    logger.warning("[Trial] pause %s failed: HTTP %s", job_name, resp.status_code)
                    results[job_name] = f"HTTP_{resp.status_code}"
            except Exception as exc:  # pragma: no cover - network
                logger.error("[Trial] pause %s error: %s", job_name, exc)
                results[job_name] = f"ERROR: {exc}"
    return results


async def send_trial_notification(text: str) -> None:
    """Send one Telegram message to DEVELOPER_CHAT_IDS. Best-effort."""
    token = os.getenv("DEV_TELEGRAM_BOT_TOKEN") or os.getenv("TELEGRAM_BOT_TOKEN")
    chat_ids = [c.strip() for c in os.getenv("DEVELOPER_CHAT_IDS", "").split(",") if c.strip()]
    if not token or not chat_ids:
        logger.info("[Trial] Telegram not configured; skipping notification")
        return
    from app.dependencies import get_http_client

    client = get_http_client()
    for chat_id in chat_ids:
        try:
            await client.post(
                f"https://api.telegram.org/bot{token}/sendMessage",
                json={"chat_id": chat_id, "text": text, "parse_mode": "HTML",
                      "disable_web_page_preview": True},
                timeout=10,
            )
        except Exception as exc:  # pragma: no cover - network
            logger.error("[Trial] Telegram send failed for %s: %s", chat_id, exc)


async def handle_trial_gate(
    job_name: str, now: Optional[datetime] = None
) -> Optional[dict[str, Any]]:
    """Return a skip payload when the trial has expired, else None.

    Called before enqueuing any radar work, so an expired trial causes no TMD
    download, no snapshot upload, and no worker run.
    """
    state = trial_state(now)
    if not state["configured"]:
        return None

    moment = now or datetime.now(timezone.utc)
    until_iso = state["until"].astimezone(BKK_TZ).isoformat()
    day_key = moment.astimezone(BKK_TZ).date().isoformat()

    global _warned_for_day
    if state["expired"]:
        pause_result: dict[str, str] = {}
        if _should_attempt_pause(moment):
            pause_result = pause_radar_scheduler_jobs()
            logger.warning("[Trial] radar trial expired; pause result=%s", pause_result)
        if _warned_for_day != day_key:
            _warned_for_day = day_key
            await send_trial_notification(
                "⏰ <b>Radar trial ended</b>\n"
                f"RADAR_TRIAL_UNTIL = {until_iso}\n"
                f"Job <code>{job_name}</code> is now skipped (no TMD download, no upload).\n"
                "Radar scheduler jobs were paused best-effort; resume them only with owner approval."
            )
        return {
            "status": "skipped",
            "reason": "radar_trial_expired",
            "trial_until": until_iso,
            "scheduler": pause_result,
        }

    if state["warn"] and _warned_for_day != day_key:
        _warned_for_day = day_key
        await send_trial_notification(
            "⚠️ <b>Radar trial ends in under 24h</b>\n"
            f"RADAR_TRIAL_UNTIL = {until_iso}\n"
            "After that, fetch-tmd-radar and check-rain stop automatically and their "
            "Cloud Scheduler jobs are paused."
        )
    return None
