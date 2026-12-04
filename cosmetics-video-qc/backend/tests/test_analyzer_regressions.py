from __future__ import annotations

import errno
import inspect
import logging
import threading
import time
from pathlib import Path

import pytest
from PIL import Image

from agents.base import GeminiStallError, QuotaExhausted
from export import export_pdf
from preprocessor import ocr_facts, qc_checks
from preprocessor.ocr_facts import (
    OcrBudgetExceeded,
    OcrCallTimeout,
    OcrFactsTask,
    OcrInvalidShape,
    _read_sheet,
    build_contact_sheet,
    extract_ocr_facts,
    remap_cell_box,
    select_frames,
)
from worker import orchestrator, runner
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


def test_ocr_one_stall_splits_to_two_pairs_and_is_measured_in_three_calls(monkeypatch, tmp_path):
    frames = [_make_frame(tmp_path, i) for i in range(4)]
    _wire_ocr(monkeypatch, frames)
    calls = {"n": 0}

    def flaky_sheet(_sheet, placements, *_a, **_k):
        calls["n"] += 1
        if calls["n"] == 1:
            raise OcrCallTimeout("the sheet with frames [0, 1, 2, 3] did not answer within 90 s")
        return _sheet_facts(placements, "t")

    monkeypatch.setattr(ocr_facts, "_read_sheet", flaky_sheet)
    result = extract_ocr_facts(_dummy_video(tmp_path), model="gemini-3.1-pro-preview")

    assert calls["n"] == 3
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
    assert "[0, 1]" in msg
    assert "did not answer" in msg


def test_ocr_4frame_timeout_splits_into_two_2frame_calls_with_attribution(monkeypatch, tmp_path):
    frames = [_make_frame(tmp_path, i) for i in range(4)]
    _wire_ocr(monkeypatch, frames)
    monkeypatch.setattr(ocr_facts, "OCR_PARALLEL", 1, raising=False)
    seen_sizes: list[int] = []

    def fake_sheet(_sheet, placements, *_a, **_k):
        seen_sizes.append(len(placements))
        if len(placements) == 4:
            raise OcrCallTimeout("4-frame sheet stalled")
        return _sheet_facts(placements, "ok")

    monkeypatch.setattr(ocr_facts, "_read_sheet", fake_sheet)
    result = extract_ocr_facts(_dummy_video(tmp_path), model="gemini-3.1-pro-preview")

    assert result["status"] == "measured"
    assert result["frames_read"] == 4
    assert seen_sizes == [4, 2, 2]
    assert len(result["ocr_sheet_log"]) == 3
    assert [(t["frame_index"], t["timestamp_sec"], t["raw_text"]) for t in result["texts"]] == [
        (0, 0.0, "ok 0"),
        (1, 1.0, "ok 1"),
        (2, 2.0, "ok 2"),
        (3, 3.0, "ok 3"),
    ]


def test_ocr_one_frame_always_times_out_degraded_with_frames_failed(monkeypatch, tmp_path):
    frames = [_make_frame(tmp_path, i) for i in range(4)]
    _wire_ocr(monkeypatch, frames)
    monkeypatch.setattr(ocr_facts, "OCR_PARALLEL", 1, raising=False)

    def fake_sheet(_sheet, placements, *_a, **_k):
        ids = [p["frame_index"] for p in placements]
        if 2 in ids:
            raise OcrCallTimeout("frame 2 always stalls")
        return _sheet_facts(placements, "ok")

    monkeypatch.setattr(ocr_facts, "_read_sheet", fake_sheet)
    result = extract_ocr_facts(_dummy_video(tmp_path), model="gemini-3.1-pro-preview")

    assert result["status"] == "degraded"
    assert result["frames_read"] == 3
    assert [f["index"] for f in result["frames"]] == [0, 1, 3]
    assert result["frames_failed"] == [{"index": 2, "timestamp_sec": 2.0}]
    messages = " ".join(w.get("message", "") for w in result["warnings"])
    assert "read 3 of 4 frames" in messages
    assert "~2.0 s" in messages
    assert "time budget ran out" not in messages


def test_ocr_three_consecutive_zero_chunks_trip_breaker(monkeypatch, tmp_path):
    frames = [_make_frame(tmp_path, i) for i in range(16)]
    _wire_ocr(monkeypatch, frames)
    monkeypatch.setattr(ocr_facts, "OCR_PARALLEL", 1, raising=False)
    seen_ids: set[int] = set()

    def always_stall(_sheet, placements, *_a, **_k):
        seen_ids.update(p["frame_index"] for p in placements)
        raise OcrCallTimeout("stalled")

    monkeypatch.setattr(ocr_facts, "_read_sheet", always_stall)
    result = extract_ocr_facts(_dummy_video(tmp_path), model="gemini-3.1-pro-preview")

    assert result["status"] == "unavailable"
    assert result["frames"] == []
    assert result["warnings"]
    assert not (seen_ids & {12, 13, 14, 15})


def test_ocr_breaker_keeps_earlier_reads_after_three_zero_chunks(monkeypatch, tmp_path):
    frames = [_make_frame(tmp_path, i) for i in range(20)]
    _wire_ocr(monkeypatch, frames)
    monkeypatch.setattr(ocr_facts, "OCR_PARALLEL", 1, raising=False)
    seen_ids: set[int] = set()

    def fake_sheet(_sheet, placements, *_a, **_k):
        ids = [p["frame_index"] for p in placements]
        seen_ids.update(ids)
        if ids[0] < 4:
            return _sheet_facts(placements, "ok")
        raise OcrCallTimeout("stalled")

    monkeypatch.setattr(ocr_facts, "_read_sheet", fake_sheet)
    result = extract_ocr_facts(_dummy_video(tmp_path), model="gemini-3.1-pro-preview")

    assert result["status"] == "degraded"
    assert result["frames_read"] == 4
    assert not (seen_ids & {16, 17, 18, 19})


def test_ocr_quota_exhausted_on_sheet_3_keeps_earlier_sheets(monkeypatch, tmp_path):
    frames = [_make_frame(tmp_path, i) for i in range(12)]
    _wire_ocr(monkeypatch, frames)
    monkeypatch.setattr(ocr_facts, "OCR_PARALLEL", 1, raising=False)

    def fake_sheet(_sheet, placements, *_a, **_k):
        if placements[0]["frame_index"] >= 8:
            raise QuotaExhausted("gemini-3.1-pro-preview", 429)
        return _sheet_facts(placements, "ok")

    monkeypatch.setattr(ocr_facts, "_read_sheet", fake_sheet)
    result = extract_ocr_facts(_dummy_video(tmp_path), model="gemini-3.1-pro-preview")

    assert result["status"] == "degraded"
    assert result["frames_read"] == 8
    assert len(result["texts"]) == 8
    messages = " ".join(w.get("message", "") for w in result["warnings"])
    assert "QuotaExhausted" in messages


def test_ocr_invalid_shape_still_discards_everything(monkeypatch, tmp_path):
    frames = [_make_frame(tmp_path, i) for i in range(8)]
    _wire_ocr(monkeypatch, frames)
    monkeypatch.setattr(ocr_facts, "OCR_PARALLEL", 1, raising=False)

    def fake_sheet(_sheet, placements, *_a, **_k):
        if placements[0]["frame_index"] >= 4:
            raise OcrInvalidShape("missing box_2d")
        return _sheet_facts(placements, "ok")

    monkeypatch.setattr(ocr_facts, "_read_sheet", fake_sheet)
    result = extract_ocr_facts(_dummy_video(tmp_path), model="gemini-3.1-pro-preview")

    assert result["status"] == "unavailable"
    assert result["frames"] == []
    assert result["texts"] == []
    assert any(w.get("warning_type") == ocr_facts.INVALID_SHAPE_WARNING for w in result["warnings"])


def test_ocr_cost_cap_hit_mid_split_stops_degraded(monkeypatch, tmp_path):
    frames = [_make_frame(tmp_path, i) for i in range(4)]
    _wire_ocr(monkeypatch, frames)
    monkeypatch.setattr(ocr_facts, "OCR_PARALLEL", 1, raising=False)
    monkeypatch.setattr(ocr_facts, "OCR_MAX_COST_USD", 0.05)
    monkeypatch.setattr(ocr_facts, "estimate_cost", lambda *_a, **_k: 0.06)

    calls = {"n": 0}

    def fake_sheet(_sheet, placements, *_a, **_k):
        calls["n"] += 1
        if len(placements) == 4:
            raise OcrCallTimeout("4-frame stalled")
        return _sheet_facts(placements, "ok")

    monkeypatch.setattr(ocr_facts, "_read_sheet", fake_sheet)
    result = extract_ocr_facts(_dummy_video(tmp_path), model="gemini-3.1-pro-preview")

    assert result["status"] == "degraded"
    assert result["frames_read"] == 2
    assert calls["n"] == 2
    messages = " ".join(w.get("message", "") for w in result["warnings"])
    assert "cost cap" in messages


def test_ocr_time_budget_hit_mid_split_stops_degraded(monkeypatch, tmp_path):
    frames = [_make_frame(tmp_path, i) for i in range(4)]
    _wire_ocr(monkeypatch, frames)
    monkeypatch.setattr(ocr_facts, "OCR_PARALLEL", 1, raising=False)
    calls = {"n": 0}

    def fake_sheet(_sheet, placements, *_a, **_k):
        calls["n"] += 1
        if len(placements) == 4:
            raise OcrCallTimeout("4-frame stalled")
        if calls["n"] == 2:
            return _sheet_facts(placements, "ok")
        raise OcrBudgetExceeded("budget gone")

    monkeypatch.setattr(ocr_facts, "_read_sheet", fake_sheet)
    result = extract_ocr_facts(_dummy_video(tmp_path), model="gemini-3.1-pro-preview")

    assert result["status"] == "degraded"
    assert result["frames_read"] == 2
    messages = " ".join(w.get("message", "") for w in result["warnings"])
    assert "time budget ran out" in messages


def test_select_frames_keeps_all_within_cap_and_samples_above_cap(tmp_path):
    same_img = tmp_path / "same.jpg"
    Image.new("RGB", (32, 32), (80, 80, 80)).save(same_img)

    cerave_stills = [(round(i * 0.5, 3), same_img) for i in range(59)]
    cerave_kept = select_frames(cerave_stills, duration=29.5, max_frames=ocr_facts.OCR_MAX_FRAMES)
    assert len(cerave_kept) == 59

    new_stills = [(round(i * 0.5, 3), same_img) for i in range(86)]
    new_kept = select_frames(new_stills, duration=43.0, max_frames=ocr_facts.OCR_MAX_FRAMES)
    assert len(new_kept) == 86

    distinct_paths = []
    for i in range(260):
        p = tmp_path / f"d_{i:03d}.jpg"
        v = (i * 37) % 256
        Image.new("RGB", (16, 16), (v, v, v)).save(p)
        distinct_paths.append((round(i * 0.5, 3), p))
    sampled = select_frames(distinct_paths, duration=130.0, max_frames=200)
    assert len(sampled) == 200
    assert sampled[0]["timestamp_sec"] == 0.0
    assert sampled[-1]["timestamp_sec"] == distinct_paths[-1][0]


def test_degraded_ocr_runs_text_checks_and_verdict_incomplete_review():
    degraded_ocr = {
        "status": "degraded",
        "frames_read": 36,
        "frames_planned": 59,
        "frames": [
            {"index": 0, "timestamp_sec": 0.0, "span_sec": 1.0},
            {"index": 1, "timestamp_sec": 1.0, "span_sec": 1.0},
        ],
        "texts": [],
        "watermarks": [
            {"name": "CapCut", "box_2d": (0.02, 0.78, 0.08, 0.98), "frame_index": 0, "timestamp_sec": 0.0, "span_sec": 1.0},
            {"name": "CapCut", "box_2d": (0.02, 0.78, 0.08, 0.98), "frame_index": 1, "timestamp_sec": 1.0, "span_sec": 1.0},
        ],
    }
    config = {
        "checks": {"watermark": {"enabled": True, "severity": "recommended"}},
        "allowed_contacts": {"watermark_names": ["CapCut"]},
    }
    ctx = qc_checks._Context(video_path="clip.mp4", artifacts={"ocr": degraded_ocr}, config=config)
    issues = qc_checks.check_watermark(ctx)
    assert len(issues) == 1
    assert "CapCut" in issues[0].description

    unavailable_ctx = qc_checks._Context(
        video_path="clip.mp4",
        artifacts={"ocr": {"status": "unavailable", "frames": [], "texts": [], "watermarks": []}},
        config=config,
    )
    with pytest.raises(qc_checks.CheckUnavailable):
        qc_checks.check_watermark(unavailable_ctx)

    report = {
        "filename": "cerave.mp4",
        "artifacts": {
            "ocr": degraded_ocr,
            "audit": {"stages": {"ocr": {"status": "degraded", "seconds": 12.0}}},
            "findings": {"items": [], "checks": {"watermark": "measured"}},
            "warnings": [],
        },
    }
    sections = export_pdf.build_pdf_sections(report, status="degraded")
    result_sec = next(s for s in sections if s["kind"] == "result")
    degraded_sec = next(s for s in sections if s["kind"] == "degraded")
    assert result_sec["label"] == "Incomplete review"
    assert "On-screen text checked on 36 of 59 frames" in degraded_sec["sentence"]

    audit = orchestrator._StageAudit()
    audit.start("ocr")
    audit.finish("ocr", 10.0, True, degraded=True)
    audit_dict = audit.to_dict(warnings=[], started_at="t0", finished_at="t1")
    assert audit_dict["stages"]["ocr"]["status"] == "degraded"


def test_ocr_parallel_order_preserved_seq_identical_and_429_drops_to_sequential(
    monkeypatch, tmp_path, caplog
):
    frames = [_make_frame(tmp_path, i) for i in range(12)]
    _wire_ocr(monkeypatch, frames)

    def delayed_sheet(_sheet, placements, *_a, **_k):
        first_idx = placements[0]["frame_index"]
        time.sleep((12 - first_idx) * 0.005)
        return _sheet_facts(placements, "p")

    monkeypatch.setattr(ocr_facts, "_read_sheet", delayed_sheet)
    monkeypatch.setattr(ocr_facts, "OCR_PARALLEL", 3, raising=False)
    par_result = extract_ocr_facts(_dummy_video(tmp_path), model="gemini-3.1-pro-preview")

    monkeypatch.setattr(ocr_facts, "OCR_PARALLEL", 1, raising=False)
    seq_result = extract_ocr_facts(_dummy_video(tmp_path), model="gemini-3.1-pro-preview")

    assert [f["index"] for f in par_result["frames"]] == list(range(12))
    assert [t["raw_text"] for t in par_result["texts"]] == [t["raw_text"] for t in seq_result["texts"]]
    assert par_result["status"] == seq_result["status"] == "measured"

    # 429 drops to sequential for the rest of the job
    monkeypatch.setattr(ocr_facts, "OCR_PARALLEL", 3, raising=False)
    active = {"now": 0, "max_after_429": 0, "hit_429": False}
    lock = threading.Lock()

    def rate_limit_sheet(_sheet, placements, *_a, **_k):
        with lock:
            active["now"] += 1
            if active["hit_429"]:
                active["max_after_429"] = max(active["max_after_429"], active["now"])
        try:
            time.sleep(0.02)
            with lock:
                if not active["hit_429"]:
                    active["hit_429"] = True
                    raise RuntimeError("429 Too Many Requests")
            return _sheet_facts(placements, "rl")
        finally:
            with lock:
                active["now"] -= 1

    monkeypatch.setattr(ocr_facts, "_read_sheet", rate_limit_sheet)
    with caplog.at_level(logging.WARNING, logger="preprocessor.ocr_facts"):
        rl_result = extract_ocr_facts(_dummy_video(tmp_path), model="gemini-3.1-pro-preview")

    assert rl_result["status"] == "measured"
    assert active["hit_429"] is True
    assert active["max_after_429"] <= 1
    assert any("sequential" in rec.getMessage().lower() for rec in caplog.records)


def test_ocr_sheet_log_join_default_and_1_2_frame_sheet_geometry(monkeypatch, tmp_path):
    frames = [_make_frame(tmp_path, i) for i in range(4)]
    _wire_ocr(monkeypatch, frames)
    monkeypatch.setattr(ocr_facts, "OCR_PARALLEL", 1, raising=False)

    def fake_sheet(_sheet, placements, _p, _m, _w, _h, usage, *_a, **_k):
        if len(placements) == 4:
            raise OcrCallTimeout("stalled")
        usage["output_tokens"] = usage.get("output_tokens", 0) + 123
        return _sheet_facts(placements, "ok")

    monkeypatch.setattr(ocr_facts, "_read_sheet", fake_sheet)
    result = extract_ocr_facts(_dummy_video(tmp_path), model="gemini-3.1-pro-preview")

    log = result["ocr_sheet_log"]
    assert len(log) == 3
    assert log[0]["frames"] == [0, 1, 2, 3]
    assert log[0]["timestamps"] == [0.0, 1.0, 2.0, 3.0]
    assert log[0]["attempt"] == 1
    assert log[0]["output_tokens"] is None
    assert log[0]["outcome"] == "timeout"
    assert isinstance(log[0]["seconds"], float)
    assert log[1]["frames"] == [0, 1]
    assert log[1]["output_tokens"] == 123
    assert log[1]["outcome"] == "ok"

    join_default = inspect.signature(OcrFactsTask.join).parameters["timeout"].default
    assert join_default >= ocr_facts.OCR_TOTAL_BUDGET_SEC + ocr_facts.OCR_REQUEST_TIMEOUT_MS / 1000.0

    # 1-frame and 2-frame sheet geometry + remap_cell_box
    sheet1, placements1 = build_contact_sheet([{"path": frames[0]["path"], "frame_index": 7}])
    assert [p["cell_index"] for p in placements1] == [1]
    assert placements1[0]["frame_index"] == 7
    assert sheet1.getpixel((sheet1.width - 10, sheet1.height - 10)) == ocr_facts.GUTTER_FILL

    sheet2, placements2 = build_contact_sheet([
        {"path": frames[0]["path"], "frame_index": 4},
        {"path": frames[1]["path"], "frame_index": 5},
    ])
    assert [p["cell_index"] for p in placements2] == [1, 2]
    assert sheet2.getpixel((sheet2.width - 10, sheet2.height - 10)) == ocr_facts.GUTTER_FILL
    p2 = placements2[1]
    x0, y0, x1, y1 = p2["box"]
    sw, sh = p2["sheet_w"], p2["sheet_h"]
    mid_box = [
        round((y0 + (y1 - y0) * 0.25) / sh * 1000),
        round((x0 + (x1 - x0) * 0.25) / sw * 1000),
        round((y0 + (y1 - y0) * 0.75) / sh * 1000),
        round((x0 + (x1 - x0) * 0.75) / sw * 1000),
    ]
    remapped = remap_cell_box(mid_box, p2, 64, 64)
    assert remapped is not None
    assert remapped[0] == pytest.approx(0.25, abs=0.02)
    assert remapped[1] == pytest.approx(0.25, abs=0.02)
    assert remapped[2] == pytest.approx(0.75, abs=0.02)
    assert remapped[3] == pytest.approx(0.75, abs=0.02)
