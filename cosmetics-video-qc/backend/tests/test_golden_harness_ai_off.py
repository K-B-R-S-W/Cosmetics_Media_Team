"""V1 Part 2f — the golden harness pins AI finders off and never writes settings."""

from __future__ import annotations

import inspect
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import pytest

from eval import run_golden


def test_run_pipeline_defaults_to_no_persist(tmp_path):
    video = tmp_path / "clip.mp4"
    video.write_bytes(b"not-a-real-video")
    out_json = tmp_path / "out.json"
    captured = {}

    def fake_run(command, **kwargs):
        captured["command"] = command
        Path(out_json).write_text("{}", encoding="utf-8")
        return SimpleNamespace(returncode=0, stdout="worker out", stderr="worker err")

    with patch("eval.run_golden.subprocess.run", side_effect=fake_run):
        report, log = run_golden.run_pipeline(video, out_json, "tiktok")

    assert report == {}
    command = captured["command"]
    assert "--qc-ai-findings" in command
    assert command[command.index("--qc-ai-findings") + 1] == "off"
    assert "--no-persist" in command
    log_path = out_json.with_name(out_json.stem + "__worker.log")
    assert log_path.read_text(encoding="utf-8") == "worker out\nworker err"


def test_run_pipeline_persist_omits_no_persist(tmp_path):
    video = tmp_path / "clip.mp4"
    video.write_bytes(b"not-a-real-video")
    out_json = tmp_path / "out.json"
    captured = {}

    def fake_run(command, **kwargs):
        captured["command"] = command
        Path(out_json).write_text("{}", encoding="utf-8")
        return SimpleNamespace(returncode=0, stdout="", stderr="")

    with patch("eval.run_golden.subprocess.run", side_effect=fake_run):
        run_golden.run_pipeline(video, out_json, "tiktok", persist=True)

    assert "--no-persist" not in captured["command"]


def _run_with_broken_console(persist: bool):
    args = SimpleNamespace(repeat=1, platforms="tiktok", no_frontend=True,
                           persist=persist, keep=False)
    report = {"status": "completed", "artifacts": {}}
    state = {"pipeline_done": False}

    def fake_pipeline(*_args, **_kwargs):
        state["pipeline_done"] = True
        return report, "log"

    def fake_print(*_args, **_kwargs):
        if state["pipeline_done"]:
            raise RuntimeError("console broke")

    with patch("eval.run_golden.run_pipeline", side_effect=fake_pipeline), \
         patch("eval.run_golden.cleanup_rows") as cleanup, \
         patch("builtins.print", side_effect=fake_print):
        with pytest.raises(RuntimeError):
            run_golden.run_one_video({"file": "clip.mp4"}, {}, args)
    return cleanup


def test_persist_cleanup_runs_in_finally_when_console_output_raises():
    cleanup = _run_with_broken_console(persist=True)
    cleanup.assert_called_once()


def test_default_mode_never_calls_cleanup_because_it_wrote_nothing():
    cleanup = _run_with_broken_console(persist=False)
    cleanup.assert_not_called()


def test_the_harness_never_writes_the_settings_row():
    source = inspect.getsource(run_golden)
    assert '.table("settings")' not in source
    assert "qc_ai_findings" in source
