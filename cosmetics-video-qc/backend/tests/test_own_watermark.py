from __future__ import annotations

import logging
from pathlib import Path

from preprocessor import qc_checks
from preprocessor.qc_checks import (
    build_overlays,
    check_spelling_catalog,
    check_text_cutoff,
    check_watermark,
    load_thresholds,
    run_qc_checks,
)


def _text_obs(
    raw_text: str,
    ts: float,
    *,
    box: tuple[float, float, float, float] = (0.4, 0.2, 0.5, 0.8),
    span_sec: float = 0.5,
    frame_index: int | None = None,
    clipped_by_edge: bool = False,
) -> dict:
    return {
        "raw_text": raw_text,
        "box_2d": box,
        "language": "en",
        "legibility": "clear",
        "clipped_by_edge": clipped_by_edge,
        "edge_contact": clipped_by_edge,
        "text_kind": "overlay",
        "timestamp_sec": ts,
        "span_sec": span_sec,
        "frame_index": frame_index if frame_index is not None else int(round(ts * 2)),
    }


def _make_config(
    tmp_path: Path,
    *,
    own_watermark_texts: list[str] | None = None,
) -> dict:
    brand_file = tmp_path / "brand_catalog.txt"
    brand_file.write_text("Cosmetics.lk\n", encoding="utf-8")
    term_file = tmp_path / "term_catalog.txt"
    term_file.write_text("Intimate\n", encoding="utf-8")
    return {
        "allowed_contacts": {
            "websites": ["cosmetics.lk"],
            "phones": ["0766268658"],
            "watermark_names": ["capcut", "tiktok", "inshot"],
            "own_watermark_texts": (
                ["Cosmetics.lk", "The Ultimate Beauty Mantra"]
                if own_watermark_texts is None
                else own_watermark_texts
            ),
        },
        "catalogues": {
            "brand": str(brand_file),
            "term": str(term_file),
        },
        "checks": {
            "spelling_catalog": {"enabled": True, "severity": "must_fix", "thresholds": {}},
            "text_cutoff": {"enabled": True, "severity": "must_fix", "thresholds": {"edge_fraction": 0.015}},
            "watermark": {"enabled": True, "severity": "recommended", "thresholds": {}},
        },
    }


def test_failed_frame_between_sightings_keeps_single_track():
    facts = {
        "status": "degraded",
        "frames_failed": [{"index": 6, "timestamp_sec": 3.0}],
        "texts": [
            _text_obs("Shop Now", 2.0),
            _text_obs("Shop Now", 2.5),
            _text_obs("Shop Now", 3.5),
            _text_obs("Shop Now", 4.0),
        ],
        "watermarks": [],
    }
    tracks = build_overlays(facts, "texts")
    assert len(tracks) == 1
    assert tracks[0]["first_ts"] == 2.0
    assert tracks[0]["last_ts"] == 4.0
    assert tracks[0]["frame_count"] == 4
    assert tracks[0]["persistent"] is True


def test_read_but_empty_frame_still_splits_track():
    facts = {
        "status": "measured",
        "frames_failed": [],
        "texts": [
            _text_obs("Shop Now", 2.0),
            _text_obs("Shop Now", 2.5),
            _text_obs("Shop Now", 3.5),
            _text_obs("Shop Now", 4.0),
        ],
        "watermarks": [],
    }
    tracks = build_overlays(facts, "texts")
    assert len(tracks) == 2
    assert (tracks[0]["first_ts"], tracks[0]["last_ts"]) == (2.0, 2.5)
    assert (tracks[1]["first_ts"], tracks[1]["last_ts"]) == (3.5, 4.0)


def test_no_frames_failed_key_behaves_identically():
    facts = {
        "status": "measured",
        "texts": [
            _text_obs("Shop Now", 2.0),
            _text_obs("Shop Now", 2.5),
            _text_obs("Shop Now", 3.5),
            _text_obs("Shop Now", 4.0),
        ],
        "watermarks": [],
    }
    tracks = build_overlays(facts, "texts")
    assert len(tracks) == 2
    assert (tracks[0]["first_ts"], tracks[0]["last_ts"]) == (2.0, 2.5)
    assert (tracks[1]["first_ts"], tracks[1]["last_ts"]) == (3.5, 4.0)


def test_default_thresholds_include_own_watermark_texts():
    cfg = load_thresholds()
    own = (cfg.get("allowed_contacts") or {}).get("own_watermark_texts")
    assert own == ["Cosmetics.lk", "The Ultimate Beauty Mantra"]


def test_cerave_shaped_own_watermark_is_suppressed_and_recorded(tmp_path, caplog):
    wm_box = (0.45, 0.25, 0.55, 0.75)
    facts = {
        "status": "measured",
        "texts": [
            _text_obs("Cosmetics", 6.0, box=wm_box),
            _text_obs("Cosmetics", 6.5, box=wm_box),
            _text_obs("The Ultimate Beauty", 6.0, box=wm_box),
            _text_obs("The Ultimate Beauty", 6.5, box=wm_box),
            _text_obs("Cosmetics", 11.0, box=wm_box),
            _text_obs("Cosmetics", 16.0, box=wm_box),
            _text_obs("Cosmetics", 16.5, box=wm_box),
        ],
        "watermarks": [],
    }
    cfg = _make_config(tmp_path)
    artifacts = {"ocr": facts, "preprocessor": {"duration_sec": 29.0}}
    with caplog.at_level(logging.INFO, logger="preprocessor.qc_checks"):
        res = run_qc_checks("clip.mp4", artifacts=artifacts, config=cfg)

    spelling = [c for c in res["candidates"] if c.check_id == "spelling_catalog"]
    assert spelling == []
    skipped = res.get("own_watermark_skipped")
    assert skipped is not None
    assert skipped["count"] == 7
    assert 6.0 in skipped["timestamps"]
    assert 16.5 in skipped["timestamps"]
    assert "Cosmetics" in skipped["texts"]
    assert "The Ultimate Beauty" in skipped["texts"]
    assert set(skipped["matched_lines"]) == {"Cosmetics.lk", "The Ultimate Beauty Mantra"}
    info_logs = [r.getMessage() for r in caplog.records if "own-watermark" in r.getMessage().lower()]
    assert len(info_logs) == 1


def test_own_watermark_also_excluded_from_text_cutoff(tmp_path):
    edge_box = (0.002, 0.20, 0.08, 0.80)
    facts = {
        "status": "measured",
        "texts": [
            _text_obs("Cosmetics", 2.0, box=edge_box, clipped_by_edge=True),
            _text_obs("Cosmetics", 2.5, box=edge_box, clipped_by_edge=True),
            _text_obs("Cosmetics", 8.0, box=edge_box, clipped_by_edge=True),
        ],
        "watermarks": [],
    }
    cfg = _make_config(tmp_path)
    ctx = qc_checks._Context(
        "clip.mp4",
        artifacts={"ocr": facts, "preprocessor": {"duration_sec": 29.0}},
        config=cfg,
    )
    assert check_text_cutoff(ctx) == []


def test_same_texts_at_different_positions_are_still_flagged(tmp_path):
    facts = {
        "status": "measured",
        "texts": [
            _text_obs("Cosmetcs.lk", 2.0, box=(0.1, 0.1, 0.2, 0.5)),
            _text_obs("Cosmetcs.lk", 2.5, box=(0.1, 0.1, 0.2, 0.5)),
            _text_obs("Cosmetcs.lk", 8.0, box=(0.7, 0.3, 0.8, 0.7)),
            _text_obs("Cosmetcs.lk", 8.5, box=(0.7, 0.3, 0.8, 0.7)),
        ],
        "watermarks": [],
    }
    cfg = _make_config(tmp_path)
    ctx = qc_checks._Context(
        "clip.mp4",
        artifacts={"ocr": facts, "preprocessor": {"duration_sec": 29.0}},
        config=cfg,
    )
    issues = check_spelling_catalog(ctx)
    assert len(issues) == 2


def test_only_two_sightings_at_same_position_are_still_flagged(tmp_path):
    wm_box = (0.45, 0.25, 0.55, 0.75)
    facts = {
        "status": "measured",
        "texts": [
            _text_obs("Cosmetcs.lk", 6.0, box=wm_box),
            _text_obs("Cosmetcs.lk", 6.5, box=wm_box),
        ],
        "watermarks": [],
    }
    cfg = _make_config(tmp_path)
    ctx = qc_checks._Context(
        "clip.mp4",
        artifacts={"ocr": facts, "preprocessor": {"duration_sec": 29.0}},
        config=cfg,
    )
    issues = check_spelling_catalog(ctx)
    assert len(issues) == 1
    assert issues[0].severity == "MUST_FIX"


def test_caption_cosmetic_lk_at_different_box_is_still_flagged_fix(tmp_path):
    wm_box = (0.45, 0.25, 0.55, 0.75)
    caption_box = (0.80, 0.10, 0.90, 0.90)
    facts = {
        "status": "measured",
        "texts": [
            _text_obs("Cosmetics", 2.0, box=wm_box),
            _text_obs("Cosmetics", 8.0, box=wm_box),
            _text_obs("Cosmetics", 15.0, box=wm_box),
            _text_obs("Cosmetic.lk", 10.0, box=caption_box),
            _text_obs("Cosmetic.lk", 10.5, box=caption_box),
        ],
        "watermarks": [],
    }
    cfg = _make_config(tmp_path)
    ctx = qc_checks._Context(
        "clip.mp4",
        artifacts={"ocr": facts, "preprocessor": {"duration_sec": 29.0}},
        config=cfg,
    )
    issues = check_spelling_catalog(ctx)
    assert len(issues) == 1
    assert issues[0].severity == "MUST_FIX"
    assert "Cosmetic.lk" in issues[0].description


def test_editing_app_capcut_watermark_still_reported(tmp_path):
    wm_box = (0.02, 0.78, 0.08, 0.98)
    facts = {
        "status": "measured",
        "texts": [],
        "watermarks": [
            {"name": "CapCut", "box_2d": wm_box, "timestamp_sec": 1.0, "span_sec": 1.0, "frame_index": 2},
            {"name": "CapCut", "box_2d": wm_box, "timestamp_sec": 2.0, "span_sec": 1.0, "frame_index": 4},
        ],
    }
    cfg = _make_config(tmp_path)
    ctx = qc_checks._Context(
        "clip.mp4",
        artifacts={"ocr": facts, "preprocessor": {"duration_sec": 29.0}},
        config=cfg,
    )
    issues = check_watermark(ctx)
    assert len(issues) == 1
    assert "CapCut" in issues[0].description


def test_empty_own_watermark_texts_preserves_existing_behaviour(tmp_path):
    wm_box = (0.45, 0.25, 0.55, 0.75)
    facts = {
        "status": "measured",
        "texts": [
            _text_obs("Cosmetcs.lk", 6.0, box=wm_box),
            _text_obs("Cosmetcs.lk", 6.5, box=wm_box),
            _text_obs("Intimat Beauty", 6.0, box=wm_box),
            _text_obs("Intimat Beauty", 6.5, box=wm_box),
            _text_obs("Cosmetcs.lk", 16.0, box=wm_box),
            _text_obs("Cosmetcs.lk", 16.5, box=wm_box),
        ],
        "watermarks": [],
    }
    cfg = _make_config(tmp_path, own_watermark_texts=[])
    ctx = qc_checks._Context(
        "clip.mp4",
        artifacts={"ocr": facts, "preprocessor": {"duration_sec": 29.0}},
        config=cfg,
    )
    issues = check_spelling_catalog(ctx)
    assert len(issues) == 3
