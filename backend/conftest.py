import sys
# Python 3.14 compatibility: google._upb._message C-extension raises TypeError with custom tp_new
if sys.version_info >= (3, 14):
    sys.modules["google._upb._message"] = None

import functools
import os
import shutil
import subprocess
import tempfile

import google.auth
import httpcore
import pytest

# Set environment variables for tests BEFORE any app modules are imported
os.environ["DATABASE_URL"] = "sqlite+aiosqlite:///:memory:"
os.environ["FORCE_GCP_REAL_DATA"] = "false"

_BACKEND_SCRIPTS_DIR = os.path.realpath(os.path.join(os.path.dirname(__file__), "scripts"))


def _decode_host(raw_host) -> str:
    if isinstance(raw_host, bytes):
        return raw_host.decode("ascii", errors="ignore").lower()
    return str(raw_host or "").lower()


def _is_googleapis_host(host: str) -> bool:
    return host == "googleapis.com" or host.endswith(".googleapis.com")


def _targets_backend_script(args, kwargs) -> bool:
    cmd = args[0] if args else kwargs.get("args")
    if not cmd:
        return False
    tokens = cmd.split() if isinstance(cmd, str) else [os.fspath(t) for t in cmd]
    cwd = kwargs.get("cwd")
    for token in tokens:
        if not isinstance(token, str) or not token.endswith(".sh"):
            continue
        candidate = token if os.path.isabs(token) else os.path.join(os.fspath(cwd) if cwd else os.getcwd(), token)
        resolved = os.path.realpath(candidate)
        if resolved.startswith(_BACKEND_SCRIPTS_DIR + os.sep):
            return True
    return False


def _has_isolated_temp_gcloud(kwargs) -> bool:
    env = kwargs.get("env")
    if not isinstance(env, dict) or not env.get("PATH"):
        return False
    gcloud_bin = shutil.which("gcloud", path=env["PATH"])
    if not gcloud_bin:
        return False
    temp_root = os.path.realpath(tempfile.gettempdir())
    resolved_bin = os.path.realpath(gcloud_bin)
    return resolved_bin.startswith(temp_root + os.sep)


@pytest.fixture(autouse=True)
def guard_live_gcp_and_admin_scripts(monkeypatch):
    """Prevent tests from hitting live GCP ADC, *.googleapis.com, or unisolated admin scripts."""

    def _blocked_google_auth_default(*_args, **_kwargs):
        raise RuntimeError(
            "Live google.auth.default() is forbidden in pytest; mock get_gcp_access_token or google.auth.default explicitly."
        )

    monkeypatch.setattr(google.auth, "default", _blocked_google_auth_default)

    orig_sync_handle = httpcore.ConnectionPool.handle_request
    orig_async_handle = httpcore.AsyncConnectionPool.handle_async_request

    @functools.wraps(orig_sync_handle)
    def _guarded_sync_handle_request(self, request, *args, **kwargs):
        host = _decode_host(getattr(getattr(request, "url", None), "host", ""))
        if _is_googleapis_host(host):
            raise RuntimeError(
                f"Unmocked outbound HTTP request to {host} is forbidden in pytest; use respx or mock the client."
            )
        return orig_sync_handle(self, request, *args, **kwargs)

    @functools.wraps(orig_async_handle)
    async def _guarded_async_handle_request(self, request, *args, **kwargs):
        host = _decode_host(getattr(getattr(request, "url", None), "host", ""))
        if _is_googleapis_host(host):
            raise RuntimeError(
                f"Unmocked outbound async HTTP request to {host} is forbidden in pytest; use respx or mock the client."
            )
        return await orig_async_handle(self, request, *args, **kwargs)

    monkeypatch.setattr(httpcore.ConnectionPool, "handle_request", _guarded_sync_handle_request)
    monkeypatch.setattr(httpcore.AsyncConnectionPool, "handle_async_request", _guarded_async_handle_request)

    orig_subprocess_run = subprocess.run

    @functools.wraps(orig_subprocess_run)
    def _guarded_subprocess_run(*args, **kwargs):
        if _targets_backend_script(args, kwargs) and not _has_isolated_temp_gcloud(kwargs):
            raise RuntimeError(
                "Unisolated execution of backend/scripts/*.sh is forbidden in pytest; mock subprocess.run or isolate gcloud in tmp_path."
            )
        return orig_subprocess_run(*args, **kwargs)

    monkeypatch.setattr(subprocess, "run", _guarded_subprocess_run)
