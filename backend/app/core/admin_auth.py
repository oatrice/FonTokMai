"""Shared authentication for internal/admin-only API endpoints.

Every admin endpoint requires the `x-cron-secret` header to match the server's
`CRON_SECRET`. The check fails closed: if `CRON_SECRET` is not configured, all
requests are rejected instead of silently falling back to a default value.
"""

import os
import secrets
from typing import Optional

from fastapi import Header, HTTPException, status


def require_admin_secret(x_cron_secret: Optional[str] = Header(None)) -> None:
    """Validate the admin secret header using a constant-time comparison."""
    server_secret = os.getenv("CRON_SECRET")
    if (
        not server_secret
        or not x_cron_secret
        or not secrets.compare_digest(x_cron_secret, server_secret)
    ):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Unauthorized",
        )
