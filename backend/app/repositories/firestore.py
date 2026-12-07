from typing import Optional, List, Union
from datetime import datetime, timezone
import firebase_admin
from firebase_admin import credentials, firestore_async

from app.models import UserLocation
from app.repositories.base import LocationRepository

class FirestoreLocationRepository(LocationRepository):
    def __init__(self):
        if not firebase_admin._apps:
            # Requires GOOGLE_APPLICATION_CREDENTIALS in ENV or running on GCP
            cred = credentials.ApplicationDefault()
            firebase_admin.initialize_app(cred)
        self.db = firestore_async.client()
        self.collection = self.db.collection('user_locations')

    async def get_location(self, chat_id: Union[str, int], name: str = "default") -> Optional[UserLocation]:
        chat_id_str = str(chat_id)
        name_lower = (name or "default").lower()
        
        doc_ref = self.collection.document(f"{chat_id_str}_{name}")
        doc = await doc_ref.get()
        if not doc.exists and name != name_lower:
            doc_ref = self.collection.document(f"{chat_id_str}_{name_lower}")
            doc = await doc_ref.get()
            
        if not doc.exists:
            locs = await self.get_user_locations(chat_id)
            for l in locs:
                if (l.name or "").lower() == name_lower:
                    return l
                if name_lower == "default" and (not l.name or l.name.lower() == "default"):
                    return l
            return None
            
        if doc.exists:
            data = doc.to_dict()
            return self._dict_to_model(data)
        return None

    async def get_user_locations(self, chat_id: Union[str, int]) -> List[UserLocation]:
        from google.cloud.firestore_v1.base_query import FieldFilter
        chat_id_str = str(chat_id)
        locations = []
        async for doc in self.collection.where(filter=FieldFilter("chat_id", "==", chat_id_str)).stream():
            data = doc.to_dict()
            locations.append(self._dict_to_model(data))
            
        if not locations:
            try:
                chat_id_int = int(chat_id)
                async for doc in self.collection.where(filter=FieldFilter("chat_id", "==", chat_id_int)).stream():
                    data = doc.to_dict()
                    locations.append(self._dict_to_model(data))
            except ValueError:
                pass
                
        return locations

    async def save_location(
        self,
        chat_id: Union[str, int],
        lat: float,
        lng: float,
        retention_type: str,
        name: str = "default",
        platform: str = "telegram"
    ) -> UserLocation:
        expires_at = None
        if retention_type == "TWO_MONTHS":
            # Just keep it as UTC timestamp or python datetime
            # We'll calculate it from current time + 60 days
            from datetime import timedelta
            expires_at = datetime.now(timezone.utc) + timedelta(days=60)
            
        chat_id_str = str(chat_id)
        
        # Get existing location to preserve tracking status if updating
        existing = await self.get_location(chat_id_str, name)
        t_mode = existing.tracking_mode if existing else "auto"
        t_id = existing.locked_target_id if existing else None
        t_cx = existing.locked_target_cx if existing else None
        t_cy = existing.locked_target_cy if existing else None

        data = {
            "chat_id": chat_id_str,
            "name": name,
            "latitude": lat,
            "longitude": lng,
            "retention_type": retention_type,
            "expires_at": expires_at,
            "platform": platform,
            "tracking_mode": t_mode,
            "locked_target_id": t_id,
            "locked_target_cx": t_cx,
            "locked_target_cy": t_cy,
        }
        
        doc_ref = self.collection.document(f"{chat_id_str}_{name}")
        await doc_ref.set(data)
        
        return self._dict_to_model(data)

    async def get_active_locations(self) -> List[UserLocation]:
        # Firestore cannot do an OR query efficiently for "expires_at == null OR expires_at > now".
        # We can fetch all and filter in python, or use a complex index.
        # Since the bot might not have millions of locations, fetching all and filtering in-memory is acceptable.
        locations = []
        now = datetime.now(timezone.utc).replace(tzinfo=None)
        
        async for doc in self.collection.stream():
            data = doc.to_dict()
            loc = self._dict_to_model(data)
            is_expired = loc.expires_at is not None and loc.expires_at <= now
            is_snoozed_active = loc.is_snoozed and (loc.snooze_until is None or loc.snooze_until > now)
            if not is_expired and not is_snoozed_active:
                locations.append(loc)
                
        return locations

    async def update_last_alerted(
        self,
        location: UserLocation,
        alerted_time: Optional[datetime],
        max_rain: Optional[float] = None,
    ) -> UserLocation:
        alerted_time_native = alerted_time.replace(tzinfo=None) if alerted_time else None
        update_data: dict = {"last_alerted_at": alerted_time_native}
        if max_rain is not None:
            update_data["last_alert_max_rain"] = max_rain
        doc_ref = self.collection.document(f"{location.chat_id}_{location.name}")
        await doc_ref.update(update_data)
        location.last_alerted_at = alerted_time_native
        if max_rain is not None:
            location.last_alert_max_rain = max_rain
        return location

    async def delete_location(self, chat_id: Union[str, int], name: str = "default") -> bool:
        chat_id_str = str(chat_id)
        doc_ref = self.collection.document(f"{chat_id_str}_{name}")
        doc = await doc_ref.get()
        if not doc.exists and name == "default":
            # Check legacy document ID format
            doc_ref = self.collection.document(chat_id_str)
            
        await doc_ref.delete()
        return True

    async def rename_location(self, chat_id: Union[str, int], old_name: str, new_name: str) -> bool:
        chat_id_str = str(chat_id)
        old_doc_ref = self.collection.document(f"{chat_id_str}_{old_name}")
        doc = await old_doc_ref.get()
        if not doc.exists and old_name == "default":
            old_doc_ref = self.collection.document(chat_id_str)
            doc = await old_doc_ref.get()
        if not doc.exists:
            return False

        # Target doc check
        new_doc_ref = self.collection.document(f"{chat_id_str}_{new_name}")
        new_doc = await new_doc_ref.get()
        if new_doc.exists:
            return False

        data = doc.to_dict()
        data["name"] = new_name
        await new_doc_ref.set(data)
        await old_doc_ref.delete()
        return True

    async def snooze_location(self, chat_id: Union[str, int], name: str, hours: float = 4.0) -> Optional[UserLocation]:
        chat_id_str = str(chat_id)
        loc = await self.get_location(chat_id_str, name)
        if not loc:
            return None
        from datetime import timedelta
        snooze_until = datetime.now(timezone.utc) + timedelta(hours=hours)
        doc_ref = self.collection.document(f"{chat_id_str}_{name}")
        await doc_ref.update({
            "is_snoozed": 1,
            "snooze_until": snooze_until
        })
        loc.is_snoozed = 1
        loc.snooze_until = snooze_until.replace(tzinfo=None)
        return loc

    async def unsnooze_location(self, chat_id: Union[str, int], name: str) -> Optional[UserLocation]:
        chat_id_str = str(chat_id)
        loc = await self.get_location(chat_id_str, name)
        if not loc:
            return None
        doc_ref = self.collection.document(f"{chat_id_str}_{name}")
        await doc_ref.update({
            "is_snoozed": 0,
            "snooze_until": None
        })
        loc.is_snoozed = 0
        loc.snooze_until = None
        return loc

    async def get_presence_answer(self, chat_id: Union[str, int], location_name: str) -> Optional[str]:
        chat_id_str = str(chat_id)
        name_lower = location_name.lower()
        now = datetime.now(timezone.utc).replace(tzinfo=None)

        doc_ref = self.db.collection("presence_cache").document(f"{chat_id_str}_{name_lower}")
        doc = await doc_ref.get()
        if doc.exists:
            data = doc.to_dict()
            exp = data.get("expires_at")
            if exp and getattr(exp, "tzinfo", None):
                exp = exp.astimezone(timezone.utc).replace(tzinfo=None)
            if exp and exp > now:
                return data.get("answer")
        return None

    async def set_presence_answer(self, chat_id: Union[str, int], location_name: str, answer: str, ttl_minutes: int = 120):
        from app.models import PresenceAnswerCache
        chat_id_str = str(chat_id)
        name_lower = location_name.lower()
        now = datetime.now(timezone.utc)
        from datetime import timedelta
        expires_at = now + timedelta(minutes=ttl_minutes)

        data = {
            "chat_id": chat_id_str,
            "location_name": location_name,
            "answer": answer,
            "expires_at": expires_at,
            "created_at": now
        }
        doc_ref = self.db.collection("presence_cache").document(f"{chat_id_str}_{name_lower}")
        await doc_ref.set(data)
        
        return PresenceAnswerCache(
            chat_id=chat_id_str,
            location_name=location_name,
            answer=answer,
            expires_at=expires_at.replace(tzinfo=None),
            created_at=now.replace(tzinfo=None)
        )

    async def clear_expired_presence_cache(self) -> int:
        now = datetime.now(timezone.utc).replace(tzinfo=None)
        count = 0
        async for doc in self.db.collection("presence_cache").stream():
            data = doc.to_dict()
            exp = data.get("expires_at")
            if exp and getattr(exp, "tzinfo", None):
                exp = exp.astimezone(timezone.utc).replace(tzinfo=None)
            if exp and exp <= now:
                await doc.reference.delete()
                count += 1
        return count

    async def reset_presence_cache(self, chat_id: Union[str, int], location_name: str) -> bool:
        chat_id_str = str(chat_id)
        name_lower = location_name.lower()
        doc_ref = self.db.collection("presence_cache").document(f"{chat_id_str}_{name_lower}")
        doc = await doc_ref.get()
        if doc.exists:
            await doc_ref.delete()
            return True
        return False


    def _dict_to_model(self, data: dict) -> UserLocation:
        from datetime import timezone
        for field in ["expires_at", "last_alerted_at", "snooze_until"]:
            val = data.get(field)
            if val and getattr(val, "tzinfo", None):
                data[field] = val.astimezone(timezone.utc).replace(tzinfo=None)
        if "tracking_mode" not in data:
            data["tracking_mode"] = "auto"
        if "is_snoozed" not in data:
            data["is_snoozed"] = 0
        return UserLocation(**data)

    async def get_mock_state(self, chat_id: Union[str, int]) -> Optional[str]:
        chat_id_str = str(chat_id)
        doc_ref = self.db.collection('dev_mocks').document(chat_id_str)
        doc = await doc_ref.get()
        if doc.exists:
            data = doc.to_dict()
            return data.get("state")
        return None

    async def set_mock_state(self, chat_id: Union[str, int], state: Optional[str]) -> None:
        chat_id_str = str(chat_id)
        doc_ref = self.db.collection('dev_mocks').document(chat_id_str)
        if state is None:
            await doc_ref.delete()
        else:
            await doc_ref.set({"state": state})

    async def get_global_dev_config(self) -> Optional[dict]:
        doc_ref = self.db.collection('system_config').document('dev_config')
        doc = await doc_ref.get()
        if doc.exists:
            return doc.to_dict()
        return None

    async def set_global_dev_config(self, config: dict) -> None:
        doc_ref = self.db.collection('system_config').document('dev_config')
        await doc_ref.set(config)

    async def save_feedback(
        self,
        chat_id: Union[str, int],
        lat: float,
        lng: float,
        feedback_type: str,
        prediction_context: Optional[str] = None
    ):
        timestamp = datetime.now(timezone.utc)
        chat_id_str = str(chat_id)
        
        data = {
            "chat_id": chat_id_str,
            "latitude": lat,
            "longitude": lng,
            "timestamp": timestamp,
            "feedback_type": feedback_type,
            "prediction_context": prediction_context
        }
        
        # In Firestore, it's easier to just use an auto-generated ID for feedback
        doc_ref = self.db.collection('user_feedbacks').document()
        await doc_ref.set(data)
        
        if feedback_type == "false_alarm" and prediction_context:
            endpoint = None
            if "Source: Tomorrow.io" in prediction_context: endpoint = "tomorrow"
            elif "Source: Rainbow Local" in prediction_context: endpoint = "rainbow-local"
            elif "Source: Rainbow Global" in prediction_context: endpoint = "rainbow-global"
            elif "Source: Xweather" in prediction_context: endpoint = "xweather"
            elif "Source: Open-Meteo" in prediction_context: endpoint = "open-meteo"
            
            if endpoint:
                rel_ref = self.db.collection('api_reliability').document(endpoint)
                rel_doc = await rel_ref.get()
                if not rel_doc.exists:
                    defaults = {"tmd-radar": 1.1, "xweather": 1.0, "tomorrow": 0.95, "rainbow-local": 0.9, "rainbow-global": 0.85, "open-meteo": 0.8}
                    rel_data = {
                        "total_queries": 0,
                        "false_alarms": 1,
                        "accuracy_score": 0.0
                    }
                    await rel_ref.set(rel_data)
                else:
                    rel_data = rel_doc.to_dict()
                    total = rel_data.get("total_queries", 0)
                    alarms = rel_data.get("false_alarms", 0) + 1
                    acc = 1.0 - (alarms / total) if total > 0 else 0.0
                    if acc < 0: acc = 0.0
                    await rel_ref.update({
                        "false_alarms": alarms,
                        "accuracy_score": acc
                    })
        
        # Don't construct SQLAlchemy model here, just return dict
        data["id"] = doc_ref.id
        return data

    async def has_disaster_alert_been_sent(self, chat_id: Union[str, int], event_id: str) -> bool:
        chat_id_str = str(chat_id)
        doc_ref = self.db.collection('disaster_alerts_history').document(f"{chat_id_str}_{event_id}")
        doc = await doc_ref.get()
        return doc.exists

    async def mark_disaster_alert_sent(self, chat_id: Union[str, int], event_id: str, event_type: str) -> None:
        chat_id_str = str(chat_id)
        doc_ref = self.db.collection('disaster_alerts_history').document(f"{chat_id_str}_{event_id}")
        await doc_ref.set({
            "chat_id": chat_id_str,
            "event_id": event_id,
            "event_type": event_type,
            "timestamp": datetime.now(timezone.utc)
        })

    async def get_all_api_reliability(self) -> dict[str, float]:
        reliabilities = {}
        async for doc in self.db.collection('api_reliability').stream():
            data = doc.to_dict()
            reliabilities[doc.id] = data.get("accuracy_score", 0.0)
            
        defaults = {
            "tmd-radar": 1.1,
            "xweather": 1.0,
            "tomorrow": 0.95,
            "rainbow-local": 0.9,
            "rainbow-global": 0.85,
            "open-meteo": 0.8
        }
        for ep, default_score in defaults.items():
            if ep not in reliabilities:
                reliabilities[ep] = default_score
                
        return reliabilities

    async def record_api_query_success(self, endpoint: str) -> None:
        doc_ref = self.db.collection('api_reliability').document(endpoint)
        doc = await doc_ref.get()
        
        if not doc.exists:
            defaults = {"tmd-radar": 1.1, "xweather": 1.0, "tomorrow": 0.95, "rainbow-local": 0.9, "rainbow-global": 0.85, "open-meteo": 0.8}
            data = {
                "total_queries": 1,
                "false_alarms": 0,
                "accuracy_score": defaults.get(endpoint, 1.0)
            }
            await doc_ref.set(data)
            return
            
        data = doc.to_dict()
        total = data.get("total_queries", 0) + 1
        alarms = data.get("false_alarms", 0)
        acc = 1.0 - (alarms / total)
        if acc < 0: acc = 0.0
        
        await doc_ref.update({
            "total_queries": total,
            "accuracy_score": acc
        })

    async def get_radar_timestamp_cache(self, frame_hash: str) -> Optional[int]:
        doc_ref = self.db.collection('radar_frame_cache').document(frame_hash)
        doc = await doc_ref.get()
        if doc.exists:
            data = doc.to_dict()
            return data.get("timestamp")
        return None

    async def set_radar_timestamp_cache(self, frame_hash: str, timestamp: int) -> None:
        doc_ref = self.db.collection('radar_frame_cache').document(frame_hash)
        await doc_ref.set({
            "timestamp": timestamp,
            "created_at": datetime.now(timezone.utc)
        })

    async def check_and_increment_vision_quota(self, limit: int = 1000) -> bool:
        """Check if monthly Cloud Vision quota is exceeded. If not, increment and return True."""
        # Get current month in YYYY-MM format using Pacific Time (Google Cloud Billing cycle)
        from zoneinfo import ZoneInfo
        month_key = datetime.now(ZoneInfo("America/Los_Angeles")).strftime("%Y-%m")
        doc_ref = self.db.collection('api_quotas').document(f'vision_{month_key}')
        
        doc = await doc_ref.get()
        if not doc.exists:
            # First request of the month
            await doc_ref.set({'count': 1})
            return True
            
        data = doc.to_dict()
        count = data.get('count', 0)
        
        if count >= limit:
            return False
            
        # Increment quota
        from google.cloud import firestore
        await doc_ref.update({'count': firestore.Increment(1)})
        return True

    async def get_latest_radar_cache(self, station_code: str) -> Optional[dict]:
        doc_ref = self.db.collection('radar_latest_cache').document(station_code)
        doc = await doc_ref.get()
        if doc.exists:
            return doc.to_dict()
        return None

    async def set_latest_radar_cache(self, station_code: str, frames: list, last_gif_fallback_time: float = 0.0) -> None:
        from google.cloud import firestore
        doc_ref = self.db.collection('radar_latest_cache').document(station_code)
        data = {
            "frames": frames,
            "created_at": firestore.SERVER_TIMESTAMP,
            "last_gif_fallback_time": last_gif_fallback_time
        }
        await doc_ref.set(data, merge=True)

    async def get_radar_frames(self, station_code: str) -> List[dict]:
        doc_ref = self.db.collection('radar_latest_cache').document(station_code)
        doc = await doc_ref.get()
        if doc.exists:
            cache = doc.to_dict()
            frames = cache.get("frames", [])
            res = []
            for idx, f in enumerate(frames):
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
        from google.cloud import firestore
        doc_ref = self.db.collection('radar_latest_cache').document(station_code)
        await doc_ref.set({
            "frames": frames,
            "updated_at": firestore.SERVER_TIMESTAMP
        }, merge=True)

    async def get_system_settings(self) -> dict:
        doc_ref = self.db.collection('system_settings').document('tmd_radar')
        doc = await doc_ref.get()
        if doc.exists:
            return doc.to_dict()
        return {}

    async def set_system_settings(self, settings: dict):
        doc_ref = self.db.collection('system_settings').document('tmd_radar')
        await doc_ref.set(settings, merge=True)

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
        doc_ref = self.db.collection('cron_metrics').document()
        await doc_ref.set({
            "routine_name": routine_name,
            "run_at": run_at if run_at else datetime.now(timezone.utc),
            "duration_s": duration_s,
            "alerts_sent": alerts_sent,
            "locations_checked": locations_checked,
            "errors": errors,
            "extra_data": extra_data
        })

    async def get_cron_metrics(
        self,
        days: int = 7,
        routine_name: Optional[str] = None,
    ) -> list[dict]:
        from datetime import timedelta
        cutoff_date = datetime.now(timezone.utc) - timedelta(days=days)
        
        from google.cloud.firestore_v1.base_query import FieldFilter
        query = self.db.collection('cron_metrics').where(filter=FieldFilter("run_at", ">=", cutoff_date))
        if routine_name:
            query = query.where(filter=FieldFilter("routine_name", "==", routine_name))
            
        # Note: Firestore might require an index for order_by with multiple fields/where clauses.
        # To avoid index errors during deployment, we'll sort in python since volume isn't huge.
        docs = []
        async for doc in query.stream():
            docs.append(doc.to_dict())
            
        docs.sort(key=lambda x: x.get("run_at", datetime.min.replace(tzinfo=timezone.utc)), reverse=True)
        
        metrics = []
        for d in docs:
            run_dt = d.get("run_at")
            if run_dt and getattr(run_dt, "tzinfo", None) is None:
                run_dt = run_dt.replace(tzinfo=timezone.utc)
                
            metrics.append({
                "routine_name": d.get("routine_name"),
                "run_at": run_dt,
                "duration_s": d.get("duration_s", 0.0),
                "alerts_sent": d.get("alerts_sent", 0),
                "locations_checked": d.get("locations_checked", 0),
                "errors": d.get("errors", 0),
                "extra_data": d.get("extra_data")
            })
            
        return metrics

    async def save_admin_bypass(self, chat_id: Union[str, int], expires_in_minutes: int = 60) -> None:
        from datetime import timedelta
        chat_id_str = str(chat_id)
        doc_ref = self.db.collection('admin_bypass').document(chat_id_str)
        expires_at = datetime.now(timezone.utc) + timedelta(minutes=expires_in_minutes)
        await doc_ref.set({
            "expires_at": expires_at,
            "created_at": datetime.now(timezone.utc)
        })

    async def delete_admin_bypass(self, chat_id: Union[str, int]) -> None:
        chat_id_str = str(chat_id)
        doc_ref = self.db.collection('admin_bypass').document(chat_id_str)
        await doc_ref.delete()

    async def has_active_admin_bypass(self, chat_id: Union[str, int]) -> bool:
        chat_id_str = str(chat_id)
        doc_ref = self.db.collection('admin_bypass').document(chat_id_str)
        doc = await doc_ref.get()
        if not doc.exists:
            return False
            
        data = doc.to_dict()
        expires_at = data.get("expires_at")
        
        if not expires_at:
            return False
            
        # Handle Firestore DatetimeWithNanoseconds
        if getattr(expires_at, "tzinfo", None) is None:
            expires_at = expires_at.replace(tzinfo=timezone.utc)
            
        return expires_at > datetime.now(timezone.utc)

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
            doc_id = f"{chat_id_str}_{loc.name}"
            doc_ref = self.collection.document(doc_id)
            doc = await doc_ref.get()
            if not doc.exists and loc.name == "default":
                doc_ref = self.collection.document(chat_id_str)
                doc = await doc_ref.get()
                
            if doc.exists:
                update_data = {
                    "tracking_mode": tracking_mode,
                    "locked_target_id": locked_target_id,
                    "locked_target_cx": locked_target_cx,
                    "locked_target_cy": locked_target_cy
                }
                await doc_ref.update(update_data)

    async def persist_health_record(
        self,
        station_code: str,
        polled_at: datetime,
        latency_minutes: Optional[int],
        status: str
    ) -> None:
        doc_ref = self.db.collection('radar_station_health').document()
        await doc_ref.set({
            "station_code": station_code,
            "polled_at": polled_at if polled_at else datetime.now(timezone.utc),
            "latency_minutes": latency_minutes,
            "status": status
        })

    async def get_health_timeline(
        self,
        station_code: Optional[str] = None,
        hours: int = 24
    ) -> List[dict]:
        from datetime import timedelta
        from google.cloud.firestore_v1.base_query import FieldFilter
        cutoff = datetime.now(timezone.utc) - timedelta(hours=hours)
        query = self.db.collection('radar_station_health').where(filter=FieldFilter("polled_at", ">=", cutoff))
        if station_code:
            query = query.where(filter=FieldFilter("station_code", "==", station_code))
        docs = []
        async for doc in query.stream():
            d_dict = doc.to_dict()
            d_dict["_id"] = doc.id
            docs.append(d_dict)
        docs.sort(key=lambda x: x.get("polled_at", datetime.min.replace(tzinfo=timezone.utc)))
        results = []
        for d in docs:
            p_at = d.get("polled_at")
            if hasattr(p_at, "isoformat"):
                p_str = p_at.isoformat()
            else:
                p_str = str(p_at) if p_at else None
            results.append({
                "id": d.get("_id"),
                "station_code": d.get("station_code"),
                "polled_at": p_str,
                "latency_minutes": d.get("latency_minutes"),
                "status": d.get("status")
            })
        return results
