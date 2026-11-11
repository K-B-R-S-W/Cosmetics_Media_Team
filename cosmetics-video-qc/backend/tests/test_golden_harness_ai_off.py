"""V1 Part 2f — the golden harness pins AI finders off and never writes settings."""

from __future__ import annotations

import inspect
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from eval import run_golden


def test_run_pipeline_passes_qc_ai_findings_off_to_the_job(tmp_path):
    video = tmp_path / "clip.mp4"
    video.write_bytes(b"not-a-real-video")
    out_json = tmp_path / "out.json"
    captured = {}

    def fake_run(command, **kwargs):
        captured["command"] = command
        Path(out_json).write_text("{}", encoding="utf-8")
        return SimpleNamespace(returncode=0, stdout="", stderr="")

    with patch("eval.run_golden.subprocess.run", side_effect=fake_run):
        report, _log = run_golden.run_pipeline(video, out_json, "tiktok")

    assert report == {}
    command = captured["command"]
    assert "--qc-ai-findings" in command
    assert command[command.index("--qc-ai-findings") + 1] == "off"


def test_the_harness_never_writes_the_settings_row():
    source = inspect.getsource(run_golden)
    assert '.table("settings")' not in source
    assert "qc_ai_findings" in source
