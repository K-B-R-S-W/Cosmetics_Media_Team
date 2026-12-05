from __future__ import annotations

from preprocessor import qc_checks


def _obs(
    raw_text: str,
    ts: float,
    *,
    frame: int,
    box: tuple[float, float, float, float] = (0.4, 0.2, 0.5, 0.8),
    span: float = 0.5,
    clipped: bool = False,
    legibility: str = "clear",
    kind: str = "overlay",
) -> dict:
    return {
        "raw_text": raw_text,
        "box_2d": list(box),
        "language": "si" if qc_checks.has_sinhala(raw_text) else "en",
        "legibility": legibility,
        "clipped_by_edge": clipped,
        "edge_contact": clipped,
        "text_kind": kind,
        "timestamp_sec": ts,
        "span_sec": span,
        "frame_index": frame,
    }


def _ocr(texts: list[dict]) -> dict:
    return {
        "status": "measured",
        "frames": [
            {"index": t["frame_index"], "timestamp_sec": t["timestamp_sec"], "span_sec": t["span_sec"]}
            for t in texts
        ],
        "texts": texts,
        "watermarks": [],
    }


def _run_check(check_fn, texts: list[dict], config: dict | None = None, artifacts_extra: dict | None = None):
    cfg = config or qc_checks.load_thresholds()
    artifacts = {"ocr": _ocr(texts), **(artifacts_extra or {})}
    ctx = qc_checks._Context("clip.mp4", artifacts, cfg)
    return check_fn(ctx)


def test_mixed_sinhala_line_catches_brand_misspelling_as_fix():
    texts = [
        _obs("අදම ඇණවුම් කරන්න Cosmetcs.lk", 1.0, frame=1),
        _obs("අදම ඇණවුම් කරන්න Cosmetcs.lk", 1.5, frame=2),
    ]
    issues = _run_check(qc_checks.check_spelling_catalog, texts)
    assert len(issues) == 1
    assert issues[0].severity == "MUST_FIX"
    assert issues[0].title == "Brand name misspelled"
    assert issues[0].evidence["values"]["matched_entry"] == "Cosmetics.lk"


def test_mixed_sinhala_line_allowed_phone_passes_and_unknown_is_check():
    allowed = [
        _obs("අමතන්න 077 256 1579", 1.0, frame=1),
        _obs("අමතන්න 077 256 1579", 1.5, frame=2),
    ]
    assert _run_check(qc_checks.check_contact_mismatch, allowed) == []

    unknown = [
        _obs("අමතන්න 071 999 8888", 3.0, frame=3),
        _obs("අමතන්න 071 999 8888", 3.5, frame=4),
    ]
    issues = _run_check(qc_checks.check_contact_mismatch, unknown)
    assert len(issues) == 1
    assert issues[0].severity == "RECOMMENDED"
    assert issues[0].evidence["values"]["value"] == "0719998888"


def test_pure_sinhala_never_creates_brand_or_phone_finding():
    texts = [
        _obs("සමේ පැහැපත් බව නැති කරන්න", 1.0, frame=1),
        _obs("සමේ පැහැපත් බව නැති කරන්න", 1.5, frame=2),
    ]
    assert _run_check(qc_checks.check_spelling_catalog, texts) == []
    assert _run_check(qc_checks.check_contact_mismatch, texts) == []


def test_sinhala_overlay_clipped_at_edge_triggers_text_cutoff():
    texts = [
        _obs("නැති කරන්න", 1.0, frame=1, box=(0.4, 0.96, 0.5, 1.0), clipped=True),
        _obs("නැති කරන්න", 1.5, frame=2, box=(0.4, 0.96, 0.5, 1.0), clipped=True),
    ]
    issues = _run_check(qc_checks.check_text_cutoff, texts)
    assert len(issues) == 1
    assert issues[0].check_id == "text_cutoff"
    assert issues[0].severity == "MUST_FIX"


def test_mixed_sinhala_animated_fragment_discarded_and_zwj_normalised():
    with_zwj = "නැති\u200d කරන්න Niacinamide 10%"
    without_zwj = "නැති කරන්න Niacinamide 10%"
    fragment = "රන්න iacinamide 10%"
    texts = [
        _obs(fragment, 1.0, frame=1),
        _obs(with_zwj, 1.5, frame=2),
        _obs(without_zwj, 2.0, frame=3),
    ]
    tracks = qc_checks.build_overlays(_ocr(texts), "texts")
    assert len(tracks) == 1
    assert tracks[0]["dominant_support"] == 2
    assert "Niacinamide 10%" in tracks[0]["dominant"]
    assert _run_check(qc_checks.check_spelling_catalog, texts) == []
