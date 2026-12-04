from __future__ import annotations

import errno
from pathlib import Path

import pytest
from PIL import Image

from agents.base import GeminiStallError
from preprocessor import ocr_facts
from preprocessor.ocr_facts import OcrCallTimeout, _read_sheet, extract_ocr_facts
from worker import runner
from worker.runner import WorkerService, _local_video_filename

LONG_CAPTION_FILENAME = (
    "CeraVe Hydrating Foaming Oil Cleanser gently cleanses without stripping away "
    "your skin\u2019s natural moisture, leaving it feeling soft, smooth, and nourished.   "
    "Shop now  https---cosmetics.lk-products-cerave-hydrati.mp4"
)
SAMPLE_VIDEO_ID = "8c6b2d4f-1a2b-4c3d-9e8f-1234567890ab"


def _make_frame(tmp_path: Path, index: int) -> dict:
    path = tmp_path / f"still_{index:05d}.jpg"
    Image.new("RGB", (64, 64), (20 + index, 30, 40)).save(path)
    return {"path": str(path), "timestamp_sec": float(index), "span_sec": 1.0}


def _wire_ocr(monkeypatch, frames: list[dict]) -> None:
    monkeypatch.setattr(
        ocr_facts,
        "probe_media",
        lambda _p: {"width": 64, "height": 64, "duration": 60},
    )
    monkeypatch.setattr(
        ocr_facts,
        "extract_stills",
        lambda *_a, **_k: [(float(i), Path(f["path"])) for i, f in enumerate(frames)],
    )
    monkeypatch.setattr(
        ocr_facts,
        "select_frames",
        lambda stills, **_k: [
            {"path": str(p), "timestamp_sec": t, "span_sec": 1.0} for t, p in stills
        ],
    )
    monkeypatch.setattr(ocr_facts, "load_prompt", lambda: "prompt")


def _sheet_facts(placements: list[dict], label: str = "line") -> dict[int, dict]:
    return {
        p["cell_index"]: {
            "texts": [
                {
                    "raw_text": f"{label} {p['frame_index']}",
                    "box_2d": (0.1, 0.1, 0.2, 0.2),
                    "language": "en",
                    "legibility": "clear",
                    "clipped_by_edge": False,
                    "text_kind": "overlay",
                }
            ],
            "watermarks": [],
        }
        for p in placements
    }


def _dummy_video(tmp_path: Path) -> Path:
    video = tmp_path / "clip.mp4"
    video.write_bytes(b"fake-video")
    return video


def test_local_video_filename_long_caption_fits_derived_variants():
    name = _local_video_filename(SAMPLE_VIDEO_ID, LONG_CAPTION_FILENAME)
    stem = Path(name).stem
    assert len((name + ".part").encode("utf-8")) < 255
    assert len(f"{stem}_full_audio.wav".encode("utf-8")) < 255
    assert len(f"{stem}_music_sample.wav".encode("utf-8")) < 255
    assert name.endswith(".mp4")


def test_local_video_filename_multibyte_sinhala_is_valid_utf8():
    sinhala = (
        "සමේ සෞඛ්‍යය රැකගන්නා හොඳම නිෂ්පාදන " * 6
    ).strip() + ".mp4"
    name = _local_video_filename(SAMPLE_VIDEO_ID, sinhala)
    encoded = name.encode("utf-8")
    assert encoded.decode("utf-8") == name
    assert len((name + ".part").encode("utf-8")) < 255


def test_local_video_filename_short_name_stays_readable():
    assert _local_video_filename("vid123", "cerave_baby.mp4") == "vid123_cerave_baby.mp4"


@pytest.mark.parametrize(
    "hostile",
    [None, "", "../../etc/passwd", r"a/b\c.mov", "x.\x00mp4"],
)
def test_local_video_filename_hostile_inputs_have_no_separators_or_nul(hostile):
    name = _local_video_filename(SAMPLE_VIDEO_ID, hostile)
    assert "/" not in name
    assert "\\" not in name
    assert "\x00" not in name
    assert name.startswith(SAMPLE_VIDEO_ID)


def test_resolve_video_file_succeeds_with_long_name_and_strict_storage(
    monkeypatch, tmp_path
):
    monkeypatch.setenv("WORKER_DATA_DIR", str(tmp_path))

    def strict_download(_key: str, target_path: Path) -> None:
        part_name = target_path.name + ".part"
        if len(part_name.encode("utf-8")) > 255:
            raise OSError(errno.ENAMETOOLONG, "File name too long", str(target_path))
        target_path.write_bytes(b"video-bytes")

    monkeypatch.setattr(runner.storage, "download_file", strict_download)
    svc = WorkerService.__new__(WorkerService)
    row = {
        "storage_path": "uploads/long-clip.mp4",
        "filename": LONG_CAPTION_FILENAME,
    }
    resolved = svc._resolve_video_file(None, row, SAMPLE_VIDEO_ID)
    assert resolved is not None
    assert resolved.exists()
    assert resolved.read_bytes() == b"video-bytes"


def test_resolve_video_file_raises_real_cause_on_download_failure(
    monkeypatch, tmp_path
):
    monkeypatch.setenv("WORKER_DATA_DIR", str(tmp_path))

    def broken_download(_key: str, _target_path: Path) -> None:
        raise ConnectionError("R2 socket reset")

    monkeypatch.setattr(runner.storage, "download_file", broken_download)
    svc = WorkerService.__new__(WorkerService)
    row = {
        "storage_path": "uploads/clip.mp4",
        "filename": "clip.mp4",
    }
    with pytest.raises(RuntimeError) as exc_info:
        svc._resolve_video_file(None, row, SAMPLE_VIDEO_ID)

    msg = str(exc_info.value)
    assert "ConnectionError" in msg
    assert "R2 socket reset" in msg
    assert "missing locally and in cloud storage" not in msg.lower()


def test_ocr_stall_on_sheet_2_keeps_sheet_1_as_degraded(monkeypatch, tmp_path):
    frames = [_make_frame(tmp_path, i) for i in range(8)]
    _wire_ocr(monkeypatch, frames)

    def fake_sheet(_sheet, placements, *_a, **_k):
        if placements[0]["frame_index"] >= 4:
            raise OcrCallTimeout("the sheet with frames [4, 5, 6, 7] did not answer within 45 s")
        return _sheet_facts(placements, "t")

    monkeypatch.setattr(ocr_facts, "_read_sheet", fake_sheet)
    result = extract_ocr_facts(_dummy_video(tmp_path), model="gemini-3.1-pro-preview")

    assert result["status"] == "degraded"
    assert result["frames_read"] == 4
    assert len(result["texts"]) == 4
    messages = " ".join(w.get("message", "") for w in result["warnings"])
    assert "4 of 8" in messages
    assert "time budget ran out" not in messages


def test_ocr_one_stall_then_success_is_measured_in_two_calls(monkeypatch, tmp_path):
    frames = [_make_frame(tmp_path, i) for i in range(4)]
    _wire_ocr(monkeypatch, frames)
    calls = {"n": 0}

    def flaky_sheet(_sheet, placements, *_a, **_k):
        calls["n"] += 1
        if calls["n"] == 1:
            raise OcrCallTimeout("the sheet with frames [0, 1, 2, 3] did not answer within 45 s")
        return _sheet_facts(placements, "t")

    monkeypatch.setattr(ocr_facts, "_read_sheet", flaky_sheet)
    result = extract_ocr_facts(_dummy_video(tmp_path), model="gemini-3.1-pro-preview")

    assert calls["n"] == 2
    assert result["status"] == "measured"
    assert result["frames_read"] == 4
    assert len(result["texts"]) == 4


def test_ocr_stall_on_sheet_1_every_time_is_unavailable(monkeypatch, tmp_path):
    frames = [_make_frame(tmp_path, i) for i in range(4)]
    _wire_ocr(monkeypatch, frames)

    def always_stall(*_a, **_k):
        raise OcrCallTimeout("the sheet with frames [0, 1, 2, 3] did not answer within 45 s")

    monkeypatch.setattr(ocr_facts, "_read_sheet", always_stall)
    result = extract_ocr_facts(_dummy_video(tmp_path), model="gemini-3.1-pro-preview")

    assert result["status"] == "unavailable"
    assert result["frames"] == []


def test_read_sheet_translates_gemini_stall_error_to_ocr_call_timeout(monkeypatch):
    def stall(*_a, **_k):
        raise GeminiStallError("gemini-3.1-pro-preview", 45.0)

    monkeypatch.setattr(ocr_facts, "call_gemini", stall)
    sheet = Image.new("RGB", (64, 64), (0, 0, 0))
    placements = [
        {"cell_index": 1, "frame_index": 0, "box": (0, 0, 32, 32), "cell_w": 32, "cell_h": 32},
        {"cell_index": 2, "frame_index": 1, "box": (32, 0, 64, 32), "cell_w": 32, "cell_h": 32},
    ]

    with pytest.raises(OcrCallTimeout) as exc_info:
        _read_sheet(sheet, placements, "prompt", "gemini-3.1-pro-preview", 64, 64, {})

    msg = str(exc_info.value)
    assert "0" in msg
    assert "1" in msg
    assert "did not answer" in msg
