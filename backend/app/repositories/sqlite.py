from typing import Optional, List, Union
from datetime import datetime, timedelta, timezone
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.future import select

from app.models import UserLocation
from app.repositories.base import LocationRepository

class SQLiteLocationRepository(LocationRepository):
    def __init__(self, session: AsyncSession):
        self.session = session

    async def get_location(self, chat_id: Union[str, int], name: str = "default") -> Optional[UserLocation]:
        from sqlalchemy import or_, func
        chat_id_str = str(chat_id)
        name_lower = (name or "default").lower()
        conditions = [UserLocation.chat_id == chat_id_str]
        if name_lower == "default":
            conditions.append(or_(func.lower(UserLocation.name) == "default", UserLocation.name.is_(None)))
        else:
            conditions.append(func.lower(UserLocation.name) == name_lower)
            
        result = await self.session.execute(
            select(UserLocation).where(*conditions)
        )
        return result.scalars().first()

    async def get_user_locations(self, chat_id: Union[str, int]) -> List[UserLocation]:
        chat_id_str = str(chat_id)
        result = await self.session.execute(
            select(UserLocation).where(UserLocation.chat_id == chat_id_str)
        )
        return list(result.scalars().all())

    async def save_location(
        self,
        chat_id: Union[str, int],
        lat: float,
        lng: float,
        retention_type: str,
        name: str = "default",
        platform: str = "telegram"
    ) -> UserLocation:
        chat_id_str = str(chat_id)
        loc = await self.get_location(chat_id_str, name)
        
        expires_at = None
        if retention_type == "TWO_MONTHS":
            expires_at = datetime.now(timezone.utc).replace(tzinfo=None) + timedelta(days=60)
            
        if loc:
            loc.latitude = lat
            loc.longitude = lng
            loc.retention_type = retention_type
            loc.expires_at = expires_at
            loc.platform = platform
        else:
            loc = UserLocation(
                chat_id=chat_id_str,
                name=name,
                latitude=lat,
                longitude=lng,
                retention_type=retention_type,
                expires_at=expires_at,
                platform=platform
            )
            self.session.add(loc)
            
        await self.session.commit()
        await self.session.refresh(loc)
        return loc

    async def get_active_locations(self) -> List[UserLocation]:
        now = datetime.now(timezone.utc).replace(tzinfo=None)
        result = await self.session.execute(
            select(UserLocation).where(
                ((UserLocation.expires_at == None) | (UserLocation.expires_at > now)),
                ((UserLocation.is_snoozed == False) | (UserLocation.is_snoozed.is_(None)) | ((UserLocation.snooze_until != None) & (UserLocation.snooze_until <= now)))
            )
        )
        return list(result.scalars().all())


    async def update_last_alerted(
        self,
        location: UserLocation,
        alerted_time: Optional[datetime],
        max_rain: Optional[float] = None,
    ) -> UserLocation:
        location.last_alerted_at = alerted_time.replace(tzinfo=None) if alerted_time else None
        if max_rain is not None:
            location.last_alert_max_rain = max_rain
        await self.session.commit()
        return location

    async def delete_location(self, chat_id: Union[str, int], name: str = "default") -> bool:
        chat_id_str = str(chat_id)
        loc = await self.get_location(chat_id_str, name)
        if loc:
            await self.session.delete(loc)
            await self.session.commit()
            return True
        return False

    async def rename_location(self, chat_id: Union[str, int], old_name: str, new_name: str) -> bool:
        chat_id_str = str(chat_id)
        loc = await self.get_location(chat_id_str, old_name)
        if not loc:
            return False
        # Check if target name already exists
        existing_target = await self.get_location(chat_id_str, new_name)
        if existing_target and existing_target.id != loc.id:
            return False
        loc.name = new_name
        await self.session.commit()
        return True

    async def snooze_location(self, chat_id: Union[str, int], name: str, hours: float = 4.0) -> Optional[UserLocation]:
        chat_id_str = str(chat_id)
        loc = await self.get_location(chat_id_str, name)
        if not loc:
            return None
        now = datetime.now(timezone.utc).replace(tzinfo=None)
        loc.is_snoozed = True
        loc.snooze_until = now + timedelta(hours=hours)
        await self.session.commit()
        await self.session.refresh(loc)
        return loc

    async def unsnooze_location(self, chat_id: Union[str, int], name: str) -> Optional[UserLocation]:
        chat_id_str = str(chat_id)
        loc = await self.get_location(chat_id_str, name)
        if not loc:
            return None
        loc.is_snoozed = False
        loc.snooze_until = None
        await self.session.commit()
        await self.session.refresh(loc)
        return loc

    async def get_presence_answer(self, chat_id: Union[str, int], location_name: str) -> Optional[str]:
        from app.models import PresenceAnswerCache
        from sqlalchemy import func
        chat_id_str = str(chat_id)
        name_lower = location_name.lower()
        now = datetime.now(timezone.utc).replace(tzinfo=None)

        result = await self.session.execute(
            select(PresenceAnswerCache).where(
                PresenceAnswerCache.chat_id == chat_id_str,
                func.lower(PresenceAnswerCache.location_name) == name_lower,
                PresenceAnswerCache.expires_at > now
            ).order_by(PresenceAnswerCache.id.desc())
        )
        record = result.scalars().first()
        return record.answer if record else None

    async def set_presence_answer(self, chat_id: Union[str, int], location_name: str, answer: str, ttl_minutes: int = 120):
        from app.models import PresenceAnswerCache
        chat_id_str = str(chat_id)
        now = datetime.now(timezone.utc).replace(tzinfo=None)
        expires_at = now + timedelta(minutes=ttl_minutes)

        cache_entry = PresenceAnswerCache(
            chat_id=chat_id_str,
            location_name=location_name,
            answer=answer,
            expires_at=expires_at,
            created_at=now
        )
        self.session.add(cache_entry)
        await self.session.commit()
        await self.session.refresh(cache_entry)
        return cache_entry

    async def clear_expired_presence_cache(self) -> int:
        from app.models import PresenceAnswerCache
        from sqlalchemy import delete
        now = datetime.now(timezone.utc).replace(tzinfo=None)
        result = await self.session.execute(
            delete(PresenceAnswerCache).where(PresenceAnswerCache.expires_at <= now)
        )
        await self.session.commit()
        return result.rowcount

    async def reset_presence_cache(self, chat_id: Union[str, int], location_name: str) -> bool:
        from app.models import PresenceAnswerCache
        from sqlalchemy import delete, func
        chat_id_str = str(chat_id)
        name_lower = location_name.lower()
        result = await self.session.execute(
            delete(PresenceAnswerCache).where(
                PresenceAnswerCache.chat_id == chat_id_str,
                func.lower(PresenceAnswerCache.location_name) == name_lower
            )
        )
        await self.session.commit()
        return (result.rowcount or 0) > 0


    async def get_mock_state(self, chat_id: Union[str, int]) -> Optional[str]:
        from app.models import DeveloperMock
        chat_id_str = str(chat_id)
        result = await self.session.execute(
            select(DeveloperMock).where(DeveloperMock.chat_id == chat_id_str)
        )
        mock = result.scalars().first()
        return mock.state if mock else None

    async def set_mock_state(self, chat_id: Union[str, int], state: Optional[str]) -> None:
        from app.models import DeveloperMock
        chat_id_str = str(chat_id)
        result = await self.session.execute(
            select(DeveloperMock).where(DeveloperMock.chat_id == chat_id_str)
        )
        mock = result.scalars().first()
        
        if state is None:
            if mock:
                await self.session.delete(mock)
        else:
            if mock:
                mock.state = state
            else:
                mock = DeveloperMock(chat_id=chat_id_str, state=state)
                self.session.add(mock)
                
        await self.session.commit()

    async def get_global_dev_config(self) -> Optional[dict]:
        import json
        from app.models import SystemConfig
        result = await self.session.execute(
            select(SystemConfig).where(SystemConfig.key == "dev_config")
        )
        config_record = result.scalars().first()
        if config_record:
            try:
                return json.loads(config_record.value_json)
            except:
                pass
        return None

    async def set_global_dev_config(self, config: dict) -> None:
        import json
        from app.models import SystemConfig
        result = await self.session.execute(
            select(SystemConfig).where(SystemConfig.key == "dev_config")
        )
        config_record = result.scalars().first()
        value = json.dumps(config)
        if config_record:
            config_record.value_json = value
        else:
            config_record = SystemConfig(key="dev_config", value_json=value)
            self.session.add(config_record)
        await self.session.commit()

    async def save_feedback(
        self,
        chat_id: Union[str, int],
        lat: float,
        lng: float,
        feedback_type: str,
        prediction_context: Optional[str] = None
    ):
        from app.models import UserFeedback, ApiReliability
        chat_id_str = str(chat_id)
        feedback = UserFeedback(
            chat_id=chat_id_str,
            latitude=lat,
            longitude=lng,
            timestamp=datetime.now(timezone.utc).replace(tzinfo=None),
            feedback_type=feedback_type,
            prediction_context=prediction_context
        )
        self.session.add(feedback)
        
        if feedback_type == "false_alarm" and prediction_context:
            endpoint = None
            if "Source: Tomorrow.io" in prediction_context: endpoint = "tomorrow"
            elif "Source: Rainbow Local" in prediction_context: endpoint = "rainbow-local"
            elif "Source: Rainbow Global" in prediction_context: endpoint = "rainbow-global"
            elif "Source: Xweather" in prediction_context: endpoint = "xweather"
            elif "Source: Open-Meteo" in prediction_context: endpoint = "open-meteo"
            
            if endpoint:
                result = await self.session.execute(select(ApiReliability).where(ApiReliability.endpoint == endpoint))
                rel = result.scalars().first()
                if not rel:
                    defaults = {"tmd-radar": 1.1, "xweather": 1.0, "tomorrow": 0.95, "rainbow-local": 0.9, "rainbow-global": 0.85, "open-meteo": 0.8}
                    rel = ApiReliability(
                        endpoint=endpoint, 
                        total_queries=0, 
                        false_alarms=0, 
                        accuracy_score=defaults.get(endpoint, 1.0)
                    )
                    self.session.add(rel)
                    
                rel.false_alarms += 1
                if rel.total_queries > 0:
                    rel.accuracy_score = 1.0 - (rel.false_alarms / rel.total_queries)
                    if rel.accuracy_score < 0:
                        rel.accuracy_score = 0.0

        await self.session.commit()
        await self.session.refresh(feedback)
        return feedback

    async def has_disaster_alert_been_sent(self, chat_id: Union[str, int], event_id: str) -> bool:
        from app.models import DisasterAlertHistory
        chat_id_str = str(chat_id)
        result = await self.session.execute(
            select(DisasterAlertHistory).where(
                (DisasterAlertHistory.chat_id == chat_id_str) & 
                (DisasterAlertHistory.event_id == event_id)
            )
        )
        return result.scalars().first() is not None

    async def mark_disaster_alert_sent(self, chat_id: Union[str, int], event_id: str, event_type: str) -> None:
        from app.models import DisasterAlertHistory
        chat_id_str = str(chat_id)
        history = DisasterAlertHistory(
            chat_id=chat_id_str,
            event_id=event_id,
            event_type=event_type,
            alerted_at=datetime.now(timezone.utc).replace(tzinfo=None)
        )
        self.session.add(history)
        await self.session.commit()

    async def get_all_api_reliability(self) -> dict[str, float]:
        from app.models import ApiReliability
        result = await self.session.execute(select(ApiReliability))
        reliabilities = result.scalars().all()
        
        scores = {}
        for r in reliabilities:
            scores[r.endpoint] = r.accuracy_score
            
        defaults = {
            "tmd-radar": 1.1,
            "xweather": 1.0,
            "tomorrow": 0.95,
            "rainbow-local": 0.9,
            "rainbow-global": 0.85,
            "open-meteo": 0.8
        }
        for ep, default_score in defaults.items():
            if ep not in scores:
                scores[ep] = default_score
                
        return scores

    async def record_api_query_success(self, endpoint: str) -> None:
        from app.models import ApiReliability
        result = await self.session.execute(select(ApiReliability).where(ApiReliability.endpoint == endpoint))
        rel = result.scalars().first()
        
        if not rel:
            defaults = {"tmd-radar": 1.1, "xweather": 1.0, "tomorrow": 0.95, "rainbow-local": 0.9, "rainbow-global": 0.85, "open-meteo": 0.8}
            rel = ApiReliability(
                endpoint=endpoint, 
                total_queries=0, 
                false_alarms=0, 
                accuracy_score=defaults.get(endpoint, 1.0)
            )
            self.session.add(rel)
            
        rel.total_queries += 1
        if rel.total_queries > 0:
            rel.accuracy_score = 1.0 - (rel.false_alarms / rel.total_queries)
            if rel.accuracy_score < 0:
                rel.accuracy_score = 0.0
                
        await self.session.commit()

    async def get_latest_radar_cache(self, station_code: str) -> Optional[dict]:
        from app.models import RadarLatestCache
        result = await self.session.execute(select(RadarLatestCache).where(RadarLatestCache.station_code == station_code))
        cache = result.scalars().first()
        if cache:
            import json
            return {
                "station_code": cache.station_code,
                "frames": json.loads(cache.frames_json) if cache.frames_json else [],
                "created_at": cache.created_at,
                "last_gif_fallback_time": cache.last_gif_fallback_time
            }
        return None

    async def set_latest_radar_cache(self, station_code: str, frames: list, last_gif_fallback_time: float = 0.0) -> None:
        from app.models import RadarLatestCache
        import json
        result = await self.session.execute(select(RadarLatestCache).where(RadarLatestCache.station_code == station_code))
        cache = result.scalars().first()
        
        now = datetime.now(timezone.utc).replace(tzinfo=None)
        
        if cache:
            cache.frames_json = json.dumps(frames)
            cache.created_at = now
            cache.last_gif_fallback_time = last_gif_fallback_time
        else:
            new_cache = RadarLatestCache(
                station_code=station_code,
                frames_json=json.dumps(frames),
                created_at=now,
                last_gif_fallback_time=last_gif_fallback_time
            )
            self.session.add(new_cache)
            
        await self.session.commit()

    async def get_radar_frames(self, station_code: str) -> List[dict]:
        from app.models import RadarFrame
        from sqlalchemy.future import select
        
        result = await self.session.execute(
            select(RadarFrame)
            .where(RadarFrame.station_code == station_code)
            .order_by(RadarFrame.frame_idx.asc())
        )
        db_frames = result.scalars().all()
        if db_frames:
            return [
                {
                    "index": f.frame_idx,
                    "url": f.url,
                    "timestamp_utc": f.ocr_timestamp_utc.isoformat() + "Z" if f.ocr_timestamp_utc else None,
                    "epoch_millis": f.epoch_millis,
                    "is_verified": bool(f.is_verified)
                }
                for f in db_frames
            ]
        # Fallback to radar_latest_cache if radar_frames table has not been populated yet
        cache = await self.get_latest_radar_cache(station_code)
        if cache and cache.get("frames"):
            res = []
            for idx, f in enumerate(cache["frames"]):
                f_idx = f.get("index", idx)
                f_url = f.get("url", "")
                ts = f.get("timestamp")
                ts_utc = f.get("timestamp_utc")
                if not ts_utc and ts:
                    dt = datetime.fromtimestamp(float(ts), tz=timezone.utc)
                    ts_utc = dt.isoformat()
                epoch_ms = f.get("epoch_millis")
                if epoch_ms is None and ts:
                    epoch_ms = int(float(ts) * 1000)
                is_v = f.get("is_verified", True if ts else False)
                res.append({
                    "index": f_idx,
                    "url": f_url,
                    "timestamp_utc": ts_utc,
                    "epoch_millis": epoch_ms,
                    "is_verified": is_v
                })
            return res
        return []

    async def persist_radar_frames(self, station_code: str, frames: list) -> None:
        from app.models import RadarFrame
        from sqlalchemy import delete
        
        await self.session.execute(
            delete(RadarFrame).where(RadarFrame.station_code == station_code)
        )
        
        now = datetime.now(timezone.utc).replace(tzinfo=None)
        
        for idx, f in enumerate(frames):
            f_idx = f.get("index", idx)
            f_url = f.get("url", "")
            ts = f.get("timestamp")
            epoch_ms = f.get("epoch_millis")
            if epoch_ms is None and ts:
                epoch_ms = int(float(ts) * 1000)
                
            ts_utc = None
            if f.get("timestamp_utc"):
                try:
                    ts_utc = datetime.fromisoformat(f["timestamp_utc"].replace("Z", "+00:00")).replace(tzinfo=None)
                except Exception:
                    pass
            elif ts:
                ts_utc = datetime.fromtimestamp(float(ts), tz=timezone.utc).replace(tzinfo=None)
                
            is_v = f.get("is_verified", True if ts else False)
            
            frame_obj = RadarFrame(
                station_code=station_code,
                frame_idx=f_idx,
                url=f_url,
                ocr_timestamp_utc=ts_utc,
                epoch_millis=epoch_ms,
                is_verified=is_v,
                created_at=now
            )
            self.session.add(frame_obj)
            
        await self.session.commit()

    _global_mock_settings = {"enable_gif_fallback": True}

    async def get_system_settings(self) -> dict:
        # SQLite implementation for local dev can just return defaults
        return SQLiteLocationRepository._global_mock_settings

    async def set_system_settings(self, settings: dict):
        SQLiteLocationRepository._global_mock_settings = settings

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
        import json
        from app.models import CronRunLog
        
        log_entry = CronRunLog(
            routine_name=routine_name,
            run_at=run_at.replace(tzinfo=None) if run_at else datetime.now(timezone.utc).replace(tzinfo=None),
            duration_s=duration_s,
            alerts_sent=alerts_sent,
            locations_checked=locations_checked,
            errors=errors,
            extra_data=json.dumps(extra_data) if extra_data else None
        )
        self.session.add(log_entry)
        await self.session.commit()

    async def get_cron_metrics(
        self,
        days: int = 7,
        routine_name: Optional[str] = None,
    ) -> list[dict]:
        from app.models import CronRunLog
        import json
        
        cutoff_date = datetime.now(timezone.utc).replace(tzinfo=None) - timedelta(days=days)
        
        conditions = [CronRunLog.run_at >= cutoff_date]
        if routine_name:
            conditions.append(CronRunLog.routine_name == routine_name)
            
        result = await self.session.execute(
            select(CronRunLog).where(*conditions).order_by(CronRunLog.run_at.desc())
        )
        logs = result.scalars().all()
        
        metrics = []
        for log in logs:
            extra = None
            if log.extra_data:
                try:
                    extra = json.loads(log.extra_data)
                except Exception:
                    pass
                    
            metrics.append({
                "routine_name": log.routine_name,
                "run_at": log.run_at.replace(tzinfo=timezone.utc),
                "duration_s": log.duration_s,
                "alerts_sent": log.alerts_sent,
                "locations_checked": log.locations_checked,
                "errors": log.errors,
                "extra_data": extra
            })
            
        return metrics

    async def save_admin_bypass(self, chat_id: Union[str, int], expires_in_minutes: int = 60) -> None:
        from app.models import AdminBypass
        chat_id_str = str(chat_id)
        expires_at = datetime.now(timezone.utc).replace(tzinfo=None) + timedelta(minutes=expires_in_minutes)
        result = await self.session.execute(
            select(AdminBypass).where(AdminBypass.chat_id == chat_id_str)
        )
        record = result.scalars().first()
        if record:
            record.expires_at = expires_at
        else:
            record = AdminBypass(chat_id=chat_id_str, expires_at=expires_at)
            self.session.add(record)
        await self.session.commit()

    async def delete_admin_bypass(self, chat_id: Union[str, int]) -> None:
        from app.models import AdminBypass
        chat_id_str = str(chat_id)
        result = await self.session.execute(
            select(AdminBypass).where(AdminBypass.chat_id == chat_id_str)
        )
        record = result.scalars().first()
        if record:
            await self.session.delete(record)
            await self.session.commit()

    async def has_active_admin_bypass(self, chat_id: Union[str, int]) -> bool:
        from app.models import AdminBypass
        chat_id_str = str(chat_id)
        result = await self.session.execute(
            select(AdminBypass).where(AdminBypass.chat_id == chat_id_str)
        )
        record = result.scalars().first()
        if not record:
            return False
        
        now = datetime.now(timezone.utc).replace(tzinfo=None)
        if record.expires_at > now:
            return True
        return False

    async def update_tracking_mode(
        self,
        chat_id: Union[str, int],
        tracking_mode: str,
        locked_target_id: Optional[str] = None,
        locked_target_cx: Optional[int] = None,
        locked_target_cy: Optional[int] = None,
        name: str = "default"
    ) -> None:
        chat_id_str = str(chat_id)
        loc = await self.get_location(chat_id_str, name)
        if not loc and name != "default":
            loc = await self.get_location(chat_id_str, "default")
        if loc:
            loc.tracking_mode = tracking_mode
            loc.locked_target_id = locked_target_id
            loc.locked_target_cx = locked_target_cx
            loc.locked_target_cy = locked_target_cy
            await self.session.commit()

    async def get_radar_timestamp_cache(self, frame_hash: str) -> Optional[int]:
        from app.models import RadarFrameCache
        result = await self.session.execute(select(RadarFrameCache).where(RadarFrameCache.frame_hash == frame_hash))
        cache = result.scalars().first()
        return cache.timestamp if cache else None

    async def set_radar_timestamp_cache(self, frame_hash: str, timestamp: int) -> None:
        from app.models import RadarFrameCache
        result = await self.session.execute(select(RadarFrameCache).where(RadarFrameCache.frame_hash == frame_hash))
        cache = result.scalars().first()
        if not cache:
            cache = RadarFrameCache(
                frame_hash=frame_hash,
                timestamp=timestamp,
                created_at=datetime.now(timezone.utc).replace(tzinfo=None)
            )
            self.session.add(cache)
        else:
            cache.timestamp = timestamp
        await self.session.commit()

    async def check_and_increment_vision_quota(self, limit: int = 1000) -> bool:
        from app.models import ApiQuota
        from zoneinfo import ZoneInfo
        month_key = f"vision_{datetime.now(ZoneInfo('America/Los_Angeles')).strftime('%Y-%m')}"
        result = await self.session.execute(select(ApiQuota).where(ApiQuota.quota_key == month_key))
        quota = result.scalars().first()
        if not quota:
            quota = ApiQuota(quota_key=month_key, count=1)
            self.session.add(quota)
            await self.session.commit()
            return True
        if quota.count >= limit:
            return False
        quota.count += 1
        await self.session.commit()
        return True

    async def persist_health_record(
        self,
        station_code: str,
        polled_at: datetime,
        latency_minutes: Optional[int],
        status: str
    ) -> None:
        from app.models import RadarStationHealth
        record = RadarStationHealth(
            station_code=station_code,
            polled_at=polled_at.replace(tzinfo=None) if polled_at else datetime.now(timezone.utc).replace(tzinfo=None),
            latency_minutes=latency_minutes,
            status=status
        )
        self.session.add(record)
        await self.session.commit()

    async def get_health_timeline(
        self,
        station_code: Optional[str] = None,
        hours: int = 24
    ) -> List[dict]:
        from app.models import RadarStationHealth
        cutoff = datetime.now(timezone.utc).replace(tzinfo=None) - timedelta(hours=hours)
        query = select(RadarStationHealth).where(RadarStationHealth.polled_at >= cutoff)
        if station_code:
            query = query.where(RadarStationHealth.station_code == station_code)
        query = query.order_by(RadarStationHealth.polled_at.asc())
        result = await self.session.execute(query)
        rows = result.scalars().all()
        return [
            {
                "id": r.id,
                "station_code": r.station_code,
                "polled_at": r.polled_at.replace(tzinfo=timezone.utc).isoformat() if r.polled_at else None,
                "latency_minutes": r.latency_minutes,
                "status": r.status,
            }
            for r in rows
        ]

