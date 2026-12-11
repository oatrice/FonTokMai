"""Regression tests for #382: retire kkn120 without deleting the row."""

from datetime import datetime
from sqlalchemy import create_engine, text
from sqlalchemy.orm import Session

import app.models  # noqa: F401 - register models before create_all
from app.database import Base
from app.main import ensure_schema_migrations
from app.models import RadarStationModel


def _kkn120(is_active: int) -> RadarStationModel:
    return RadarStationModel(
        code="kkn120",
        name="Khon Kaen (120km)",
        static_image_url="https://weather.tmd.go.th/kkn/kkn120_latest.gif",
        center_lat=16.4322,
        center_lng=102.8236,
        radius_km=120.0,
        lat_max=17.5,
        lng_min=102.0,
        lat_min=15.4,
        lng_max=103.6,
        is_active=is_active,
    )


def test_retire_kkn120_keeps_row_and_survives_reactivation():
    engine = create_engine("sqlite://")
    Base.metadata.create_all(engine)

    with Session(engine) as session:
        session.add(_kkn120(1))
        session.commit()

    with engine.begin() as conn:
        ensure_schema_migrations(conn)
        row = conn.execute(
            text(
                "SELECT is_active, retired_at, retired_reason, last_data_at "
                "FROM radar_stations WHERE code = 'kkn120'"
            )
        ).one()

    assert row.is_active == 0
    assert row.retired_at is not None
    assert "2023-04-22" in row.retired_reason
    assert row.last_data_at is not None

    # Reactivation is only is_active=1. A restart must not retire it again.
    with engine.begin() as conn:
        conn.execute(text("UPDATE radar_stations SET is_active = 1 WHERE code = 'kkn120'"))
        ensure_schema_migrations(conn)
        still_active = conn.execute(
            text("SELECT is_active FROM radar_stations WHERE code = 'kkn120'")
        ).scalar_one()

    assert still_active == 1
