import pytest
from fastapi.testclient import TestClient
from unittest.mock import patch, AsyncMock, MagicMock
from app.main import app

client = TestClient(app)

from contextlib import asynccontextmanager

@pytest.fixture(autouse=True)
def mock_cloud_tasks():
    with patch("app.services.cloud_tasks.CloudTasksService") as mock_cls:
        mock_instance = MagicMock()
        mock_instance.enqueue_task = AsyncMock(return_value=None)
        mock_cls.return_value = mock_instance
        yield mock_instance

@pytest.fixture
def mock_repo_context():
    mock_repo = AsyncMock()
    
    @asynccontextmanager
    async def get_repo():
        yield mock_repo
        
    return get_repo, mock_repo

def test_telegram_webhook_with_location():
    """
    Issue #37: webhook ต้องส่งข้อความ loading กลับทันที แล้วค่อย process ใน background
    Issue #38: webhook ใช้ WeatherManager แล้ว ไม่ใช่ RainbowService โดยตรง
    """
    mock_weather_result = {
        "predictions": [
            {"time": "2026-05-29T10:00:00Z", "rain": 0.0},
            {"time": "2026-05-29T10:20:00Z", "rain": 2.5}
        ],
        "max_rain": 2.5,
        "intensity": "ปานกลาง",
        "duration_minutes": 30,
        "wind_speed_kmh": 15.0,
        "endpoint": "rainbow-global",
    }

    with patch("app.services.weather_manager.WeatherManager") as mock_wm_cls:
        mock_wm_instance = mock_wm_cls.return_value
        mock_wm_instance.predict_rain = AsyncMock(return_value=mock_weather_result)

        with patch("app.services.telegram.send_telegram_message_return_id", new_callable=AsyncMock) as mock_loading:
            mock_loading.return_value = 999  # simulate returned message_id

            with patch("app.dependencies.get_repo_context") as mock_get_repo_context:
                mock_repo = AsyncMock()
                mock_repo.get_location.return_value = None
                mock_repo.get_mock_state.return_value = None

                @asynccontextmanager
                async def mock_context():
                    yield mock_repo
                mock_get_repo_context.side_effect = mock_context

                payload = {
                    "update_id": 12345,
                    "message": {
                        "message_id": 1,
                        "chat": {"id": 9999},
                        "location": {
                            "latitude": 17.1664,
                            "longitude": 104.1486
                        }
                    }
                }

                response = client.post("/api/v1/telegram/webhook", json=payload)

            assert response.status_code == 200
            assert response.json() == {"status": "ok"}

            # Issue #37: ต้องส่งข้อความ loading ทันที และส่ง message_id ไปด้วย
            mock_loading.assert_called_once()
            call_args = mock_loading.call_args[0]
            assert call_args[0] == 9999
            assert "กำลังประมวลผล" in call_args[1]

def test_telegram_webhook_without_location():
    """
    Issue #38: ถ้าไม่มี location payload ห้ามเรียก WeatherManager
    """
    with patch("app.services.weather_manager.WeatherManager") as mock_wm_cls:
        mock_wm_instance = mock_wm_cls.return_value
        mock_wm_instance.predict_rain = AsyncMock()

        payload = {
            "update_id": 12345,
            "message": {
                "message_id": 2,
                "chat": {"id": 9999},
                "text": "Hello"
            }
        }

        response = client.post("/api/v1/telegram/webhook", json=payload)

        assert response.status_code == 200
        assert response.json() == {"status": "ignored"}
        mock_wm_instance.predict_rain.assert_not_called()

def test_telegram_webhook_mylocation_cmd():
    with patch("app.services.telegram.httpx.AsyncClient.post", new_callable=AsyncMock) as mock_post:
        mock_post.return_value.status_code = 200
        
        with patch("app.routers.webhook_commands.get_repo_context") as mock_get_repo_context:
            mock_repo = AsyncMock()
            mock_repo.get_user_locations.return_value = []
            
            @asynccontextmanager
            async def mock_context():
                yield mock_repo
            mock_get_repo_context.side_effect = mock_context
            
            payload = {
                "update_id": 111,
                "message": {
                    "message_id": 3,
                    "chat": {"id": 8888},
                    "text": "/mylocation"
                }
            }
            response = client.post("/api/v1/telegram/webhook", json=payload)
            assert response.status_code == 200
            assert mock_post.called

def test_telegram_webhook_callback_query_2m():
    with patch("app.services.telegram.httpx.AsyncClient.post", new_callable=AsyncMock) as mock_post:
        mock_post.return_value.status_code = 200
        
        with patch("app.routers.webhook_callbacks.get_repo_context") as mock_get_repo_context:
            mock_repo = AsyncMock()
            
            @asynccontextmanager
            async def mock_context():
                yield mock_repo
            mock_get_repo_context.side_effect = mock_context
            
            payload = {
                "update_id": 222,
                "callback_query": {
                    "id": "query_id_123",
                    "from": {"id": 7777},
                    "message": {
                        "message_id": 5,
                        "chat": {"id": 7777}
                    },
                    "data": "loc_save_home_2m_13.75_100.50"
                }
            }
            response = client.post("/api/v1/telegram/webhook", json=payload)
            assert response.status_code == 200
            
            mock_repo.save_location.assert_called_once_with(7777, 13.75, 100.50, "TWO_MONTHS", "home")

def test_telegram_webhook_radar_cmd_with_loc():
    with patch("app.services.telegram.httpx.AsyncClient.post", new_callable=AsyncMock) as mock_post:
        mock_post.return_value.status_code = 200
        
        with patch("app.routers.webhook_commands.get_repo_context") as mock_get_repo_context:
            mock_repo = AsyncMock()
            from app.models import UserLocation
            loc = UserLocation(chat_id=8888, latitude=13.0, longitude=100.0)
            mock_repo.get_location.return_value = loc
            
            @asynccontextmanager
            async def mock_context():
                yield mock_repo
            mock_get_repo_context.side_effect = mock_context
            
            payload = {
                "update_id": 112,
                "message": {
                    "message_id": 4,
                    "chat": {"id": 8888},
                    "text": "/radar"
                }
            }
            response = client.post("/api/v1/telegram/webhook", json=payload)
            assert response.status_code == 200
            
            assert mock_post.called
            call_args = mock_post.call_args[1]["json"]
            assert call_args["chat_id"] == 8888
            assert "reply_markup" in call_args
            
            kb = call_args["reply_markup"]["inline_keyboard"]
            assert len(kb) == 3
            assert kb[0][0]["text"] == "📡 Zoom Earth"
            assert kb[0][0]["url"] == "https://zoom.earth/maps/radar/#view=13.0,100.0,10z"
            assert kb[1][0]["text"] == "🌪️ Windy Radar"
            assert kb[1][0]["url"] == "https://www.windy.com/-Weather-radar-radar?radar,13.0,100.0,10"
            assert kb[2][0]["text"] == "🇹🇭 TMD Radar"
            assert kb[2][0]["url"] == "https://weather.tmd.go.th/"

def test_telegram_webhook_callback_false_alarm():
    with patch("app.services.telegram.httpx.AsyncClient.post", new_callable=AsyncMock) as mock_post:
        mock_post.return_value.status_code = 200
        
        with patch("app.routers.webhook_callbacks.get_repo_context") as mock_get_repo_context:
            mock_repo = AsyncMock()
            
            @asynccontextmanager
            async def mock_context():
                yield mock_repo
            mock_get_repo_context.side_effect = mock_context
            
            payload = {
                "update_id": 223,
                "callback_query": {
                    "id": "query_id_fb",
                    "from": {"id": 7777},
                    "message": {
                        "message_id": 6,
                        "chat": {"id": 7777}
                    },
                    "data": "fb_falsealarm_13.0_100.0_t_1.5"
                }
            }
            response = client.post("/api/v1/telegram/webhook", json=payload)
            assert response.status_code == 200
            
            mock_repo.save_feedback.assert_called_once_with(
                7777, 13.0, 100.0, "false_alarm", "Source: Tomorrow.io, max_rain: 1.5 mm/hr"
            )

def test_telegram_webhook_callback_compare_api():
    with patch("app.services.telegram.httpx.AsyncClient.post", new_callable=AsyncMock) as mock_post:
        mock_post.return_value.status_code = 200
        
        with patch("app.services.telegram.edit_telegram_message", new_callable=AsyncMock) as mock_edit:
            mock_edit.return_value = True
            
            with patch("app.services.weather_manager.WeatherManager") as mock_wm_cls:
                mock_wm_instance = mock_wm_cls.return_value
                mock_wm_instance.compare_all_apis = AsyncMock(return_value={
                    "tomorrow": {"endpoint": "tomorrow", "max_rain": 1.0, "intensity": "เบา", "accuracy_score": 0.95},
                    "rainbow-local": {"endpoint": "rainbow-local", "max_rain": 2.0, "intensity": "ปานกลาง", "accuracy_score": 0.8},
                    "rainbow-global": {"error": "Timeout"}
                })
                
                with patch("app.routers.webhook_callbacks.get_repo_context") as mock_get_repo_context:
                    mock_repo = AsyncMock()
                    mock_repo.get_mock_state.return_value = None
                    
                    @asynccontextmanager
                    async def mock_context():
                        yield mock_repo
                    mock_get_repo_context.side_effect = mock_context
    
                    payload = {
                        "update_id": 224,
                        "callback_query": {
                            "id": "query_id_comp",
                            "from": {"id": 8888},
                            "message": {
                                "message_id": 7,
                                "chat": {"id": 8888}
                            },
                            "data": "compare_api_13.0_100.0"
                        }
                    }
                    response = client.post("/api/v1/telegram/webhook", json=payload)
                    assert response.status_code == 200
                    
                    mock_wm_instance.compare_all_apis.assert_called_once_with(13.0, 100.0, mock_state=None)
                    
                    assert mock_edit.called
                    call_args = mock_edit.call_args[0]
                    text = call_args[2] # 0=chat_id, 1=message_id, 2=text
                    assert "95.0%" in text
                    assert "80.0%" in text

def test_telegram_webhook_all_apis_fail():
    """
    Test when WeatherManager.predict_rain raises an exception,
    the webhook should catch it and send the fallback error message.
    """
    with patch("app.services.weather_manager.WeatherManager") as mock_wm_cls:
        mock_wm_instance = mock_wm_cls.return_value
        mock_wm_instance.predict_rain = AsyncMock(return_value={"endpoint": "error", "error": "All APIs failed"})

        with patch("app.services.telegram.send_telegram_message_return_id", new_callable=AsyncMock) as mock_loading:
            mock_loading.return_value = 111

            with patch("app.services.telegram.edit_telegram_message", new_callable=AsyncMock) as mock_edit:
                with patch("app.routers.webhook_location.get_repo_context") as mock_get_repo_context:
                    mock_repo = AsyncMock()
                    mock_repo.get_location.return_value = None
                    mock_repo.get_mock_state.return_value = None

                    @asynccontextmanager
                    async def mock_context():
                        yield mock_repo
                    mock_get_repo_context.side_effect = mock_context

                    payload = {
                        "update_id": 12346,
                        "message": {
                            "message_id": 10,
                            "chat": {"id": 9999},
                            "location": {
                                "latitude": 17.1664,
                                "longitude": 104.1486
                            }
                        }
                    }

                    response = client.post("/api/v1/telegram/webhook", json=payload)

                assert response.status_code == 200
                assert mock_edit.called
                
                # Check that the fallback text was sent
                call_args = mock_edit.call_args[0]
                text = call_args[2]
                assert "⚠️ ขออภัย ไม่สามารถเชื่อมต่อกับระบบพยากรณ์ฝนได้ในขณะนี้" in text


@pytest.mark.asyncio
async def test_handle_rain_command_default_alias_d():
    """Verify that '/rain_pro d' and '/rain_pro default' resolve to the un-named default location."""
    from app.routers.webhook_commands import handle_rain_command
    from app.models import UserLocation

    loc_default = UserLocation(chat_id=12345, latitude=13.7563, longitude=100.5018, name=None)
    loc_named = UserLocation(chat_id=12345, latitude=16.7828, longitude=100.2786, name="work")

    with patch("app.routers.webhook_commands.get_repo_context") as mock_get_repo, \
         patch("app.routers.webhook_commands.process_telegram_location", new_callable=AsyncMock) as mock_process, \
         patch("app.routers.webhook_commands.telegram.send_telegram_message", new_callable=AsyncMock):
        
        mock_repo = AsyncMock()
        mock_repo.get_user_locations.return_value = [loc_default, loc_named]

        @asynccontextmanager
        async def mock_context():
            yield mock_repo
        mock_get_repo.side_effect = mock_context

        # Test /rain_pro d
        await handle_rain_command(chat_id=12345, command="/rain_pro d")
        assert mock_process.called
        kwargs = mock_process.call_args[1]
        assert kwargs["lat"] == 13.7563
        assert kwargs["lng"] == 100.5018

        mock_process.reset_mock()

        # Test /rain_pro default
        await handle_rain_command(chat_id=12345, command="/rain_pro default")
        assert mock_process.called
        kwargs = mock_process.call_args[1]
        assert kwargs["lat"] == 13.7563
        assert kwargs["lng"] == 100.5018

        mock_process.reset_mock()

        # Test location named explicitly "default" string
        loc_explicit_default = UserLocation(chat_id=12345, latitude=13.7563, longitude=100.5018, name="default")
        mock_repo.get_user_locations.return_value = [loc_explicit_default, loc_named]

        await handle_rain_command(chat_id=12345, command="/rain_pro d")
        assert mock_process.called
        kwargs = mock_process.call_args[1]
        assert kwargs["lat"] == 13.7563
        assert kwargs["lng"] == 100.5018




def test_telegram_webhook_presence_answer_acknowledged_before_weather(mock_cloud_tasks):
    """Issue #22: answering a presence ping triggers a full weather lookup, so
    the callback must be acknowledged before that work starts (a Cloud Run cold
    start plus API latency otherwise lets the query expire with HTTP 400)."""
    mock_cloud_tasks.enqueue_task.return_value = False
    order = []

    loc = MagicMock()
    loc.latitude = 13.75
    loc.longitude = 100.5
    loc.name = "garden"
    loc.presence_answer_ttl_minutes = 120

    repo = AsyncMock()
    repo.get_location = AsyncMock(return_value=loc)

    @asynccontextmanager
    async def mock_context():
        yield repo

    async def fake_answer(query_id, text=None):
        order.append(("answer", text))
        return True

    async def fake_process(*args, **kwargs):
        order.append(("process", kwargs.get("location_name")))

    with patch("app.routers.webhook.telegram.answer_callback_query", side_effect=fake_answer) as mock_answer, \
         patch("app.routers.webhook_callbacks.get_repo_context", side_effect=mock_context), \
         patch("app.routers.webhook_callbacks.process_telegram_location", side_effect=fake_process), \
         patch("app.services.telegram.httpx.AsyncClient.post", new_callable=AsyncMock) as mock_post, \
         patch("app.dependencies.get_http_client") as mock_client:
        mock_post.return_value.status_code = 200
        mock_client.return_value.post = AsyncMock()

        response = client.post("/api/v1/telegram/webhook", json={
            "update_id": 300,
            "callback_query": {
                "id": "cb_presence_yes",
                "from": {"id": 7777},
                "message": {"message_id": 9, "chat": {"id": 7777}},
                "data": "presence_ans_garden_yes",
            },
        })

    assert response.status_code == 200
    assert order, "callback was never acknowledged"
    assert order[0][0] == "answer"
    assert "ตรวจสอบ" in (order[0][1] or "")
    assert ("process", "garden") in order
    assert mock_answer.call_count == 1, "callback was answered more than once"


def test_weather_callback_enqueue_payload_marks_already_answered(mock_cloud_tasks):
    """Issue #22: on the Cloud Tasks path the worker must receive
    already_answered=True, and the webhook must not also run the handler."""
    mock_cloud_tasks.enqueue_task.return_value = True
    order = []

    repo = AsyncMock()
    loc = MagicMock()
    loc.latitude = 13.75
    loc.longitude = 100.5
    loc.name = "garden"
    loc.presence_answer_ttl_minutes = 120
    repo.get_location = AsyncMock(return_value=loc)

    @asynccontextmanager
    async def mock_context():
        yield repo

    async def fake_answer(query_id, text=None):
        order.append("answer")
        return True

    with patch("app.routers.webhook.telegram.answer_callback_query", side_effect=fake_answer) as mock_answer, \
         patch("app.routers.webhook_callbacks.get_repo_context", side_effect=mock_context), \
         patch("app.routers.webhook_callbacks.process_telegram_location", new_callable=AsyncMock) as mock_process, \
         patch("app.services.telegram.httpx.AsyncClient.post", new_callable=AsyncMock) as mock_post:
        mock_post.return_value.status_code = 200

        response = client.post("/api/v1/telegram/webhook", json={
            "update_id": 302,
            "callback_query": {
                "id": "cb_presence_cloud",
                "from": {"id": 7777},
                "message": {"message_id": 11, "chat": {"id": 7777}},
                "data": "presence_ans_garden_yes",
            },
        })

    assert response.status_code == 200
    assert mock_answer.call_count == 1
    assert order == ["answer"]

    mock_cloud_tasks.enqueue_task.assert_awaited_once()
    route, payload = mock_cloud_tasks.enqueue_task.await_args.args
    assert route == "worker/handle-callback"
    assert payload["already_answered"] is True
    assert payload["callback_query"]["id"] == "cb_presence_cloud"
    mock_process.assert_not_awaited()


def test_telegram_webhook_light_callback_acknowledged_once_before_handler(mock_cloud_tasks):
    """Issue #22: every callback is acknowledged before handling, and the
    in-process handler must not answer it a second time."""
    order = []

    repo = AsyncMock()

    async def fake_save(*args, **kwargs):
        order.append("save")

    repo.save_location = AsyncMock(side_effect=fake_save)

    @asynccontextmanager
    async def mock_context():
        yield repo

    async def fake_answer(query_id, text=None):
        order.append(("answer", text))
        return True

    with patch("app.routers.webhook.telegram.answer_callback_query", side_effect=fake_answer) as mock_answer, \
         patch("app.routers.webhook_callbacks.get_repo_context", side_effect=mock_context), \
         patch("app.services.telegram.httpx.AsyncClient.post", new_callable=AsyncMock) as mock_post, \
         patch("app.dependencies.get_http_client") as mock_client:
        mock_post.return_value.status_code = 200
        mock_client.return_value.post = AsyncMock()

        response = client.post("/api/v1/telegram/webhook", json={
            "update_id": 301,
            "callback_query": {
                "id": "cb_loc_save",
                "from": {"id": 7777},
                "message": {"message_id": 10, "chat": {"id": 7777}},
                "data": "loc_save_home_2m_13.75_100.5",
            },
        })

    assert response.status_code == 200
    assert mock_answer.await_count == 1, "callback was answered more than once"
    assert order[0][0] == "answer", "handler ran before the callback was acknowledged"
    assert "save" in order
    assert repo.save_location.await_count == 1
