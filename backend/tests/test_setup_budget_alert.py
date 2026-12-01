import os
import stat
import subprocess
import pytest

SCRIPT_PATH = os.path.abspath(
    os.path.join(os.path.dirname(__file__), "../scripts/setup_budget_alert.sh")
)


@pytest.fixture
def mock_gcloud_env(tmp_path):
    """Create an isolated fake gcloud CLI in tmp_path/bin and clean test env."""
    bin_dir = tmp_path / "bin"
    bin_dir.mkdir()
    log_file = tmp_path / "gcloud_invocations.log"
    fake_gcloud = bin_dir / "gcloud"

    fake_gcloud.write_text(
        f"""#!/bin/bash
echo "$@" >> "{log_file}"

CMD="$1"
SUB1="$2"
SUB2="$3"

if [ "$CMD" = "pubsub" ] && [ "$SUB1" = "topics" ] && [ "$SUB2" = "describe" ]; then
    exit 0
fi

if [ "$CMD" = "pubsub" ] && [ "$SUB1" = "subscriptions" ] && [ "$SUB2" = "describe" ]; then
    if [ "${{MOCK_SUB_EXISTS:-false}}" = "true" ]; then
        exit 0
    fi
    exit 1
fi

if [ "$CMD" = "run" ] && [ "$SUB1" = "services" ] && [ "$SUB2" = "describe" ]; then
    if [ -n "${{MOCK_EMPTY_RUN_URL:-}}" ]; then
        echo ""
        exit 0
    fi
    echo "${{MOCK_RUN_URL:-https://mock-fontokmai-api.a.run.app}}"
    exit 0
fi

if [ "$CMD" = "billing" ] && [ "$SUB1" = "budgets" ] && [ "$SUB2" = "list" ]; then
    if [ -n "${{MOCK_BUDGET_NAME:-}}" ]; then
        echo "$MOCK_BUDGET_NAME"
    fi
    exit 0
fi

if [ "$CMD" = "projects" ] && [ "$SUB1" = "describe" ]; then
    echo "422715657056"
    exit 0
fi

if [ "$CMD" = "projects" ] && [ "$SUB1" = "add-iam-policy-binding" ]; then
    if [ -n "${{MOCK_FAIL_PROJECT_IAM:-}}" ] && echo "$@" | grep -q "roles/cloudscheduler.admin"; then
        echo "ERROR: permission denied for roles/cloudscheduler.admin" >&2
        exit 1
    fi
    exit 0
fi

exit 0
""",
        encoding="utf-8",
    )
    fake_gcloud.chmod(fake_gcloud.stat().st_mode | stat.S_IEXEC)

    env = os.environ.copy()
    env["PATH"] = f"{bin_dir}:{env.get('PATH', '')}"
    env["GCP_PROJECT_ID"] = "test-project"
    env["GCP_BILLING_ACCOUNT_ID"] = "012345-6789AB-CDEF01"
    env["BUDGET_AMOUNT_THB"] = "30"
    env["GCP_LOCATION"] = "asia-southeast1"
    env.pop("CLOUD_RUN_URL", None)
    env.pop("PUBSUB_SUBSCRIPTION_NAME", None)

    return {
        "env": env,
        "log_file": log_file,
        "tmp_path": tmp_path,
    }


def _read_invocations(log_file) -> list[str]:
    if not log_file.exists():
        return []
    return [line.strip() for line in log_file.read_text(encoding="utf-8").splitlines() if line.strip()]


def test_create_subscription_uses_push_sub_and_never_expires(mock_gcloud_env):
    env = mock_gcloud_env["env"].copy()
    env["MOCK_SUB_EXISTS"] = "false"

    result = subprocess.run(
        ["bash", SCRIPT_PATH],
        env=env,
        cwd=mock_gcloud_env["tmp_path"],
        capture_output=True,
        text=True,
    )

    assert result.returncode == 0, f"stderr={result.stderr}\nstdout={result.stdout}"
    calls = _read_invocations(mock_gcloud_env["log_file"])

    create_calls = [c for c in calls if "pubsub subscriptions create billing-alerts-push-sub" in c]
    assert len(create_calls) == 1
    assert "--expiration-period=never" in create_calls[0]
    assert "--push-endpoint=https://mock-fontokmai-api.a.run.app/api/v1/internal/budget-alert" in create_calls[0]


def test_update_existing_subscription_enforces_never_expiration(mock_gcloud_env):
    env = mock_gcloud_env["env"].copy()
    env["MOCK_SUB_EXISTS"] = "true"

    result = subprocess.run(
        ["bash", SCRIPT_PATH],
        env=env,
        cwd=mock_gcloud_env["tmp_path"],
        capture_output=True,
        text=True,
    )

    assert result.returncode == 0, f"stderr={result.stderr}\nstdout={result.stdout}"
    calls = _read_invocations(mock_gcloud_env["log_file"])

    assert any("pubsub subscriptions modify-push-config billing-alerts-push-sub" in c for c in calls)
    update_calls = [c for c in calls if "pubsub subscriptions update billing-alerts-push-sub" in c]
    assert len(update_calls) == 1
    assert "--expiration-period=never" in update_calls[0]


def test_pubsub_subscription_name_override(mock_gcloud_env):
    env = mock_gcloud_env["env"].copy()
    env["PUBSUB_SUBSCRIPTION_NAME"] = "billing-alerts-sub"
    env["MOCK_SUB_EXISTS"] = "false"

    result = subprocess.run(
        ["bash", SCRIPT_PATH],
        env=env,
        cwd=mock_gcloud_env["tmp_path"],
        capture_output=True,
        text=True,
    )

    assert result.returncode == 0, f"stderr={result.stderr}\nstdout={result.stdout}"
    calls = _read_invocations(mock_gcloud_env["log_file"])
    assert any("pubsub subscriptions create billing-alerts-sub" in c and "--expiration-period=never" in c for c in calls)


def test_missing_billing_account_id_fails_fast(mock_gcloud_env):
    env = mock_gcloud_env["env"].copy()
    env.pop("GCP_BILLING_ACCOUNT_ID", None)

    result = subprocess.run(
        ["bash", SCRIPT_PATH],
        env=env,
        cwd=mock_gcloud_env["tmp_path"],
        capture_output=True,
        text=True,
    )

    assert result.returncode != 0
    assert "GCP_BILLING_ACCOUNT_ID" in result.stderr


def test_empty_cloud_run_url_fallback_prints_updated_manual_command(mock_gcloud_env):
    env = mock_gcloud_env["env"].copy()
    env["MOCK_EMPTY_RUN_URL"] = "1"

    result = subprocess.run(
        ["bash", SCRIPT_PATH],
        env=env,
        cwd=mock_gcloud_env["tmp_path"],
        capture_output=True,
        text=True,
    )

    assert result.returncode == 0, f"stderr={result.stderr}\nstdout={result.stdout}"
    calls = _read_invocations(mock_gcloud_env["log_file"])
    assert not any("pubsub subscriptions create" in c for c in calls)
    assert "billing-alerts-push-sub" in result.stdout
    assert "--expiration-period=never" in result.stdout


def test_iam_bindings_use_real_billing_sa_and_cloudscheduler_admin(mock_gcloud_env):
    env = mock_gcloud_env["env"].copy()

    result = subprocess.run(
        ["bash", SCRIPT_PATH],
        env=env,
        cwd=mock_gcloud_env["tmp_path"],
        capture_output=True,
        text=True,
    )

    assert result.returncode == 0, f"stderr={result.stderr}\nstdout={result.stdout}"
    calls = _read_invocations(mock_gcloud_env["log_file"])

    assert any(
        "pubsub topics add-iam-policy-binding billing-alerts" in c
        and "--member=serviceAccount:billing-budget-alert@system.gserviceaccount.com" in c
        and "--role=roles/pubsub.publisher" in c
        for c in calls
    )
    assert any(
        "projects add-iam-policy-binding test-project" in c
        and "--member=serviceAccount:cloud-run-runtime@test-project.iam.gserviceaccount.com" in c
        and "--role=roles/cloudscheduler.admin" in c
        for c in calls
    )


def test_iam_failure_for_cloudscheduler_admin_exits_nonzero(mock_gcloud_env):
    env = mock_gcloud_env["env"].copy()
    env["MOCK_FAIL_PROJECT_IAM"] = "1"

    result = subprocess.run(
        ["bash", SCRIPT_PATH],
        env=env,
        cwd=mock_gcloud_env["tmp_path"],
        capture_output=True,
        text=True,
    )

    assert result.returncode != 0
