from abc import ABC, abstractmethod
from datetime import datetime
from typing import Optional, Union, List
from app.models import UserLocation

class LocationRepository(ABC):
    @abstractmethod
    async def get_location(self, chat_id: Union[str, int], name: str = "default") -> Optional[UserLocation]:
        pass

    @abstractmethod
    async def get_user_locations(self, chat_id: Union[str, int]) -> list[UserLocation]:
        pass

    @abstractmethod
    async def save_location(
        self,
        chat_id: Union[str, int],
        lat: float,
        lng: float,
        retention_type: str,
        name: str = "default",
        platform: str = "telegram"
    ) -> UserLocation:
        pass

    @abstractmethod
    async def get_active_locations(self) -> list[UserLocation]:
        pass

    @abstractmethod
    async def update_last_alerted(
        self,
        location: UserLocation,
        alerted_time: Optional[datetime],
        max_rain: Optional[float] = None,
    ) -> UserLocation:
        """อัปเดตเวลาแจ้งเตือนล่าสุด และความรุนแรงของฝนที่แจ้งไป (mm/hr)"""
        pass

    @abstractmethod
    async def delete_location(self, chat_id: Union[str, int], name: str = "default") -> bool:
        pass

    @abstractmethod
    async def rename_location(self, chat_id: Union[str, int], old_name: str, new_name: str) -> bool:
        """เปลี่ยนชื่อพิกัดของผู้ใช้"""
        pass

    @abstractmethod
    async def snooze_location(self, chat_id: Union[str, int], name: str, hours: float = 4.0) -> Optional[UserLocation]:
        """ปิดการแจ้งเตือนชั่วคราวตามจำนวนชั่วโมงที่กำหนด"""
        pass

    @abstractmethod
    async def unsnooze_location(self, chat_id: Union[str, int], name: str) -> Optional[UserLocation]:
        """เปิดการแจ้งเตือนพิกัดที่ถูก Snooze อีกครั้งทันที"""
        pass

    @abstractmethod
    async def get_presence_answer(self, chat_id: Union[str, int], location_name: str) -> Optional[str]:
        """ดึงคำตอบ Presence Check ที่ยังไม่หมดอายุ ('yes' | 'no' | None)"""
        pass

    @abstractmethod
    async def set_presence_answer(self, chat_id: Union[str, int], location_name: str, answer: str, ttl_minutes: int = 120):
        """บันทึกคำตอบ Presence Check พร้อมกำหนดเวลาหมดอายุ Countdown"""
        pass

    @abstractmethod
    async def clear_expired_presence_cache(self) -> int:
        """ลบ Cache คำตอบ Presence ที่หมดอายุแล้ว"""
        pass

    @abstractmethod
    async def reset_presence_cache(self, chat_id: Union[str, int], location_name: str) -> bool:
        """รีเซ็ตหรือลบ Cache คำตอบ Presence ของพิกัดที่กำหนด"""
        pass


    @abstractmethod
    async def get_mock_state(self, chat_id: Union[str, int]) -> Optional[str]:
        """Get the developer mock state for a chat_id. Returns 'rain', 'clear', or None."""
        pass

    @abstractmethod
    async def set_mock_state(self, chat_id: Union[str, int], state: Optional[str]) -> None:
        """Set the developer mock state for a chat_id. Set to None to disable mock."""
        pass

    @abstractmethod
    async def get_global_dev_config(self) -> Optional[dict]:
        """Get the global developer configuration."""
        pass

    @abstractmethod
    async def set_global_dev_config(self, config: dict) -> None:
        """Set the global developer configuration."""
        pass

    @abstractmethod
    async def save_feedback(
        self,
        chat_id: Union[str, int],
        lat: float,
        lng: float,
        feedback_type: str,
        prediction_context: Optional[str] = None
    ):
        """Save user feedback (e.g. false_alarm) for ML improvements."""
        pass

    @abstractmethod
    async def has_disaster_alert_been_sent(self, chat_id: Union[str, int], event_id: str) -> bool:
        """Check if a disaster alert has already been processed and sent."""
        pass

    @abstractmethod
    async def mark_disaster_alert_sent(self, chat_id: Union[str, int], event_id: str, event_type: str) -> None:
        """Mark a disaster alert as sent to prevent duplicate processing."""
        pass

    @abstractmethod
    async def get_all_api_reliability(self) -> dict[str, float]:
        """ดึงคะแนนความแม่นยำของทุก API คืนค่าเป็น dict {endpoint: accuracy_score}"""
        pass

    @abstractmethod
    async def record_api_query_success(self, endpoint: str) -> None:
        """เพิ่มจำนวน total_queries ให้กับ API ที่ทำผลงานทายว่าฝนตกสำเร็จ"""
        pass

    @abstractmethod
    async def get_latest_radar_cache(self, station_code: str) -> Optional[dict]:
        """ดึงข้อมูล Cache ล่าสุดของสถานีเรดาร์ (คืนค่าเป็น dict ที่มี frames (list of dict with url, timestamp), created_at)"""
        pass

    @abstractmethod
    async def set_latest_radar_cache(self, station_code: str, frames: list, last_gif_fallback_time: float = 0.0) -> None:
        """บันทึกข้อมูล Cache ล่าสุดของสถานีเรดาร์ลงฐานข้อมูลแบบ Array 4 เฟรม"""
        pass

    @abstractmethod
    async def get_radar_frames(self, station_code: str) -> List[dict]:
        """ดึงรายการ radar frames ที่มี timestamp และ verification status ของสถานี"""
        pass

    @abstractmethod
    async def persist_radar_frames(self, station_code: str, frames: list) -> None:
        """บันทึกข้อมูล radar frames ลงตาราง radar_frames"""
        pass

    @abstractmethod
    async def get_system_settings(self) -> dict:
        """ดึงข้อมูล System Settings จากฐานข้อมูล"""
        pass

    @abstractmethod
    async def set_system_settings(self, settings: dict):
        """บันทึกข้อมูล System Settings ลงฐานข้อมูล"""
        pass

    @abstractmethod
    async def record_cron_run(
        self,
        routine_name: str,
        run_at,
        duration_s: float,
        alerts_sent: int = 0,
        locations_checked: int = 0,
        errors: int = 0,
        extra_data: Optional[dict] = None,
    ) -> None:
        """บันทึก metrics ของ cron routine run หนึ่งครั้ง"""
        pass

    @abstractmethod
    async def get_cron_metrics(
        self,
        days: int = 7,
        routine_name: Optional[str] = None,
    ) -> list[dict]:
        """ดึงรายการ cron run logs ย้อนหลัง N วัน คืนค่าเป็น list of dict"""
        pass

    @abstractmethod
    async def save_admin_bypass(self, chat_id: Union[str, int], expires_in_minutes: int = 60) -> None:
        """บันทึก session ของ Admin Bypass"""
        pass

    @abstractmethod
    async def delete_admin_bypass(self, chat_id: Union[str, int]) -> None:
        """ลบ session ของ Admin Bypass"""
        pass

    @abstractmethod
    async def has_active_admin_bypass(self, chat_id: Union[str, int]) -> bool:
        """ตรวจสอบว่า user นี้มี Admin Bypass ที่ยังไม่หมดอายุหรือไม่"""
        pass

    @abstractmethod
    async def update_tracking_mode(
        self,
        chat_id: Union[str, int],
        tracking_mode: str,
        locked_target_id: Optional[str] = None,
        locked_target_cx: Optional[int] = None,
        locked_target_cy: Optional[int] = None,
        name: str = "default"
    ) -> None:
        """อัปเดตโหมดการติดตามเป้าก้อนเมฆ (auto หรือ manual) และข้อมูล target ที่ล็อคไว้"""
        pass

    @abstractmethod
    async def get_radar_timestamp_cache(self, frame_hash: str) -> Optional[int]:
        pass

    @abstractmethod
    async def set_radar_timestamp_cache(self, frame_hash: str, timestamp: int) -> None:
        pass

    @abstractmethod
    async def check_and_increment_vision_quota(self, limit: int = 1000) -> bool:
        pass

    @abstractmethod
    async def persist_health_record(
        self,
        station_code: str,
        polled_at: datetime,
        latency_minutes: Optional[int],
        status: str
    ) -> None:
        """บันทึกข้อมูลผลการตรวจสุขภาพสถานีเรดาร์ (online, delayed, offline)"""
        pass

    @abstractmethod
    async def get_health_timeline(
        self,
        station_code: Optional[str] = None,
        hours: int = 24
    ) -> List[dict]:
        """ดึงข้อมูลประวัติสุขภาพสถานีเรดาร์ย้อนหลัง N ชั่วโมง"""
        pass

