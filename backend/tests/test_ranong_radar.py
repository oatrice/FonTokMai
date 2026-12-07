# backend/tests/test_ranong_radar.py

"""Ranong (rng) preset that replaces the stale Chumphon (cmp) feed (#371)."""

from app.services.tmd_radar_config import STATIONS, BoundingBox
from app.services.tmd_radar_catalog import KNOWN_TMD_RADAR_PRESETS
from app.services.tmd_radar.processor import TMDRadarProcessor


def test_ranong_station_registered():
    assert "rng" in STATIONS, "Station 'rng' missing from STATIONS dictionary"
    st = STATIONS["rng"]
    assert st.code == "rng"
    assert st.static_image_url == "https://weather.tmd.go.th/rng/rng240_latest.jpg"
    assert st.loop_page_url == "https://weather.tmd.go.th/rng240Loop.php"
    assert st.loop_gif_url == "https://weather.tmd.go.th/rng/rngloop.gif"
    assert st.center_lat == 9.96
    assert st.center_lng == 98.63
    assert st.radius_km == 240.0
    assert isinstance(st.bbox, BoundingBox)


def test_ranong_catalog_preset():
    preset = next((p for p in KNOWN_TMD_RADAR_PRESETS if p["code"] == "rng"), None)
    assert preset is not None, "Ranong ('rng') preset missing from KNOWN_TMD_RADAR_PRESETS"
    assert preset["center_lat"] == 9.96
    assert preset["center_lng"] == 98.63
    assert preset["radius_km"] == 240.0
    # 1209x945 source: keep only the 945x945 radar square, drop the legend panel.
    assert preset["static_crop_x"] == 0
    assert preset["static_crop_y"] == 0
    assert preset["static_crop_width"] == 945
    assert preset["static_crop_height"] == 945
    assert preset["loop_crop_width"] == 945
    assert preset["loop_crop_height"] == 945


def test_ranong_bbox_contains_center_and_is_valid():
    st = STATIONS["rng"]
    assert st.bbox.lat_max > st.bbox.lat_min
    assert st.bbox.lng_max > st.bbox.lng_min
    assert st.bbox.lat_min < st.center_lat < st.bbox.lat_max
    assert st.bbox.lng_min < st.center_lng < st.bbox.lng_max
    # Bangkok is outside the Ranong coverage radius (crop is not nationwide).
    assert not (
        st.bbox.lat_min < 13.7563 < st.bbox.lat_max
        and st.bbox.lng_min < 100.5018 < st.bbox.lng_max
    )


def test_ranong_center_maps_to_crop_center():
    """The azimuthal projection assumes the crop centre is the radar centre."""
    processor = TMDRadarProcessor(station_code="rng")
    px, py = processor.latlng_to_pixel(9.96, 98.63)
    assert px is not None and py is not None
    assert abs(px - 472) <= 1
    assert abs(py - 472) <= 1


def test_ranong_240km_edge_maps_to_crop_edge():
    """A point 240 km due north of the radar sits on the crop's top edge."""
    processor = TMDRadarProcessor(station_code="rng")
    px, py = processor.latlng_to_pixel(9.96 + (240.0 / 111.32), 98.63)
    assert px is not None and py is not None
    assert abs(px - 472) <= 2
    assert py <= 2
