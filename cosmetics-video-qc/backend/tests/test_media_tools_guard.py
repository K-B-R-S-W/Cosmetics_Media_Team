"""RUN 12 / Step 1: a missing or broken media tool must never be a silent skip.

A skip is invisible. A Windows checkout whose conda environment ships a broken
ffmpeg removes 27 media tests from the run and still reports success. The shared
guard (tests/media_tools_guard.py) keeps the local skip but turns the same check
into a FAILURE with the binary and the exit code when CI=true or
REQUIRE_MEDIA_TOOLS=1 is set.

"Working" means `ffmpeg -version` exits 0, not that the file exists: the
0xC0000139 install exists and cannot start.
"""

from __future__ import annotations

import os
from pathlib import Path

import pytest
from dotenv import load_dotenv

from preprocessor.media_tools import check_binary
from tests.media_tools_guard import (
    media_suite_skip_reason,
    media_tools_required,
    require_binary,
    require_pymupdf,
)

TESTS = Path(__file__).resolve().parent
REPO = TESTS.parents[1]
CI_WORKFLOW = REPO.parent / ".github" / "workflows" / "ci.yml"
MEDIA_SUITES = ("test_video_quality.py", "test_audio_loudness.py", "test_qc_defect_clips.py")

# The media suites read FFMPEG_PATH/FFPROBE_PATH from backend/.env; match them so the
# real-binary test checks the same install a local run uses.
load_dotenv(TESTS.parent / ".env")


@pytest.fixture(autouse=True)
def _flags_off(monkeypatch):
    """Start every test from "no flag" so the ambient shell cannot decide the result."""
    monkeypatch.delenv("CI", raising=False)
    monkeypatch.delenv("REQUIRE_MEDIA_TOOLS", raising=False)


def _script_binary(directory: Path, exit_code: int) -> str:
    """A binary that runs and exits with `exit_code`, on either platform."""
    if os.name == "nt":
        path = directory / f"media-tool-{exit_code}.bat"
        path.write_text(f"@exit /b {exit_code}\r\n", encoding="ascii")
    else:
        path = directory / f"media-tool-{exit_code}"
        path.write_text(f"#!/bin/sh\nexit {exit_code}\n", encoding="ascii")
        path.chmod(0o755)
    return str(path)


# --- the flag ---------------------------------------------------------------


def test_the_guard_is_off_with_no_flag():
    assert media_tools_required() is False


@pytest.mark.parametrize("name", ["CI", "REQUIRE_MEDIA_TOOLS"])
@pytest.mark.parametrize("value", ["1", "true", "TRUE", "yes", "on"])
def test_a_truthy_flag_turns_the_guard_on(monkeypatch, name, value):
    monkeypatch.setenv(name, value)
    assert media_tools_required() is True


@pytest.mark.parametrize("value", ["", "0", "false", "no", "off", "  "])
def test_a_falsey_flag_keeps_the_guard_off(monkeypatch, value):
    monkeypatch.setenv("CI", value)
    monkeypatch.setenv("REQUIRE_MEDIA_TOOLS", value)
    assert media_tools_required() is False


# --- the binary check: exit code, not file existence ------------------------


def test_a_runnable_binary_passes_the_check(tmp_path):
    check = check_binary("FFMPEG_PATH", _script_binary(tmp_path, 0))
    assert check.ok is True
    assert check.returncode == 0


def test_a_binary_that_exists_but_exits_non_zero_is_not_ok(tmp_path):
    check = check_binary("FFMPEG_PATH", _script_binary(tmp_path, 3))
    assert check.ok is False
    assert check.returncode == 3
    assert "3" in check.detail


def test_a_missing_binary_is_not_ok(tmp_path):
    check = check_binary("FFMPEG_PATH", str(tmp_path / "no-such-ffmpeg"))
    assert check.ok is False
    assert check.returncode is None
    assert check.binary.endswith("no-such-ffmpeg")


def test_an_empty_binary_is_not_ok():
    check = check_binary("FFPROBE_PATH", "   ")
    assert check.ok is False
    assert check.returncode is None


# --- the guard: skip locally, fail when required ----------------------------


def test_a_broken_binary_skips_when_the_flag_is_unset(tmp_path):
    with pytest.raises(pytest.skip.Exception):
        require_binary("FFMPEG_PATH", _script_binary(tmp_path, 3))


def test_the_same_broken_binary_fails_when_the_flag_is_set(tmp_path, monkeypatch):
    monkeypatch.setenv("CI", "true")
    binary = _script_binary(tmp_path, 3)
    with pytest.raises(pytest.fail.Exception) as failure:
        require_binary("FFMPEG_PATH", binary)
    message = str(failure.value)
    assert binary in message
    assert "FFMPEG_PATH" in message
    assert "CI=true" in message


def test_require_media_tools_alone_is_enough_fail_on_a_broken_binary(tmp_path, monkeypatch):
    monkeypatch.setenv("REQUIRE_MEDIA_TOOLS", "1")
    with pytest.raises(pytest.fail.Exception):
        require_binary("FFPROBE_PATH", _script_binary(tmp_path, 3))


def test_a_working_binary_is_returned_untouched(tmp_path):
    binary = _script_binary(tmp_path, 0)
    assert require_binary("FFMPEG_PATH", binary) == binary


# --- PyMuPDF ----------------------------------------------------------------


def test_pymupdf_guard_skips_a_missing_module_locally():
    with pytest.raises(pytest.skip.Exception):
        require_pymupdf("a_module_that_is_definitely_not_installed")


def test_pymupdf_guard_fails_a_missing_module_when_required(monkeypatch):
    monkeypatch.setenv("REQUIRE_MEDIA_TOOLS", "1")
    with pytest.raises(pytest.fail.Exception) as failure:
        require_pymupdf("a_module_that_is_definitely_not_installed")
    assert "a_module_that_is_definitely_not_installed" in str(failure.value)


def test_pymupdf_passes_when_it_is_installed():
    """fitz is a dev requirement; a missing parser is already fatal elsewhere."""
    require_pymupdf()


# --- the real environment ---------------------------------------------------


def test_the_real_media_binaries_are_runnable_when_the_tools_are_required(monkeypatch):
    monkeypatch.setenv("CI", "true")
    from preprocessor.media_tools import check_media_tools

    failures = [check for check in check_media_tools() if not check.ok]
    assert not failures, "; ".join(f"{f.name}={f.binary}: {f.detail}" for f in failures)


# --- collection-time skip for modules with clip fixtures --------------------


def test_a_broken_tool_skips_the_module_locally(tmp_path):
    reason = media_suite_skip_reason((("FFMPEG_PATH", _script_binary(tmp_path, 3)),))
    assert reason is not None
    assert "FFMPEG_PATH" in reason


def test_a_broken_tool_does_not_skip_the_module_when_the_tools_are_required(tmp_path, monkeypatch):
    monkeypatch.setenv("CI", "true")
    assert media_suite_skip_reason((("FFMPEG_PATH", _script_binary(tmp_path, 3)),)) is None


def test_a_working_tool_never_skips(tmp_path):
    assert media_suite_skip_reason((("FFMPEG_PATH", _script_binary(tmp_path, 0)),)) is None


def test_the_defect_clip_module_decides_before_its_clip_fixtures_run():
    """A module-scoped fixture runs before the test body, so the check must be a marker."""
    text = (TESTS / "test_qc_defect_clips.py").read_text(encoding="utf-8")
    assert "media_suite_skip_reason" in text
    assert "pytestmark" in text


# --- regression guards ------------------------------------------------------


@pytest.mark.parametrize("name", MEDIA_SUITES)
def test_the_media_suites_use_the_shared_guard(name):
    """A local pytest.skip on "ffmpeg is not available" is the bug this run closes."""
    text = (TESTS / name).read_text(encoding="utf-8")
    assert "require_binary" in text
    assert "ffmpeg is not available" not in text
    assert "ffprobe is not available" not in text


def test_ci_verifies_the_media_binaries_and_sets_the_flag():
    text = CI_WORKFLOW.read_text(encoding="utf-8")
    assert "ffmpeg -version" in text
    assert "ffprobe -version" in text
    assert 'CI: "true"' in text
