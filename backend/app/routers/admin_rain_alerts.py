"""Admin rain alert history endpoints (Issues #348, #349)."""

import json
import logging
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, List, Optional

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.admin_auth import require_admin_secret
from app.database import AsyncSessionLocal
from app.models import RainAlertLog
from app.services.radar_snapshot_service import generate_signed_url

logger = logging.getLogger(__name__)

router = APIRouter(
    tags=["Admin Rain Alerts"],
    dependencies=[Depends(require_admin_secret)],
)


async def get_async_db():
    async with AsyncSessionLocal() as session:
        yield session


def _parse_evaluation(raw: Optional[str]) -> Optional[Dict[str, Any]]:
    if not raw:
        return None
    try:
        parsed = json.loads(raw)
        return parsed if isinstance(parsed, dict) else None
    except (TypeError, ValueError):
        return None


@router.get("/rain-alert-log")
async def list_rain_alert_logs(
    station_id: Optional[str] = Query(None, description="Filter by radar station code"),
    limit: int = Query(50, ge=1, le=500),
    days: int = Query(30, ge=1, le=365),
    db: AsyncSession = Depends(get_async_db),
) -> Dict[str, Any]:
    """List stored rain alerts with freshly signed snapshot URLs.

    Signed URLs are generated per request because GCS caps V4 URL lifetime at
    7 days while the history window is 30+ days.
    """
    cutoff = datetime.now(timezone.utc).replace(tzinfo=None) - timedelta(days=days)

    stmt = select(RainAlertLog).where(RainAlertLog.triggered_at >= cutoff)
    if station_id:
        stmt = stmt.where(RainAlertLog.station_id == station_id)
    stmt = stmt.order_by(RainAlertLog.triggered_at.desc()).limit(limit)

    rows = (await db.execute(stmt)).scalars().all()

    items: List[Dict[str, Any]] = []
    for row in rows:
        snapshot_url = await generate_signed_url(row.storage_path) if row.storage_path else None
        items.append(
            {
                "id": row.id,
                "station_id": row.station_id,
                "triggered_at": row.triggered_at.isoformat() if row.triggered_at else None,
                "rain_level": row.rain_level,
                "storage_path": row.storage_path,
                "snapshot_url": snapshot_url,
                "evaluation": _parse_evaluation(row.evaluation_json),
            }
        )

    return {"items": items, "count": len(items)}


@router.get("/rain-alert-log/{log_id}/snapshot")
async def get_rain_alert_snapshot(
    log_id: int,
    db: AsyncSession = Depends(get_async_db),
):
    """Redirect to a fresh signed URL for one stored snapshot."""
    from fastapi.responses import RedirectResponse

    row = await db.get(RainAlertLog, log_id)
    if row is None:
        raise HTTPException(status_code=404, detail="Alert not found")
    if not row.storage_path:
        raise HTTPException(status_code=404, detail="No snapshot stored for this alert")

    signed_url = await generate_signed_url(row.storage_path)
    if not signed_url:
        raise HTTPException(status_code=503, detail="Snapshot storage is unavailable")

    return RedirectResponse(url=signed_url, status_code=307)
