"""Tests for the report-only radar smoke script (#383)."""

import importlib.util
import json
import pathlib
import urllib.error

SCRIPT = pathlib.Path(__file__).resolve().parents[1] / "scripts" / "smoke_radar_prod.py"
spec = importlib.util.spec_from_file_location("smoke_radar_prod", SCRIPT)
smoke = importlib.util.module_from_spec(spec)
spec.loader.exec_module(smoke)


class _Resp:
    def __init__(self, status, payload):
        self.status = status
        self._body = json.dumps(payload).encode()

    def read(self):
        return self._body

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False


def _opener(routes, seen):
    def _open(req, timeout=None):
        seen.append((req.full_url, req.headers.get("X-cron-secret")))
        result = routes[req.full_url]
        if isinstance(result, int):
            raise urllib.error.HTTPError(req.full_url, result, "err", {}, None)
        return _Resp(200, result)

    return _open


def test_smoke_passes_with_12_stations_and_admin_200():
    base = "https://example.test"
    routes = {
        f"{base}/health": {"status": "ok"},
        f"{base}/api/v1/radar/stations": {"stations": [{"code": f"s{i}"} for i in range(12)]},
        f"{base}/api/v1/admin/radar/stations": [{"code": "chn"}],
    }
    seen = []
    results = smoke.run_checks(base, "test-secret", opener=_opener(routes, seen))
    assert all(ok for _, ok, _ in results)
    assert ("https://example.test/api/v1/admin/radar/stations", "test-secret") in seen


def test_smoke_fails_on_db_unavailable_and_wrong_count():
    base = "https://example.test"
    routes = {
        f"{base}/health": {"status": "ok"},
        f"{base}/api/v1/radar/stations": {"stations": [], "error": "Partial data — DB unavailable"},
        f"{base}/api/v1/admin/radar/stations": [{"code": "chn"}],
    }
    results = dict((name, ok) for name, ok, _ in smoke.run_checks(base, "s", opener=_opener(routes, [])))
    assert results["health"] is True
    assert results["public stations"] is False


def test_main_reads_only_cron_secret(monkeypatch):
    seen = {}
    monkeypatch.setenv("CRON_SECRET", "from-cron")
    monkeypatch.delenv("CRON_SECRET_PROD", raising=False)

    def fake_run_checks(base_url, secret, expect_stations=12, opener=None, timeout=20):
        seen["secret"] = secret
        return [("health", True, "HTTP 200")]

    monkeypatch.setattr(smoke, "run_checks", fake_run_checks)
    assert smoke.main([]) == 0
    assert seen["secret"] == "from-cron"


def test_main_ignores_cron_secret_prod(monkeypatch):
    seen = {}
    monkeypatch.delenv("CRON_SECRET", raising=False)
    monkeypatch.setenv("CRON_SECRET_PROD", "from-prod")

    def fake_run_checks(base_url, secret, expect_stations=12, opener=None, timeout=20):
        seen["secret"] = secret
        return [("health", True, "HTTP 200")]

    monkeypatch.setattr(smoke, "run_checks", fake_run_checks)
    assert smoke.main([]) == 0
    assert seen["secret"] == ""


def test_smoke_fails_on_admin_401():
    base = "https://example.test"
    routes = {
        f"{base}/health": {"status": "ok"},
        f"{base}/api/v1/radar/stations": {"stations": [{"code": f"s{i}"} for i in range(12)]},
        f"{base}/api/v1/admin/radar/stations": 401,
    }
    results = dict((name, ok) for name, ok, _ in smoke.run_checks(base, "wrong", opener=_opener(routes, [])))
    assert results["admin stations auth"] is False
