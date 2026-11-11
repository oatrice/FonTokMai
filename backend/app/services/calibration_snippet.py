# backend/app/services/calibration_snippet.py
#
# Pure Python function to generate a full RadarStation Kotlin code block
# for pasting into RadarStationRepository.kt (FonMaYang #344).
#
# IMPORTANT: Maps backend catalog short codes (e.g. "hyi") to Android
# 240-suffix codes (e.g. "hyi240"). Backend keys are NOT renamed — only
# the generated snippet uses the Android code. See radar_station_imaging.md §4a.

# Backend catalog code → Android RadarStationRepository code
# Stations already using 240-suffix pass through unchanged.
_BACKEND_TO_ANDROID_CODE: dict[str, str] = {
    "hyi": "hyi240",
    "cri": "cri240",
    "tak": "tak240",
    "chn": "chn240",
    "ryg": "ryg240",
    "phs": "phs240",
    "srt": "srt240",
    "cmp": "cmp240",
    # Stations already using 240-suffix — identity mapping (no rename needed)
    "kkn240": "kkn240",
    "kkn120": "kkn120",
    "skn240": "skn240",
    "svp240": "svp240",
    "ubn240": "ubn240",
    "cmi240": "cmi240",
    "phs240": "phs240",
    "pkt240": "pkt240",
    "ntp240": "ntp240",
}


def to_android_code(backend_code: str) -> str:
    """Map a backend station code to its Android RadarStationRepository code."""
    return _BACKEND_TO_ANDROID_CODE.get(backend_code, backend_code)


def generate_kotlin_snippet(
    backend_code: str,
    name: str,
    lat_max: float,
    lng_min: float,
    lat_min: float,
    lng_max: float,
    center_lat: float,
    center_lng: float,
    radius_km: float,
    offset_lat: float = 0.0,
    offset_lng: float = 0.0,
    scale_lat: float = 1.0,
    scale_lng: float = 1.0,
    projection_type: str = "azimuthal",
) -> str:
    """
    Generate a full RadarStation(...) Kotlin code block for pasting into
    RadarStationRepository.kt. Always uses the Android-side station code.

    The calibration block is always included — if all params are identity
    (offsetLat=0, offsetLng=0, scaleLat=1, scaleLng=1), the comment says so.
    """
    android_code = to_android_code(backend_code)

    proj_map = {
        "azimuthal": "ProjectionType.AZIMUTHAL",
        "mercator": "ProjectionType.MERCATOR",
    }
    projection_kt = proj_map.get(projection_type.lower(), "ProjectionType.AZIMUTHAL")

    is_identity = (offset_lat == 0.0 and offset_lng == 0.0
                   and scale_lat == 1.0 and scale_lng == 1.0)
    calibration_comment = "  // identity — no calibration applied" if is_identity else ""

    return (
        f'RadarStation(\n'
        f'    code = "{android_code}",\n'
        f'    name = "{name}",\n'
        f'    bbox = BoundingBox(\n'
        f'        latMax = {lat_max:.4f}, lngMin = {lng_min:.4f},\n'
        f'        latMin = {lat_min:.4f}, lngMax = {lng_max:.4f}\n'
        f'    ),\n'
        f'    projectionType = {projection_kt},\n'
        f'    centerLat = {center_lat:.4f},\n'
        f'    centerLng = {center_lng:.4f},\n'
        f'    radiusKm = {radius_km:.1f},\n'
        f'    calibration = QuadCalibrationOffset({calibration_comment}\n'
        f'        offsetLat = {offset_lat:.4f},\n'
        f'        offsetLng = {offset_lng:.4f},\n'
        f'        scaleLat  = {scale_lat:.4f},\n'
        f'        scaleLng  = {scale_lng:.4f}\n'
        f'    )\n'
        f')'
    )
