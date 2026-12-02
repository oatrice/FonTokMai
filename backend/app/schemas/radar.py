from pydantic import BaseModel, Field
from typing import List, Optional


class RadarFrameItem(BaseModel):
    index: int = Field(..., description="Chronological sequence index (0 = oldest, N-1 = newest)")
    timestamp: int = Field(..., description="Unix epoch timestamp in seconds")
    timestamp_iso: str = Field(..., description="ISO 8601 UTC timestamp")
    timestamp_utc: Optional[str] = Field(None, description="ISO 8601 UTC timestamp format")
    epoch_millis: Optional[int] = Field(None, description="Epoch timestamp in milliseconds")
    is_verified: bool = Field(True, description="Whether timestamp is verified via OCR")
    url: str = Field(..., description="Endpoint URL to fetch the WebP image frame")
    content_type: str = Field("image/webp", description="MIME content type")
    file_size_bytes: Optional[int] = Field(None, description="Size of the image frame in bytes")
    width: Optional[int] = Field(None, description="Image frame width in pixels")
    height: Optional[int] = Field(None, description="Image frame height in pixels")


class RadarFramesResponse(BaseModel):
    station_code: str = Field(..., description="Radar station unique code (e.g. kkn240, skn240)")
    station_name: str = Field(..., description="Human-readable station name")
    updated_at: str = Field(..., description="ISO 8601 timestamp of the latest radar update")
    count: int = Field(..., description="Number of radar frames returned")
    frames: List[RadarFrameItem] = Field(..., description="List of radar frames sorted chronologically")
    status: str = Field("ok", description="Status string: 'ok' or 'no_frames'")
