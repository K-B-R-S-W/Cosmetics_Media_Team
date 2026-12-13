"""Safety checks for the Fly worker image definition.

These tests fail closed when the image build could copy a secret or when the
runtime definition has drifted from the documented on-demand contract.
"""

from __future__ import annotations

import re
import shutil
import subprocess
from pathlib import Path

import pytest

BACKEND = Path(__file__).resolve().parent.parent
DOCKERFILE = BACKEND / "Dockerfile.worker"
DOCKERIGNORE = BACKEND / ".dockerignore"
FLY_CONFIG = BACKEND.parent / "fly.worker.toml"
DOCS = BACKEND.parent / "docs" / "fly-worker-image.md"

SECRET_WORDS = ("TOKEN", "KEY", "SECRET", "PASSWORD", "CREDENTIAL")


def _rules() -> list[str]:
    return [
        line.strip()
        for line in DOCKERIGNORE.read_text(encoding="utf-8").splitlines()
        if line.strip() and not line.strip().startswith("#")
    ]


def _directives(name: str) -> list[str]:
    lines = []
    for line in DOCKERFILE.read_text(encoding="utf-8").splitlines():
        stripped = line.strip()
        if stripped.startswith("#"):
            continue
        if stripped.upper().startswith(name.upper()):
            lines.append(stripped)
    return lines


def test_dockerignore_excludes_env_data_tests_eval_and_caches():
    rules = _rules()
    required = {
        ".env",
        # The runtime file data/text_common_words.txt must ship, so the pattern is
        # data/* plus a negation (last matching pattern wins), not data/.
        "data/*",
        "tests/",
        "eval/ground_truth/",
        "__pycache__/",
        ".pytest_cache/",
        ".ruff_cache/",
        ".coverage",
        "!data/text_common_words.txt",
    }
    missing = sorted(item for item in required if item not in rules)
    assert not missing, f".dockerignore is missing: {missing}"
    assert any(rule.startswith(".env") and "*" in rule for rule in rules), "no .env* wildcard rule"


def test_dockerfile_has_no_env_or_arg_that_carries_a_credential():
    for directive in [*_directives("ENV"), *_directives("ARG")]:
        upper = directive.upper()
        offenders = [word for word in SECRET_WORDS if word in upper]
        assert not offenders, f"{directive} looks like a credential: {offenders}"


def test_dockerfile_copy_sources_never_include_secrets_or_local_data():
    for directive in _directives("COPY"):
        lowered = directive.lower()
        for bad in (".env", "data/", "tests/", "eval/", "downloads/"):
            assert bad not in lowered, f"{directive} copies {bad}"


def test_dockerfile_bakes_the_yamnet_cache_and_runs_the_worker():
    text = DOCKERFILE.read_text(encoding="utf-8")
    assert "python:3.11" in text
    assert "requirements.lock" in text
    assert "ffmpeg" in text
    assert "TFHUB_CACHE_DIR" in text
    assert "hub.load" in text and "yamnet/1" in text
    assert re.search(r'CMD\s*\[\s*"python"\s*,\s*"-m"\s*,\s*"worker\.runner"\s*\]', text)


def test_the_commit_stamp_comes_after_every_expensive_step():
    # An ENV that changes per commit invalidates every layer below it.
    text = DOCKERFILE.read_text(encoding="utf-8")
    stamp = text.index("ENV GIT_SHA")
    for step in ("apt-get install", "requirements.lock &&", "hub.load", "fetch_face_models"):
        assert text.index(step) < stamp, step


def test_the_pip_install_retries_and_fails_loudly():
    text = DOCKERFILE.read_text(encoding="utf-8")
    assert "PIP_DEFAULT_TIMEOUT=120" in text and "PIP_RETRIES=10" in text
    assert "for attempt in 1 2 3" in text and "exit 1" in text
    assert "rm -rf /tmp/pip-cache" in text


def _pip_step() -> str:
    """The real RUN command that installs the lock file, as one shell script."""
    text = DOCKERFILE.read_text(encoding="utf-8").replace("\r\n", "\n")
    joined = text.replace("\\\n", " ")
    [step] = [
        line.removeprefix("RUN ")
        for line in joined.splitlines()
        if line.startswith("RUN ") and "-r requirements.lock" in line
    ]
    return step


@pytest.mark.skipif(shutil.which("sh") is None, reason="needs a POSIX shell")
@pytest.mark.parametrize(("failures", "attempts", "succeeds"), [(0, 1, True), (2, 3, True), (99, 3, False)])
def test_the_pip_retry_loop_run_with_a_fake_pip(tmp_path, failures, attempts, succeeds):
    # No Docker and no network: the shell logic only. The image build itself is
    # proven by the CI deploy.
    fakes = {
        "pip": f'echo x >> calls; [ "$(wc -l < calls)" -gt {failures} ]',
        "sleep": ":",
        "rm": 'echo "$@" >> removed',
    }
    for name, body in fakes.items():
        script = tmp_path / name
        script.write_text(f"#!/bin/sh\n{body}\n", encoding="utf-8", newline="\n")
        script.chmod(0o755)
    (tmp_path / "step.sh").write_text(
        f'PATH="$PWD:$PATH"\n{_pip_step()}\n', encoding="utf-8", newline="\n"
    )

    done = subprocess.run(
        [shutil.which("sh"), "step.sh"], cwd=tmp_path, capture_output=True, text=True, timeout=60
    )

    assert len((tmp_path / "calls").read_text().split()) == attempts
    assert (done.returncode == 0) is succeeds, done.stderr
    assert ("failed after 3 attempts" in done.stderr) is not succeeds
    assert (tmp_path / "removed").exists() is succeeds


def _active_lines() -> list[str]:
    return [
        line.strip()
        for line in FLY_CONFIG.read_text(encoding="utf-8").splitlines()
        if line.strip() and not line.strip().startswith("#")
    ]


def test_fly_config_keeps_the_deliberate_shutdown_and_no_persistent_destroy():
    lines = _active_lines()
    text = "\n".join(lines)
    assert 'kill_signal = "SIGTERM"' in text
    assert 'kill_timeout = "60s"' in text
    assert re.search(r'\[\[restart\]\]\s*\n\s*policy\s*=\s*"no"', text)
    assert "auto_destroy = true" not in text
    assert "WORKER_IDLE_EXIT_SEC" in text and '"60"' in text
    assert "[[services]]" not in text and "[http_service]" not in text


def test_fly_config_holds_no_secret_values():
    for line in _active_lines():
        upper = line.upper()
        if any(word in upper for word in SECRET_WORDS):
            raise AssertionError(f"fly.worker.toml appears to contain a secret: {line}")


def test_docs_send_secrets_only_through_fly_secrets_set():
    text = DOCS.read_text(encoding="utf-8")
    assert "fly secrets set" in text
    assert re.search(r"never\s+put\s+secrets?\s+in\s+`?(?:backend/)?fly\.(?:worker\.)?toml", text, re.IGNORECASE)
    assert "fly deploy --remote-only" in text
    assert "fly machine update" in text and "--skip-start" in text


# --------------------------------------------------------------------------- #
# Voice vs music separation (torch + demucs): worker image only, CPU only, offline at runtime
# --------------------------------------------------------------------------- #
VOICE_REQUIREMENTS = DOCKERFILE.parent / "requirements-voice.txt"


def _voice_lines() -> list[str]:
    text = VOICE_REQUIREMENTS.read_text(encoding="utf-8")
    return [ln.strip() for ln in text.splitlines() if ln.strip() and not ln.strip().startswith("#")]


def test_voice_requirements_are_pinned_and_cpu_only():
    lines = _voice_lines()
    assert any(re.fullmatch(r"torch==\d+\.\d+\.\d+\+cpu", ln) for ln in lines), lines
    assert any(re.fullmatch(r"demucs==\d+\.\d+\.\d+", ln) for ln in lines), lines


def test_torch_stays_out_of_the_shared_requirements_and_lock():
    # deploy.sh installs the lock on another host; it must not pull ~1 GB of torch.
    for name in ("requirements.txt", "requirements.lock"):
        text = (DOCKERFILE.parent / name).read_text(encoding="utf-8").lower()
        assert "torch" not in text and "demucs" not in text, name


def test_dockerfile_installs_voice_requirements_from_the_cpu_index_under_the_lock():
    text = DOCKERFILE.read_text(encoding="utf-8").replace("\r\n", "\n").replace("\\\n", " ")
    [step] = [ln for ln in text.splitlines() if ln.startswith("RUN ") and "requirements-voice.txt" in ln]
    assert "download.pytorch.org/whl/cpu" in step, "the CPU index must be explicit"
    assert "-c requirements.lock" in step, "the lock must constrain the voice install"
    assert "for attempt in 1 2 3" in step and "exit 1" in step
    assert re.search(r"^COPY requirements-voice.txt", text, re.M)


def test_dockerfile_bakes_the_demucs_weights_then_goes_offline_before_the_stamp():
    text = DOCKERFILE.read_text(encoding="utf-8").replace("\r\n", "\n")
    assert "HF_HOME=/opt/hf_cache" in text
    bake = text.index('get_model("htdemucs")')
    offline = text.index("ENV HF_HUB_OFFLINE=1")
    stamp = text.index("ENV GIT_SHA")
    assert bake < offline < stamp, "weights are baked, then the Hub is offline, all before the commit stamp"
    assert text.index("requirements-voice.txt") < bake
