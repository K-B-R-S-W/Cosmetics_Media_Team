"""Offline tests for scripts/ci/deploy_worker.sh.

A fake flyctl (and a fake docker for the registry-side label copy) is placed on
PATH through FLY_BIN/DOCKER_BIN. Nothing here calls Fly, Docker, the registry,
Supabase or any paid service.
"""

from __future__ import annotations

import json
import os
import re
import shlex
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

REPO = Path(__file__).resolve().parents[2]
SCRIPT = REPO / "scripts" / "ci" / "deploy_worker.sh"

SHA = "0123456789abcdef0123456789abcdef01234567"
SHORT = SHA[:12]
SECRET = "super-secret-token-value-must-never-appear"

FAKE_FLY = r"""#!/usr/bin/env python3
import json
import os
import sys
from pathlib import Path

args = sys.argv[1:]
log_path = Path(os.environ["FAKE_LOG"])
with log_path.open("a", encoding="utf-8") as handle:
    handle.write(json.dumps({"bin": "flyctl", "args": args}) + "\n")

state_path = Path(os.environ["FAKE_STATE"])


def load():
    return json.loads(state_path.read_text(encoding="utf-8"))


def save(data):
    state_path.write_text(json.dumps(data), encoding="utf-8")


def find_machine(data, machine_id):
    for machine in data["machines"]:
        if machine["id"] == machine_id:
            return machine
    return None


if not args:
    sys.exit(0)

if args[0] == "deploy":
    data = load()
    if data.get("deploy_fail"):
        sys.exit(1)
    errors = data.get("deploy_errors") or []
    if errors:
        print(errors.pop(0), file=sys.stderr)
        save(data)
        sys.exit(1)
    sys.exit(0)

if args[0] == "auth" and args[1:2] == ["docker"]:
    if os.environ.get("FAKE_AUTH_FAIL") == "1":
        sys.exit(1)
    sys.exit(0)

if args[0] == "machine" and args[1:2] == ["list"]:
    data = load()
    for machine in data["machines"]:
        sequence = data.get("state_sequence", {}).get(machine["id"])
        if sequence:
            machine["state"] = sequence.pop(0)
    save(data)
    print(json.dumps(data["machines"]))
    sys.exit(0)

if args[0] == "machine" and args[1:2] == ["update"]:
    if os.environ.get("FAKE_UPDATE_FAIL") == "1":
        sys.exit(7)
    data = load()
    sequence = data.get("update_fail_sequence") or []
    if sequence:
        outcome = sequence.pop(0)
        save(data)
        if outcome == "manifest":
            print("Error: MANIFEST_UNKNOWN: manifest unknown", file=sys.stderr)
            sys.exit(1)
        if outcome == "other":
            print("Error: some other update failure", file=sys.stderr)
            sys.exit(8)
    machine_id = args[2]
    image = None
    skip_start = False
    for index, arg in enumerate(args):
        if arg == "--image":
            image = args[index + 1]
        if arg == "--skip-start":
            skip_start = True
    if not skip_start:
        print("MISSING_SKIP_START", file=sys.stderr)
        sys.exit(9)

    data = load()
    machine = find_machine(data, machine_id)
    if machine is None:
        sys.exit(4)
    config = machine.setdefault("config", {})
    config["image"] = image
    bad = data.get("bad_field")
    if bad == "image":
        config["image"] = "registry.fly.io/test-app:wrong"
    elif bad == "services":
        config["services"] = [
            {"protocol": "tcp", "internal_port": 8080, "ports": [{"port": 80}]}
        ]
    elif bad == "restart":
        config["restart"] = {"policy": "always"}
    elif bad == "auto_destroy":
        config["auto_destroy"] = True
    machine["state"] = "stopped"
    save(data)
    sys.exit(0)

sys.exit(0)
"""

FAKE_DOCKER = r"""#!/usr/bin/env python3
import json
import os
import sys
from pathlib import Path

log_path = Path(os.environ["FAKE_LOG"])
with log_path.open("a", encoding="utf-8") as handle:
    handle.write(json.dumps({"bin": "docker", "args": sys.argv[1:]}) + "\n")
if os.environ.get("FAKE_LABEL_FAIL") == "1":
    sys.exit(1)
sys.exit(0)
"""


def _bash() -> str:
    bash = shutil.which("bash")
    if not bash:
        pytest.skip("bash is required for the deploy script tests")
    probe = subprocess.run(
        [bash, "-lc", "uname -s"], text=True, capture_output=True, check=False
    )
    if probe.stdout.strip() != "Linux":
        pytest.skip("the deploy script tests require a Linux bash (CI runs Ubuntu)")
    return bash


def _bash_path(path: Path) -> str:
    if os.name != "nt":
        return str(path)
    return subprocess.check_output(
        ["wsl.exe", "-e", "wslpath", "-a", str(path)],
        text=True,
    ).strip()


def _write_executable(path: Path, text: str) -> None:
    path.write_text(text, encoding="utf-8", newline="\n")
    try:
        path.chmod(0o755)
    except OSError:
        pass


def _machine(
    machine_id: str = "m-1",
    *,
    group: str = "worker",
    state: str = "stopped",
    image: str = "registry.fly.io/test-app:old",
    restart: str = "no",
    auto_destroy: bool = False,
    services: list | None = None,
) -> dict:
    return {
        "id": machine_id,
        "state": state,
        "config": {
            "image": image,
            "metadata": {"fly_process_group": group},
            "restart": {"policy": restart},
            "auto_destroy": auto_destroy,
            "services": services or [],
        },
    }


def _run(
    tmp_path: Path,
    *,
    machines: list[dict],
    state_sequence: dict[str, list[str]] | None = None,
    bad_field: str | None = None,
    deploy_fail: bool = False,
    update_fail_sequence: list[str] | None = None,
    deploy_errors: list[str] | None = None,
    fast_sleep: bool = False,
    args: list[str] | None = None,
    env_extra: dict[str, str] | None = None,
) -> tuple[subprocess.CompletedProcess[str], list[dict], str]:
    fly = tmp_path / "flyctl"
    docker = tmp_path / "docker"
    state_file = tmp_path / "state.json"
    log_file = tmp_path / "calls.jsonl"
    summary = tmp_path / "summary.md"

    _write_executable(fly, FAKE_FLY)
    _write_executable(docker, FAKE_DOCKER)
    if fast_sleep:
        bin_dir = tmp_path / "bin"
        bin_dir.mkdir()
        _write_executable(bin_dir / "sleep", "#!/usr/bin/env bash\nexit 0\n")
    state_file.write_text(
        json.dumps(
            {
                "machines": machines,
                "state_sequence": state_sequence or {},
                "bad_field": bad_field,
                "deploy_fail": deploy_fail,
                "update_fail_sequence": update_fail_sequence or [],
                "deploy_errors": deploy_errors or [],
            }
        ),
        encoding="utf-8",
    )
    log_file.write_text("", encoding="utf-8")
    summary.write_text("", encoding="utf-8")

    env = os.environ.copy()
    overrides = {
        "PATH": "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
        "HOME": "/tmp",
        "FAKE_LOG": _bash_path(log_file),
        "FAKE_STATE": _bash_path(state_file),
        "FLY_BIN": _bash_path(fly),
        "DOCKER_BIN": _bash_path(docker),
        "FLY_APP": "test-app",
        "GIT_SHA": SHA,
        "DEPLOY_POLL_SEC": "1",
        "DEPLOY_WAIT_SEC": "3",
        "FLY_API_TOKEN": SECRET,
        "GITHUB_STEP_SUMMARY": _bash_path(summary),
    }
    if fast_sleep:
        overrides["PATH"] = f"{_bash_path(bin_dir)}:{overrides['PATH']}"
    if env_extra:
        overrides.update(env_extra)

    # WSL's bash.exe does not forward arbitrary Windows environment variables,
    # so export them inside the Linux shell before exec'ing the script.
    preamble = " ".join(
        f"export {key}={shlex.quote(value)};" for key, value in overrides.items()
    )
    argv = [_bash_path(SCRIPT), *(args or [])]
    command = " ".join(shlex.quote(part) for part in argv)
    result = subprocess.run(
        [_bash(), "-c", f"{preamble} exec {command}"],
        env=env,
        text=True,
        capture_output=True,
        timeout=120,
        check=False,
    )
    calls = [
        json.loads(line)
        for line in log_file.read_text(encoding="utf-8").splitlines()
        if line.strip()
    ]
    return result, calls, summary.read_text(encoding="utf-8")


def _update_calls(calls: list[dict]) -> list[dict]:
    return [call for call in calls if call["args"][:2] == ["machine", "update"]]


def _label_calls(calls: list[dict]) -> list[dict]:
    return [
        call
        for call in calls
        if (call["bin"] == "flyctl" and call["args"][:2] == ["auth", "docker"])
        or call["bin"] == "docker"
    ]


def test_stopped_machine_builds_updates_and_verifies(tmp_path):
    result, calls, summary = _run(tmp_path, machines=[_machine()])

    assert result.returncode == 0, result.stdout + result.stderr
    assert "VERIFY OK" in result.stdout

    deploy = [call for call in calls if call["args"][0] == "deploy"]
    assert len(deploy) == 1
    deploy_args = deploy[0]["args"]
    assert "--remote-only" in deploy_args
    assert "--build-only" in deploy_args
    assert "--push" in deploy_args
    assert deploy_args[deploy_args.index("--image-label") + 1] == f"sha-{SHORT}"
    assert deploy_args[deploy_args.index("--build-arg") + 1] == f"GIT_SHA={SHA}"
    assert deploy_args[deploy_args.index("--config") + 1] == "fly.toml"

    docker = [call for call in calls if call["bin"] == "docker"]
    assert len(docker) == 1
    assert docker[0]["args"][:2] == ["buildx", "imagetools"]
    assert "--prefer-index=false" in docker[0]["args"]
    assert "registry.fly.io/test-app:worker" in docker[0]["args"]

    updates = _update_calls(calls)
    assert len(updates) == 1
    update_args = updates[0]["args"]
    assert update_args[2] == "m-1"
    assert update_args[update_args.index("--image") + 1] == (
        f"registry.fly.io/test-app:sha-{SHORT}"
    )
    assert "--skip-start" in update_args
    assert "--yes" in update_args
    assert "--config" not in update_args

    assert f"registry.fly.io/test-app:sha-{SHORT}" in summary
    assert "registry.fly.io/test-app:old" in summary
    assert "m-1" in summary
    assert "machine update m-1" in summary
    assert "worker label now points to" in result.stdout
    assert "worker label now points to" in summary


def test_started_machine_waits_for_stop_then_updates(tmp_path):
    result, calls, _ = _run(
        tmp_path,
        machines=[_machine(state="started")],
        state_sequence={"m-1": ["started", "stopped"]},
    )

    assert result.returncode == 0, result.stdout + result.stderr
    assert "waiting 1s" in result.stdout
    lists = [call for call in calls if call["args"][:2] == ["machine", "list"]]
    assert len(lists) >= 2
    assert len(_update_calls(calls)) == 1


def test_started_forever_times_out_without_updating_or_force_stopping(tmp_path):
    result, calls, _ = _run(
        tmp_path,
        machines=[_machine(state="started")],
        env_extra={"DEPLOY_WAIT_SEC": "1"},
    )

    assert result.returncode != 0
    assert "timed out" in (result.stdout + result.stderr).lower()
    assert _update_calls(calls) == []
    assert not [call for call in calls if call["args"][:2] == ["machine", "stop"]]


def test_two_worker_machines_fail_loudly(tmp_path):
    result, calls, _ = _run(
        tmp_path,
        machines=[_machine("m-1"), _machine("m-2")],
    )

    assert result.returncode == 3
    text = result.stdout + result.stderr
    assert 'process group "worker"' in text
    assert "found 2" in text
    assert _update_calls(calls) == []


def test_zero_worker_machines_fail_loudly(tmp_path):
    result, calls, _ = _run(tmp_path, machines=[])

    assert result.returncode == 3
    assert "found 0" in (result.stdout + result.stderr)
    assert _update_calls(calls) == []


@pytest.mark.parametrize(
    ("bad_field", "needle"),
    [
        ("image", "image"),
        ("services", "services"),
        ("restart", "restart"),
        ("auto_destroy", "auto_destroy"),
    ],
)
def test_verification_mismatch_fails_and_prints_the_diff(tmp_path, bad_field, needle):
    result, calls, _ = _run(
        tmp_path,
        machines=[_machine()],
        bad_field=bad_field,
    )

    assert result.returncode == 5
    text = result.stdout + result.stderr
    assert "VERIFY FAILED" in text
    assert needle in text
    assert len(_update_calls(calls)) == 1
    assert _label_calls(calls) == []


def test_image_tag_path_skips_build_and_updates_that_tag(tmp_path):
    result, calls, summary = _run(
        tmp_path,
        machines=[_machine()],
        args=["--image-tag", "deployment-01M7A8R7HRBJYND071JTF5S1PC"],
    )

    assert result.returncode == 0, result.stdout + result.stderr
    assert not [call for call in calls if call["args"][0] == "deploy"]
    assert not [call for call in calls if call["args"][0] == "auth"]
    assert not [call for call in calls if call["bin"] == "docker"]

    updates = _update_calls(calls)
    assert len(updates) == 1
    update_args = updates[0]["args"]
    assert update_args[update_args.index("--image") + 1] == (
        "registry.fly.io/test-app:deployment-01M7A8R7HRBJYND071JTF5S1PC"
    )
    assert "deployment-01M7A8R7HRBJYND071JTF5S1PC" in summary
    assert "skipped (image_tag rollback)" in summary


@pytest.mark.parametrize(
    "failure_env",
    [
        {"FAKE_AUTH_FAIL": "1"},
        {"FAKE_LABEL_FAIL": "1"},
    ],
    ids=["auth-docker", "imagetools"],
)
def test_label_step_failure_is_a_warning_only(tmp_path, failure_env):
    result, calls, summary = _run(
        tmp_path,
        machines=[_machine()],
        env_extra=failure_env,
    )

    assert result.returncode == 0, result.stdout + result.stderr
    text = result.stdout + result.stderr
    assert "WARNING:" in text
    assert "worker label was NOT moved" in text
    assert f"the machine runs sha-{SHORT}" in text
    assert "sha tag is the source of truth" in text
    assert "worker label was NOT moved" in summary
    assert f"the machine runs sha-{SHORT}" in summary
    assert "sha tag is the source of truth" in summary
    assert len(_update_calls(calls)) == 1
    assert "VERIFY OK" in result.stdout


def test_machine_update_and_verification_happen_before_the_label_step(tmp_path):
    result, calls, _ = _run(tmp_path, machines=[_machine()])

    assert result.returncode == 0, result.stdout + result.stderr
    update_indices = [
        index
        for index, call in enumerate(calls)
        if call["args"][:2] == ["machine", "update"]
    ]
    label_indices = [
        index
        for index, call in enumerate(calls)
        if (call["bin"] == "flyctl" and call["args"][:2] == ["auth", "docker"])
        or call["bin"] == "docker"
    ]
    assert len(update_indices) == 1
    assert label_indices
    assert update_indices[0] < min(label_indices)

    verify_list_indices = [
        index
        for index, call in enumerate(calls)
        if call["args"][:2] == ["machine", "list"] and index > update_indices[0]
    ]
    assert verify_list_indices
    assert min(verify_list_indices) < min(label_indices)
    assert result.stdout.index("VERIFY OK") < result.stdout.index(
        "worker label now points to"
    )


def test_update_failure_never_calls_the_label_step(tmp_path):
    result, calls, _ = _run(
        tmp_path,
        machines=[_machine()],
        env_extra={"FAKE_UPDATE_FAIL": "1"},
    )

    assert result.returncode != 0
    assert len(_update_calls(calls)) == 1
    assert _label_calls(calls) == []
    assert "VERIFY OK" not in result.stdout


def test_dry_run_prints_label_command_after_verify_and_calls_nothing(tmp_path):
    result, calls, summary = _run(
        tmp_path,
        machines=[_machine()],
        args=["--dry-run"],
    )

    assert result.returncode == 0, result.stdout + result.stderr
    assert calls == []
    assert "DRY RUN" in result.stdout
    assert "machine update <machine-id>" in result.stdout
    assert f"registry.fly.io/test-app:sha-{SHORT}" in result.stdout
    assert "auth docker" in result.stdout
    assert "imagetools create" in result.stdout
    assert result.stdout.index("Verify:") < result.stdout.index("Worker tag:")
    assert "dry run" in summary.lower()


def test_no_secret_value_is_ever_printed_or_passed_on_the_command_line(tmp_path):
    result, calls, summary = _run(
        tmp_path,
        machines=[_machine()],
        env_extra={"FLY_API_TOKEN": SECRET},
    )

    assert result.returncode == 0, result.stdout + result.stderr
    combined = result.stdout + result.stderr + summary + json.dumps(calls)
    assert SECRET not in combined
    for call in calls:
        assert "--access-token" not in call["args"]


def test_manifest_unknown_retries_then_succeeds(tmp_path):
    result, calls, summary = _run(
        tmp_path,
        machines=[_machine()],
        update_fail_sequence=["manifest", "ok"],
        fast_sleep=True,
    )

    assert result.returncode == 0, result.stdout + result.stderr
    assert "MANIFEST_UNKNOWN" in result.stdout + result.stderr
    assert "retrying" in result.stdout
    updates = _update_calls(calls)
    assert len(updates) == 2
    assert "VERIFY OK" in result.stdout
    assert f"registry.fly.io/test-app:sha-{SHORT}" in summary
    assert "registry.fly.io/test-app:old" in summary
    assert "machine update m-1" in summary


def _manifest_update_attempts() -> int:
    """The attempt limit the script itself enforces, not a copy of it.

    RUN 5n: this test used to hardcode three attempts and silently stopped
    testing the script once RUN 5l raised the limit to five. Reading the number
    out of deploy_worker.sh means the test follows the script instead of
    drifting away from it.

    RUN 5n / Part 3: a missing guard is a hard error, never a default. Returning
    a fallback would quietly test the wrong number again, which is exactly the
    failure this helper exists to prevent. A plain ``raise`` (not ``assert``)
    also survives ``python -O``.
    """
    source = SCRIPT.read_text(encoding="utf-8")
    match = re.search(r"update_attempt\s*<\s*(\d+)", source)
    if match is None:
        raise RuntimeError(
            "deploy_worker.sh no longer contains an 'update_attempt < N' retry guard; "
            "update _manifest_update_attempts() and this test to match the new retry loop"
        )
    return int(match.group(1))


def test_the_attempt_helper_reads_the_script():
    assert _manifest_update_attempts() >= 1


def test_the_attempt_helper_raises_when_the_guard_disappears(tmp_path, monkeypatch):
    """A missing guard must fail loudly, not fall back to a guessed number.

    Returning a default is how the original three-attempt test went stale, so
    the helper raises and names the pattern it could not find.
    """
    script = tmp_path / "deploy_worker.sh"
    script.write_text("#!/usr/bin/env bash\necho 'no retry loop here'\n", encoding="utf-8")
    monkeypatch.setattr(sys.modules[__name__], "SCRIPT", script)

    with pytest.raises(RuntimeError, match="update_attempt < N"):
        _manifest_update_attempts()


def test_manifest_unknown_exhausts_every_attempt_and_fails(tmp_path):
    attempts = _manifest_update_attempts()
    result, calls, _ = _run(
        tmp_path,
        machines=[_machine()],
        update_fail_sequence=["manifest"] * attempts,
        fast_sleep=True,
    )

    assert result.returncode != 0
    text = result.stdout + result.stderr
    # Exactly the script's limit: no more, no fewer.
    assert len(_update_calls(calls)) == attempts
    assert "was NOT changed" in text
    assert "rollback:" in text
    assert "registry.fly.io/test-app:old" in text
    assert "VERIFY OK" not in result.stdout


def test_non_manifest_update_failure_does_not_retry(tmp_path):
    result, calls, _ = _run(
        tmp_path,
        machines=[_machine()],
        update_fail_sequence=["other"],
    )

    assert result.returncode != 0
    text = result.stdout + result.stderr
    assert len(_update_calls(calls)) == 1
    assert "some other update failure" in text
    assert "was NOT changed" in text
    assert "rollback:" in text
    assert "VERIFY OK" not in result.stdout


NETWORK = "ReadTimeoutError: HTTPSConnectionPool(host='files.pythonhosted.org', port=443): Read timed out."


def _builds(calls: list[dict]) -> int:
    return len([call for call in calls if call["args"][:1] == ["deploy"]])


def test_a_build_that_hits_a_network_error_is_retried_once(tmp_path):
    result, calls, _ = _run(tmp_path, machines=[_machine()], deploy_errors=[NETWORK])

    assert result.returncode == 0, result.stdout + result.stderr
    assert _builds(calls) == 2
    assert NETWORK in result.stdout, "the first error stays visible"
    assert "retrying once" in result.stdout


def test_a_second_network_error_fails_and_changes_nothing(tmp_path):
    result, calls, _ = _run(tmp_path, machines=[_machine()], deploy_errors=[NETWORK, NETWORK, ""])

    assert result.returncode != 0
    assert _builds(calls) == 2
    assert not _update_calls(calls)


def test_another_build_error_is_not_retried(tmp_path):
    error = "ERROR: No matching distribution found for tensorflow==9.9.9"
    result, calls, _ = _run(tmp_path, machines=[_machine()], deploy_errors=[error])

    assert result.returncode != 0
    assert _builds(calls) == 1
    assert error in result.stdout
    assert not _update_calls(calls)
