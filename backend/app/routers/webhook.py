from fastapi import APIRouter, Request, BackgroundTasks
import logging
from datetime import datetime, timezone
from app.services import telegram
from app.services.command_router import router as cmd_router
from app.routers.webhook_utils import (
    LAST_ACTIVE_LOCATION, LAST_PINNED_LOCATION,
    check_admin_access
)

router = APIRouter(
    prefix="/api/v1/telegram",
    tags=["webhook"]
)

logger = logging.getLogger(__name__)

# Every callback query is acknowledged before any handling work (issue #22):
# a Cloud Run cold start plus a weather/DB round-trip can let the query expire,
# which makes Telegram answer 400 Bad Request. The weather-bound prefixes are
# additionally offloaded to Cloud Tasks and never answer a second time.
# Regression guard: tests/test_webhook_architecture.py checks this list.
ACK_FIRST_CALLBACK_PREFIXES = (
    "lock_target_",
    "unlock_target_",
    "switch_radar_",
    "switch_global_",
    "force_api_",
    "compare_api_",
    "raw_",
    "presence_ans_",
)


def _callback_toast_text(data: str) -> str:
    """Toast shown while the button's work runs; empty for instant DB actions."""
    if data.startswith("lock_target_"):
        return "กำลังล็อคเป้ากลุ่มฝน..."
    if data.startswith("unlock_target_"):
        return "กำลังปลดล็อคกลุ่มฝน..."
    if data.startswith("switch_"):
        return "กำลังดึงข้อมูลใหม่..."
    if data.startswith("compare_api_"):
        return "กำลังดึงข้อมูลเปรียบเทียบ..."
    if data.startswith("presence_ans_"):
        return "กำลังตรวจสอบกลุ่มฝน..."
    if data.startswith(ACK_FIRST_CALLBACK_PREFIXES):
        return "กำลังประมวลผล..."
    return ""

from app.routers.webhook_callbacks import handle_callback_query
from app.routers.webhook_location import process_telegram_location
from app.routers import webhook_commands, webhook_admin, webhook_devmock
from app.routers.webhook_commands import (
    handle_mylocation_command,
    handle_radar_command,
    handle_rain_command,
    handle_lock_command,
    handle_unlock_command,
)
from app.routers.webhook_admin import (
    handle_metrics_command,
    handle_setbudget_command,
    handle_restore_public_access_command,
    handle_disable_public_access_command,
    handle_job_command,
    handle_status_command,
)
from app.routers.webhook_devmock import (
    handle_devmock_command,
    handle_tmd_fallback_command,
)




















@router.post("/webhook")
async def telegram_webhook(request: Request, background_tasks: BackgroundTasks):
    try:
        return await _telegram_webhook_impl(request, background_tasks)
    except Exception as e:
        logger.exception(f"Error in telegram_webhook: {e}")
        try:
            payload = await request.json()
            chat_id = payload.get("message", {}).get("chat", {}).get("id")
        except Exception:
            chat_id = None
        if chat_id:
            await telegram.send_telegram_message(chat_id, "⚠️ ระบบยุ่งชั่วคราว กรุณาลองใหม่อีกครั้ง")
        return {"status": "error", "detail": str(e)}















async def _telegram_webhook_impl(request: Request, background_tasks: BackgroundTasks):
    payload = await request.json()

    if "callback_query" in payload:
        callback_query = payload["callback_query"]
        query_id = callback_query.get("id")
        data = callback_query.get("data", "")

        # Issue #22: acknowledge every callback before any handling work, so a
        # Cloud Run cold start plus API latency cannot expire the query.
        if query_id:
            await telegram.answer_callback_query(query_id, text=_callback_toast_text(data))

        if data.startswith(ACK_FIRST_CALLBACK_PREFIXES):
            from app.services.cloud_tasks import CloudTasksService
            tasks_svc = CloudTasksService()
            if not await tasks_svc.enqueue_task("worker/handle-callback", {"callback_query": callback_query, "already_answered": True}):
                background_tasks.add_task(handle_callback_query, callback_query, already_answered=True)
            return {"status": "ok"}

        # Cheap DB-only actions still run inline but must not answer twice.
        await handle_callback_query(callback_query, already_answered=True)
        return {"status": "ok"}

    if "message" in payload:
        message = payload["message"]
        chat_id = message.get("chat", {}).get("id")
        date_ts = message.get("date", 0)

        # Handle pending updates: ignore messages older than 2 minutes (120 seconds)
        current_ts = datetime.now(timezone.utc).timestamp()
        if date_ts > 0 and (current_ts - date_ts) > 120:
            logger.warning(f"[WEBHOOK] Ignoring stale message from chat_id={chat_id} (age: {current_ts - date_ts:.1f}s)")
            return {"status": "ok", "ignored": "stale"}

        if "location" in message and chat_id:
            location = message["location"]
            lat = location.get("latitude")
            lng = location.get("longitude")

            if lat and lng:
                # Remember this chat's most recently pinned coordinate so that
                # a subsequent /lock (with no saved-location name) targets this
                # spot instead of falling back to the saved "home" location.
                LAST_PINNED_LOCATION[chat_id] = (float(lat), float(lng))

                # ส่งข้อความตอบกลับทันทีเพื่อให้ผู้ใช้รู้ว่าบอทได้รับข้อมูลแล้ว
                loading_msg_id = await telegram.send_telegram_message_return_id(
                    chat_id,
                    "⏳ กำลังประมวลผลเรดาร์และพยากรณ์อากาศ กรุณารอสักครู่..."
                )
                from app.services.cloud_tasks import CloudTasksService
                tasks_svc = CloudTasksService()
                payload = {
                    "chat_id": chat_id, "lat": lat, "lng": lng,
                    "message_id_to_edit": loading_msg_id
                }
                if not await tasks_svc.enqueue_task("worker/process-telegram-location", payload):
                    # ส่ง message_id ไปให้ background task เพื่อ edit ต่อเมื่อเสร็จ
                    background_tasks.add_task(
                        process_telegram_location, chat_id, lat, lng,
                        None, loading_msg_id
                    )
                return {"status": "ok"}

        text = message.get("text", "")
        username = message.get("from", {}).get("username", "")
        token_suffix = telegram.TELEGRAM_BOT_TOKEN[-4:] if len(telegram.TELEGRAM_BOT_TOKEN) >= 4 else "N/A"
        logger.info(f"[WEBHOOK] Received text='{text}' chat_id={chat_id} username={username} (Active Bot Token Suffix: ...{token_suffix})")

        from app.services.cloud_tasks import CloudTasksService
        tasks_svc = CloudTasksService()

        # Dispatch command via ZCode-inspired Command Router
        handled = await cmd_router.dispatch(
            text=text,
            chat_id=chat_id,
            username=username,
            background_tasks=background_tasks,
            check_admin_access_fn=check_admin_access,
            send_telegram_message_fn=telegram.send_telegram_message,
            send_telegram_message_return_id_fn=telegram.send_telegram_message_return_id,
            enqueue_task_fn=tasks_svc.enqueue_task,
        )
        if handled:
            return {"status": "ok"}



        logger.debug(f"[WEBHOOK] Unrecognized command or text, returning ignored. text='{text}'")

    return {"status": "ignored"}
