#!/usr/bin/env python3
"""Report-only post-deploy smoke check for the radar production API (#383).

Read-only: checks health, the public stations list (expected active count, no
"DB unavailable" partial payload), and that the admin stations endpoint does
not reject the cron secret with 401. The secret is read from the environment
(CRON_SECRET, then CRON_SECRET_PROD) and never printed. CRON_SECRET comes
first because deploy_cloudrun.sh sets the Cloud Run CRON_SECRET from it; the
two variables are unified in phase 2 (#381).

Exit code 0 = all checks passed, 1 = at least one failed.
In CI this runs in a report-only job (allow_failure) for the first rounds;
make it blocking only after the owner reviews the results.
"""

import argparse
import json
import os
import sys
import urllib.error
import urllib.request

DEFAULT_BASE_URL = "https://fontokmai-api-422715657056.asia-southeast1.run.app"


def _get_json(opener, url, headers=None, timeout=20):
    req = urllib.request.Request(url, headers=headers or {}, method="GET")
    try:
        with opener(req, timeout=timeout) as resp:
            body = resp.read().decode("utf-8", "replace")
            return resp.status, json.loads(body) if body else {}
    except urllib.error.HTTPError as exc:
        body = exc.read().decode("utf-8", "replace") if exc.fp else ""
        try:
            payload = json.loads(body) if body else {}
        except ValueError:
            payload = {}
        return exc.code, payload


def run_checks(base_url, secret, expect_stations=12, opener=None, timeout=20):
    opener = opener or urllib.request.urlopen
    base = base_url.rstrip("/")
    results = []

    def record(name, ok, detail):
        results.append((name, ok, detail))
        print(f"{'PASS' if ok else 'FAIL'} {name}: {detail}")

    status, _ = _get_json(opener, f"{base}/health", timeout=timeout)
    record("health", status == 200, f"HTTP {status}")

    status, payload = _get_json(opener, f"{base}/api/v1/radar/stations", timeout=timeout)
    stations = payload.get("stations") if isinstance(payload, dict) else None
    unavailable = bool(payload.get("error") or payload.get("partial")) if isinstance(payload, dict) else True
    count = len(stations) if isinstance(stations, list) else -1
    record(
        "public stations",
        status == 200 and count == expect_stations and not unavailable,
        f"HTTP {status}, stations={count} (expected {expect_stations}), db_unavailable={unavailable}",
    )

    if not secret:
        record("admin stations auth", False, "CRON_SECRET(_PROD) not set in environment")
    else:
        status, _ = _get_json(
            opener,
            f"{base}/api/v1/admin/radar/stations",
            headers={"x-cron-secret": secret},
            timeout=timeout,
        )
        record(
            "admin stations auth",
            status == 200,
            f"HTTP {status} (401 means CRON_SECRET mismatch)" if status == 401 else f"HTTP {status}",
        )

    return results


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--base-url", default=os.getenv("BACKEND_URL") or DEFAULT_BASE_URL)
    parser.add_argument("--expect-stations", type=int, default=12)
    parser.add_argument("--timeout", type=int, default=20)
    args = parser.parse_args(argv)

    secret = os.getenv("CRON_SECRET") or os.getenv("CRON_SECRET_PROD") or ""
    results = run_checks(args.base_url, secret, args.expect_stations, timeout=args.timeout)
    failed = [name for name, ok, _ in results if not ok]
    if failed:
        print(f"SMOKE RESULT: FAIL ({', '.join(failed)})")
        return 1
    print("SMOKE RESULT: PASS")
    return 0


if __name__ == "__main__":
    sys.exit(main())
