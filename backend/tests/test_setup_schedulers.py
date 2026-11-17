import json
import os
import stat
import subprocess
import pytest

SCRIPT_PATH = os.path.abspath(
    os.path.join(os.path.dirname(__file__), "../scripts/setup_schedulers.sh")
)

@pytest.fixture
def mock_gcloud_env(tmp_path):
    """
    Creates a fake executable `gcloud` in a temporary bin directory and prepends it to PATH.
    Allows testing setup_schedulers.sh in complete isolation without calling GCP.
    """
    bin_dir = tmp_path / "bin"
    bin_dir.mkdir()
    log_file = tmp_path / "gcloud_invocations.log"
    fake_gcloud = bin_dir / "gcloud"

    # Shell script simulating gcloud CLI
    script_content = f"""#!/bin/bash
# Log the full invocation arguments
echo "$@" >> "{log_file}"

CMD="$1"
SUB1="$2"
SUB2="$3"

# 1. gcloud run services describe
if [ "$CMD" = "run" ] && [ "$SUB1" = "services" ] && [ "$SUB2" = "describe" ]; then
    if [ -n "$MOCK_GCLOUD_FAIL_RUN_DESCRIBE" ]; then
        exit 1
    fi
    echo "${{MOCK_BASE_URL:-https://mock-cloudrun.asia-southeast1.run.app}}"
    exit 0
fi

# 2. gcloud scheduler jobs describe
if [ "$CMD" = "scheduler" ] && [ "$SUB1" = "jobs" ] && [ "$SUB2" = "describe" ]; then
    JOB_NAME="$4"
    if [ -n "$MOCK_GCLOUD_FAIL_DESCRIBE" ]; then
        exit 1
    fi
    
    # Check if multiple job states defined in JSON
    if [ -n "$MOCK_JOB_STATES" ]; then
        STATE=$(python3 -c "import json, os; print(json.loads(os.environ.get('MOCK_JOB_STATES', '{{}}')).get('$JOB_NAME', ''))")
        if [ -z "$STATE" ]; then
            exit 1
        fi
        echo "$STATE"
        exit 0
    fi
    
    # Single default state
    if [ -n "$MOCK_GCLOUD_JOB_STATE" ]; then
        echo "$MOCK_GCLOUD_JOB_STATE"
        exit 0
    else
        exit 1
    fi
fi

# 3. gcloud scheduler jobs pause
if [ "$CMD" = "scheduler" ] && [ "$SUB1" = "jobs" ] && [ "$SUB2" = "pause" ]; then
    if [ "$MOCK_PAUSE_ALREADY_PAUSED" = "true" ]; then
        echo "ERROR: (gcloud.scheduler.jobs.pause) FAILED_PRECONDITION: Job is already paused." >&2
        exit 1
    fi
    exit 0
fi

# 4. gcloud scheduler jobs resume
if [ "$CMD" = "scheduler" ] && [ "$SUB1" = "jobs" ] && [ "$SUB2" = "resume" ]; then
    exit 0
fi

# 5. gcloud scheduler jobs update / create
if [ "$CMD" = "scheduler" ] && [ "$SUB1" = "jobs" ] && ([ "$SUB2" = "update" ] || [ "$SUB2" = "create" ]); then
    exit 0
fi

exit 0
"""
    fake_gcloud.write_text(script_content, encoding="utf-8")
    fake_gcloud.chmod(fake_gcloud.stat().st_mode | stat.S_IEXEC)

    env = os.environ.copy()
    env["PATH"] = f"{bin_dir}:{env.get('PATH', '')}"
    env["MOCK_GCLOUD_LOG"] = str(log_file)
    env["CRON_SECRET"] = "test-cron-secret-123"
    env["BASE_URL"] = "https://mock-cloudrun.asia-southeast1.run.app"

    return {
        "bin_dir": bin_dir,
        "log_file": log_file,
        "env": env,
        "tmp_path": tmp_path,
    }


def get_invocations(log_file):
    if not os.path.exists(log_file):
        return []
    with open(log_file, "r", encoding="utf-8") as f:
        return [line.strip() for line in f if line.strip()]


def create_temp_config(tmp_path, jobs):
    cfg_file = tmp_path / "schedulers.json"
    cfg_file.write_text(json.dumps(jobs, indent=2), encoding="utf-8")
    return str(cfg_file)


# ---------------------------------------------------------------------------
# Test Scenarios
# ---------------------------------------------------------------------------

def test_preserve_paused_job_when_live_state_paused(mock_gcloud_env):
    """
    Scenario 1: Existing job is manually PAUSED in GCP, JSON has default/empty state.
    Expected: Update is called, but resume is NOT called. Log confirms preservation.
    """
    env = mock_gcloud_env["env"]
    env["MOCK_JOB_STATES"] = json.dumps({"fonmayang-check-rain": "PAUSED"})
    
    cfg = create_temp_config(
        mock_gcloud_env["tmp_path"],
        [
            {
                "job_name": "fonmayang-check-rain",
                "schedule": "*/20 * * * *",
                "endpoint_path": "check-rain",
            }
        ],
    )
    env["CONFIG_FILE"] = cfg

    result = subprocess.run(
        ["/bin/bash", SCRIPT_PATH],
        env=env,
        capture_output=True,
        text=True,
    )

    assert result.returncode == 0, f"Script failed: {result.stderr}"
    assert "Preserving paused state" in result.stdout
    assert "fonmayang-check-rain is currently PAUSED in GCP" in result.stdout

    invocations = get_invocations(mock_gcloud_env["log_file"])
    # Verify describe was called
    assert any("scheduler jobs describe fonmayang-check-rain" in inv for inv in invocations)
    # Verify update was called
    assert any("scheduler jobs update http fonmayang-check-rain" in inv for inv in invocations)
    # Verify resume was NOT called
    assert not any("scheduler jobs resume fonmayang-check-rain" in inv for inv in invocations)


def test_force_resume_when_live_state_paused_and_flag_set(mock_gcloud_env):
    """
    Scenario 2: Existing job is PAUSED in GCP, but JSON explicitly declares force_resume: true.
    Expected: resume IS called.
    """
    env = mock_gcloud_env["env"]
    env["MOCK_JOB_STATES"] = json.dumps({"fonmayang-check-rain": "PAUSED"})
    
    cfg = create_temp_config(
        mock_gcloud_env["tmp_path"],
        [
            {
                "job_name": "fonmayang-check-rain",
                "schedule": "*/20 * * * *",
                "endpoint_path": "check-rain",
                "force_resume": True,
            }
        ],
    )
    env["CONFIG_FILE"] = cfg

    result = subprocess.run(
        ["/bin/bash", SCRIPT_PATH],
        env=env,
        capture_output=True,
        text=True,
    )

    assert result.returncode == 0, f"Script failed: {result.stderr}"
    assert "Force resuming job" in result.stdout

    invocations = get_invocations(mock_gcloud_env["log_file"])
    assert any("scheduler jobs resume fonmayang-check-rain" in inv for inv in invocations)


def test_resume_when_live_state_paused_and_state_active(mock_gcloud_env):
    """
    Scenario 3: Existing job is PAUSED in GCP, but JSON explicitly declares state: ACTIVE.
    Expected: resume IS called.
    """
    env = mock_gcloud_env["env"]
    env["MOCK_JOB_STATES"] = json.dumps({"fonmayang-fetch-radar": "PAUSED"})
    
    cfg = create_temp_config(
        mock_gcloud_env["tmp_path"],
        [
            {
                "job_name": "fonmayang-fetch-radar",
                "schedule": "10 * * * *",
                "endpoint_path": "fetch-tmd-radar",
                "state": "ACTIVE",
            }
        ],
    )
    env["CONFIG_FILE"] = cfg

    result = subprocess.run(
        ["/bin/bash", SCRIPT_PATH],
        env=env,
        capture_output=True,
        text=True,
    )

    assert result.returncode == 0, f"Script failed: {result.stderr}"

    invocations = get_invocations(mock_gcloud_env["log_file"])
    assert any("scheduler jobs resume fonmayang-fetch-radar" in inv for inv in invocations)


def test_job_explicitly_configured_paused(mock_gcloud_env):
    """
    Scenario 4: Job is configured with state: PAUSED in JSON.
    Expected: pause IS called.
    """
    env = mock_gcloud_env["env"]
    env["MOCK_JOB_STATES"] = json.dumps({"fonmayang-disasters-freq": "ENABLED"})
    
    cfg = create_temp_config(
        mock_gcloud_env["tmp_path"],
        [
            {
                "job_name": "fonmayang-disasters-freq",
                "schedule": "*/5 * * * *",
                "endpoint_path": "check-disasters-frequent",
                "state": "PAUSED",
            }
        ],
    )
    env["CONFIG_FILE"] = cfg

    result = subprocess.run(
        ["/bin/bash", SCRIPT_PATH],
        env=env,
        capture_output=True,
        text=True,
    )

    assert result.returncode == 0, f"Script failed: {result.stderr}"
    assert "Pausing job fonmayang-disasters-freq" in result.stdout

    invocations = get_invocations(mock_gcloud_env["log_file"])
    assert any("scheduler jobs pause fonmayang-disasters-freq" in inv for inv in invocations)


def test_pause_does_not_crash_when_already_paused(mock_gcloud_env):
    """
    Scenario 5: Job is configured with state: PAUSED, and gcloud pause returns exit 1 (already paused).
    Expected: Script handles with || true, does NOT crash under set -eo pipefail.
    """
    env = mock_gcloud_env["env"]
    env["MOCK_JOB_STATES"] = json.dumps({"fonmayang-disasters-freq": "PAUSED"})
    env["MOCK_PAUSE_ALREADY_PAUSED"] = "true"
    
    cfg = create_temp_config(
        mock_gcloud_env["tmp_path"],
        [
            {
                "job_name": "fonmayang-disasters-freq",
                "schedule": "*/5 * * * *",
                "endpoint_path": "check-disasters-frequent",
                "state": "PAUSED",
            }
        ],
    )
    env["CONFIG_FILE"] = cfg

    result = subprocess.run(
        ["/bin/bash", SCRIPT_PATH],
        env=env,
        capture_output=True,
        text=True,
    )

    assert result.returncode == 0, f"Script crashed on already paused job: {result.stderr}"


def test_new_job_defaults_to_active(mock_gcloud_env):
    """
    Scenario 6: New job not existing in GCP (describe returns empty / code 1).
    Expected: create http is called, and resume is called to activate it.
    """
    env = mock_gcloud_env["env"]
    env["MOCK_JOB_STATES"] = json.dumps({})  # Not in GCP
    
    cfg = create_temp_config(
        mock_gcloud_env["tmp_path"],
        [
            {
                "job_name": "fonmayang-new-job",
                "schedule": "0 0 * * *",
                "endpoint_path": "new-job",
            }
        ],
    )
    env["CONFIG_FILE"] = cfg

    result = subprocess.run(
        ["/bin/bash", SCRIPT_PATH],
        env=env,
        capture_output=True,
        text=True,
    )

    assert result.returncode == 0, f"Script failed: {result.stderr}"
    assert "Creating new job" in result.stdout

    invocations = get_invocations(mock_gcloud_env["log_file"])
    assert any("scheduler jobs create http fonmayang-new-job" in inv for inv in invocations)
    assert any("scheduler jobs resume fonmayang-new-job" in inv for inv in invocations)


def test_python3_parser_fallback_parity(mock_gcloud_env):
    """
    Scenario 7: When jq is unavailable, python3 fallback parser runs and behaves with identical parity.
    """
    env = mock_gcloud_env["env"]
    env["MOCK_JOB_STATES"] = json.dumps({"job-paused": "PAUSED", "job-force": "PAUSED"})
    env["FORCE_PYTHON_PARSER"] = "true"
    
    cfg = create_temp_config(
        mock_gcloud_env["tmp_path"],
        [
            {
                "job_name": "job-paused",
                "schedule": "*/5 * * * *",
                "endpoint_path": "paused",
            },
            {
                "job_name": "job-force",
                "schedule": "*/5 * * * *",
                "endpoint_path": "force",
                "force_resume": True,
            },
        ],
    )
    env["CONFIG_FILE"] = cfg

    result = subprocess.run(
        ["/bin/bash", SCRIPT_PATH],
        env=env,
        capture_output=True,
        text=True,
    )

    assert result.returncode == 0, f"Python3 fallback failed: {result.stderr}\nStdout: {result.stdout}"
    assert "Preserving paused state" in result.stdout
    assert "Force resuming job" in result.stdout

    invocations = get_invocations(mock_gcloud_env["log_file"])
    assert not any("scheduler jobs resume job-paused" in inv for inv in invocations)
    assert any("scheduler jobs resume job-force" in inv for inv in invocations)
