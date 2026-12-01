import os
import subprocess
import httpx
import pytest
import respx
import google.auth


def test_google_auth_default_blocked_in_pytest():
    with pytest.raises(RuntimeError, match="google.auth.default"):
        google.auth.default(scopes=["https://www.googleapis.com/auth/cloud-platform"])


@pytest.mark.parametrize(
    "method,url",
    [
        ("GET", "https://cloudscheduler.googleapis.com/v1/projects/fonmayang/locations/asia-southeast1/jobs"),
        ("POST", "https://cloudscheduler.googleapis.com/v1/projects/fonmayang/locations/asia-southeast1/jobs/test:resume"),
        ("GET", "https://run.googleapis.com/v2/projects/fonmayang/locations/asia-southeast1/services/fontokmai-api"),
    ],
)
def test_httpcore_sync_blocks_unmocked_googleapis(method: str, url: str):
    with pytest.raises(RuntimeError, match="googleapis.com"):
        with httpx.Client(timeout=2) as client:
            client.request(method, url)


@pytest.mark.asyncio
async def test_httpcore_async_blocks_unmocked_googleapis():
    with pytest.raises(RuntimeError, match="googleapis.com"):
        async with httpx.AsyncClient(timeout=2) as client:
            await client.get("https://cloudscheduler.googleapis.com/v1/projects/fonmayang/locations/asia-southeast1/jobs")


def test_respx_coexists_with_googleapis_guard():
    url = "https://cloudscheduler.googleapis.com/v1/projects/fonmayang/locations/asia-southeast1/jobs/test:resume"
    with respx.mock:
        route = respx.post(url).mock(return_value=httpx.Response(200, json={"state": "ENABLED"}))
        with httpx.Client(timeout=2) as client:
            resp = client.post(url)
    assert route.called
    assert resp.status_code == 200


def test_unisolated_backend_script_subprocess_blocked():
    script_path = os.path.abspath(
        os.path.join(os.path.dirname(__file__), "../scripts/restore_public_access.sh")
    )
    with pytest.raises(RuntimeError, match="backend/scripts"):
        subprocess.run(["bash", script_path], capture_output=True, text=True)
