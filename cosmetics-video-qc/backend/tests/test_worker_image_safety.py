"""Safety checks for the Fly worker image definition.

These tests fail closed when the image build could copy a secret or when the
runtime definition has drifted from the documented on-demand contract.
"""

from __future__ import annotations

import re
from pathlib import Path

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
