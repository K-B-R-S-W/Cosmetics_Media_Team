"""Part A (P3.2): Gemini Files API video input layer.

All Gemini calls are mocked; no network is used.
"""

from __future__ import annotations

import json
from unittest.mock import MagicMock, patch

import pytest
from google.genai import types

from agents.base import (
    GeminiVideoError,
    call_gemini,
    delete_video,
    resolve_video_fps,
    upload_video,
    video_part,
)
from worker.job_claim import JobCancelled
from worker.orchestrator import AnalysisOrchestrator, JobContext


def _file(name: str, state: types.FileState, uri: str = "https://example/files/abc") -> types.File:
    return types.File(name=name, state=state, uri=uri, mime_type="video/mp4")


def _video_file(tmp_path):
    path = tmp_path / "clip.mp4"
    path.write_bytes(b"\x00\x00\x00\x18ftypmp42")
    return path


def _pool():
    pool = MagicMock()
    pool.get_key.return_value = "test-key"
    return pool


def test_upload_video_waits_until_active(tmp_path):
    path = _video_file(tmp_path)
    with patch("agents.base.genai.Client") as client_cls, \
         patch("agents.base.GEMINI_KEY", _pool()), \
         patch("agents.base.time.sleep"):
        client = client_cls.return_value
        client.files.upload.return_value = _file("files/abc", types.FileState.PROCESSING)
        client.files.get.side_effect = [
            _file("files/abc", types.FileState.PROCESSING),
            _file("files/abc", types.FileState.ACTIVE),
        ]

        ref = upload_video(str(path))

    assert ref.state == types.FileState.ACTIVE
    assert client.files.get.call_count == 2


def test_upload_video_raises_when_gemini_reports_failed(tmp_path):
    path = _video_file(tmp_path)
    with patch("agents.base.genai.Client") as client_cls, \
         patch("agents.base.GEMINI_KEY", _pool()):
        client = client_cls.return_value
        client.files.upload.return_value = _file("files/abc", types.FileState.FAILED)

        with pytest.raises(GeminiVideoError, match="FAILED"):
            upload_video(str(path))


def test_upload_video_times_out(tmp_path):
    path = _video_file(tmp_path)
    with patch("agents.base.genai.Client") as client_cls, \
         patch("agents.base.GEMINI_KEY", _pool()), \
         patch("agents.base.time.sleep"), \
         patch("agents.base.time.monotonic", side_effect=[0.0, 1.0, 10_000.0]):
        client = client_cls.return_value
        client.files.upload.return_value = _file("files/abc", types.FileState.PROCESSING)
        client.files.get.return_value = _file("files/abc", types.FileState.PROCESSING)

        with pytest.raises(GeminiVideoError, match="Timed out"):
            upload_video(str(path))


def test_delete_video_calls_files_delete():
    ref = _file("files/abc", types.FileState.ACTIVE)
    with patch("agents.base.genai.Client") as client_cls, \
         patch("agents.base.GEMINI_KEY", _pool()):
        assert delete_video(ref) is True
    client_cls.return_value.files.delete.assert_called_once_with(name="files/abc")


def test_delete_video_never_raises():
    ref = _file("files/abc", types.FileState.ACTIVE)
    with patch("agents.base.genai.Client") as client_cls, \
         patch("agents.base.GEMINI_KEY", _pool()):
        client_cls.return_value.files.delete.side_effect = RuntimeError("boom")
        assert delete_video(ref) is False


def test_video_part_carries_fps_when_configured(monkeypatch):
    monkeypatch.setenv("GEMINI_VIDEO_FPS", "8")
    part = video_part(_file("files/abc", types.FileState.ACTIVE))
    assert isinstance(part, types.Part)
    assert part.file_data.file_uri == "https://example/files/abc"
    assert part.video_metadata.fps == 8


def test_video_part_uses_default_sampling_when_fps_unset(monkeypatch):
    monkeypatch.delenv("GEMINI_VIDEO_FPS", raising=False)
    part = video_part(_file("files/abc", types.FileState.ACTIVE))
    assert part.video_metadata is None


def test_video_fps_above_24_is_rejected(monkeypatch):
    monkeypatch.setenv("GEMINI_VIDEO_FPS", "30")
    with pytest.raises(ValueError, match="<= 24"):
        resolve_video_fps()


def test_video_fps_unset_means_default_sampling(monkeypatch):
    monkeypatch.delenv("GEMINI_VIDEO_FPS", raising=False)
    assert resolve_video_fps() is None


def test_call_gemini_puts_the_video_first(monkeypatch):
    monkeypatch.delenv("GEMINI_VIDEO_FPS", raising=False)
    part = video_part(_file("files/abc", types.FileState.ACTIVE))
    with patch("agents.base.genai.Client") as client_cls, \
         patch("agents.base.GEMINI_KEY", _pool()):
        client = client_cls.return_value
        response = MagicMock()
        response.text = json.dumps({"ok": True})
        client.models.generate_content.return_value = response

        call_gemini("prompt", images=["image-1"], video=part)

    contents = client.models.generate_content.call_args.kwargs["contents"]
    assert contents[0] is part
    assert contents[1] == "prompt"
    assert contents[2] == "image-1"


def test_call_gemini_without_video_keeps_prompt_first():
    with patch("agents.base.genai.Client") as client_cls, \
         patch("agents.base.GEMINI_KEY", _pool()):
        client = client_cls.return_value
        response = MagicMock()
        response.text = json.dumps({"ok": True})
        client.models.generate_content.return_value = response

        call_gemini("prompt", images=["image-1"])

    contents = client.models.generate_content.call_args.kwargs["contents"]
    assert contents == ["prompt", "image-1"]


def _ctx() -> JobContext:
    return JobContext(
        job_id="job-1",
        video_id="video-1",
        video_path="video.mp4",
        target_platforms=["tiktok"],
    )


def test_upload_failure_adds_degraded_warning_and_keeps_keyframe_path():
    artifacts = {"warnings": []}
    ctx = _ctx()
    with patch("worker.orchestrator.upload_video", side_effect=GeminiVideoError("upload boom")):
        AnalysisOrchestrator()._prepare_video(ctx, artifacts)

    assert ctx.video_ref is None
    assert artifacts["warnings"][0]["warning_type"] == "degraded_snapshots_only"
    assert artifacts["warnings"][0]["stage"] == "video_upload"


@pytest.mark.parametrize("error", [RuntimeError("stage boom"), JobCancelled("cancelled")])
def test_process_job_deletes_the_uploaded_video_on_failure_and_cancel(error):
    orchestrator = AnalysisOrchestrator()
    ctx = _ctx()
    ref = _file("files/abc", types.FileState.ACTIVE)
    with patch.object(orchestrator, "_process_job_inner", side_effect=error), \
         patch("worker.orchestrator.delete_video") as delete_mock:
        ctx.video_ref = ref
        with pytest.raises(type(error)):
            orchestrator.process_job(ctx)

    delete_mock.assert_called_once_with(ref)
    assert ctx.video_ref is None


def test_process_job_deletes_the_uploaded_video_on_success():
    orchestrator = AnalysisOrchestrator()
    ctx = _ctx()
    ref = _file("files/abc", types.FileState.ACTIVE)
    with patch.object(orchestrator, "_process_job_inner", return_value={"status": "completed"}), \
         patch("worker.orchestrator.delete_video") as delete_mock:
        ctx.video_ref = ref
        result = orchestrator.process_job(ctx)

    assert result["status"] == "completed"
    delete_mock.assert_called_once_with(ref)


def test_upload_video_sends_an_open_file_so_apostrophes_and_emoji_in_the_name_work(tmp_path):
    # The SDK puts a *path's* file name into an HTTP header, which broke names such as
    # "POV- It's December ❄️😂Cold.mp4" (UnicodeEncodeError: 'ascii'). An open file is safe.
    path = tmp_path / "92e93584_POV- It\u2019s December \u2744\ufe0f\U0001F602Cold.mp4"
    path.write_bytes(b"\x00\x00\x00\x18ftypmp42")
    with patch("agents.base.genai.Client") as client_cls, \
         patch("agents.base.GEMINI_KEY", _pool()), \
         patch("agents.base.time.sleep"):
        client = client_cls.return_value
        client.files.upload.return_value = _file("files/abc", types.FileState.ACTIVE)

        upload_video(str(path))

    sent = client.files.upload.call_args.kwargs["file"]
    assert not isinstance(sent, (str, bytes)) and hasattr(sent, "read")
