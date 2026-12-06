from __future__ import annotations

from unittest.mock import patch

from export import export_pdf
from preprocessor import qc_checks, sinhala_proofread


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
    assert issues[0].severity == "RECOMMENDED"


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


def test_sinhala_proofread_both_runs_agree_creates_one_check():
    line = "සමේ ලප නැති කර්න්න"
    ocr = _ocr([_obs(line, 2.0, frame=1), _obs(line, 2.5, frame=2)])
    mock_resp = {
        "results": [{
            "line": line,
            "is_misspelled": True,
            "suspected_word": "කර්න්න",
            "suggested_correction": "කරන්න",
            "reason": "Extra halant on ra",
            "confidence": 0.92,
        }]
    }
    with patch("preprocessor.sinhala_proofread.call_gemini", side_effect=[mock_resp, mock_resp]) as mocked:
        proof = sinhala_proofread.proofread_sinhala_overlays(ocr)
    assert mocked.call_count == 2
    assert proof["status"] == "measured"
    assert len(proof["items"]) == 1

    issues = _run_check(
        qc_checks.check_sinhala_spelling,
        ocr["texts"],
        artifacts_extra={"sinhala_proofread": proof},
    )
    assert len(issues) == 1
    assert issues[0].check_id == "sinhala_spelling"
    assert issues[0].severity == "RECOMMENDED"
    assert issues[0].title == "Possible Sinhala spelling issue"
    assert "කර්න්න" in issues[0].description
    assert "කරන්න" in issues[0].description
    assert "AI-checked" in issues[0].description


def test_sinhala_proofread_disagreement_produces_no_finding():
    line = "සමේ ලප නැති කර්න්න"
    ocr = _ocr([_obs(line, 2.0, frame=1), _obs(line, 2.5, frame=2)])
    run1 = {
        "results": [{
            "line": line,
            "is_misspelled": True,
            "suspected_word": "කර්න්න",
            "suggested_correction": "කරන්න",
            "reason": "typo",
            "confidence": 0.9,
        }]
    }
    run2 = {"results": [{"line": line, "is_misspelled": False, "suspected_word": "", "suggested_correction": "", "reason": "", "confidence": 0.1}]}
    with patch("preprocessor.sinhala_proofread.call_gemini", side_effect=[run1, run2]):
        proof = sinhala_proofread.proofread_sinhala_overlays(ocr)
    assert proof["status"] == "measured"
    assert proof["items"] == []
    assert _run_check(qc_checks.check_sinhala_spelling, ocr["texts"], artifacts_extra={"sinhala_proofread": proof}) == []


def test_sinhala_proofread_both_clean_produces_nothing():
    line = "නැති කරන්න"
    ocr = _ocr([_obs(line, 2.0, frame=1), _obs(line, 2.5, frame=2)])
    clean = {"results": [{"line": line, "is_misspelled": False, "suspected_word": "", "suggested_correction": "", "reason": "", "confidence": 0.0}]}
    with patch("preprocessor.sinhala_proofread.call_gemini", side_effect=[clean, clean]):
        proof = sinhala_proofread.proofread_sinhala_overlays(ocr)
    assert proof["items"] == []
    assert _run_check(qc_checks.check_sinhala_spelling, ocr["texts"], artifacts_extra={"sinhala_proofread": proof}) == []


def test_sinhala_proofread_failure_warns_without_incomplete_review():
    line = "අඩු කරන්න"
    ocr = _ocr([_obs(line, 2.0, frame=1), _obs(line, 2.5, frame=2)])
    with patch("preprocessor.sinhala_proofread.call_gemini", side_effect=RuntimeError("gemini down")):
        proof = sinhala_proofread.proofread_sinhala_overlays(ocr)

    assert proof["status"] == "failed"
    assert proof["warning"]["warning_type"] == "sinhala_proofread_failure"
    assert "RuntimeError: gemini down" in proof["warning"]["message"]
    assert _run_check(qc_checks.check_sinhala_spelling, ocr["texts"], artifacts_extra={"sinhala_proofread": proof}) == []

    report = {
        "status": "completed",
        "artifacts": {
            "checks": {"sinhala_spelling": "measured", "spelling_catalog": "measured"},
            "findings": {"items": [], "verdict": "READY"},
            "warnings": [proof["warning"]],
        },
    }
    sections = export_pdf.build_pdf_sections(report, status="completed")
    result = next(s for s in sections if s["kind"] == "result")
    assert result["label"] == "Passed"
    assert not any(s["kind"] == "degraded" for s in sections)


def test_production_sinhala_strings_pass_nfc_zwj_normalisation_unchanged():
    for sample in ("නැති කරන්න", "අඩු කරන්න"):
        assert qc_checks.normalise_sinhala(sample) == sample
        assert qc_checks.normalise_sinhala(sample.replace(" ", "\u200d ")) == sample


def test_sinhala_proofread_caps_at_five_and_skips_partial_legibility():
    texts = []
    for idx in range(7):
        line = f"සිංහල වැරදි වචන{idx}"
        texts.append(_obs(line, float(idx * 3 + 1), frame=idx * 2 + 1, box=(0.1 * idx % 0.7, 0.2, 0.1 * idx % 0.7 + 0.08, 0.8)))
        texts.append(_obs(line, float(idx * 3 + 1.5), frame=idx * 2 + 2, box=(0.1 * idx % 0.7, 0.2, 0.1 * idx % 0.7 + 0.08, 0.8)))
    partial_line = "අපැහැදිලි වචනය"
    texts.append(_obs(partial_line, 30.0, frame=90, legibility="partial"))
    texts.append(_obs(partial_line, 30.5, frame=91, legibility="partial"))

    ocr = _ocr(texts)
    captured_prompts: list[str] = []

    def fake_gemini(prompt, **_kw):
        captured_prompts.append(prompt)
        return {
            "results": [
                {
                    "line": f"සිංහල වැරදි වචන{idx}",
                    "is_misspelled": True,
                    "suspected_word": f"වචන{idx}",
                    "suggested_correction": f"වචනය{idx}",
                    "reason": "typo",
                    "confidence": 0.9 - idx * 0.01,
                }
                for idx in range(7)
            ]
        }

    with patch("preprocessor.sinhala_proofread.call_gemini", side_effect=fake_gemini):
        proof = sinhala_proofread.proofread_sinhala_overlays(ocr)

    assert len(captured_prompts) == 2
    assert partial_line not in captured_prompts[0]
    assert len(proof["items"]) == 5
    issues = _run_check(qc_checks.check_sinhala_spelling, ocr["texts"], artifacts_extra={"sinhala_proofread": proof})
    assert len(issues) == 5
    assert all(i.severity == "RECOMMENDED" for i in issues)


def test_scene_brand_typo_three_sightings_is_check_and_fewer_is_nothing():
    one = [_obs("Garnnier", 1.0, frame=1, kind="scene")]
    two = [_obs("Garnnier", 1.0, frame=1, kind="scene"), _obs("Garnnier", 1.5, frame=2, kind="scene")]
    three = two + [_obs("Garnnier", 2.0, frame=3, kind="scene")]

    assert _run_check(qc_checks.check_spelling_catalog, one) == []
    assert _run_check(qc_checks.check_spelling_catalog, two) == []

    issues = _run_check(qc_checks.check_spelling_catalog, three)
    assert len(issues) == 1
    assert issues[0].severity == "RECOMMENDED"
    assert "In-footage text" in issues[0].description
    assert issues[0].evidence["values"]["matched_entry"] == "Garnier"
    assert issues[0].evidence["values"]["text_kind"] == "scene"


def test_scene_tiny_box_and_partial_legibility_are_ignored():
    tiny = [
        _obs("Garnnier", 1.0, frame=1, kind="scene", box=(0.40, 0.40, 0.41, 0.45)),
        _obs("Garnnier", 1.5, frame=2, kind="scene", box=(0.40, 0.40, 0.41, 0.45)),
        _obs("Garnnier", 2.0, frame=3, kind="scene", box=(0.40, 0.40, 0.41, 0.45)),
    ]
    partial = [
        _obs("Garnnier", 1.0, frame=1, kind="scene", legibility="partial"),
        _obs("Garnnier", 1.5, frame=2, kind="scene", legibility="partial"),
        _obs("Garnnier", 2.0, frame=3, kind="scene", legibility="partial"),
    ]
    assert _run_check(qc_checks.check_spelling_catalog, tiny) == []
    assert _run_check(qc_checks.check_spelling_catalog, partial) == []


def test_scene_clean_packaging_text_produces_nothing():
    clean = [
        _obs("CeraVe Hydrating Foaming Oil Cleanser", 1.0, frame=1, kind="scene"),
        _obs("CeraVe Hydrating Foaming Oil Cleanser", 1.5, frame=2, kind="scene"),
        _obs("CeraVe Hydrating Foaming Oil Cleanser", 2.0, frame=3, kind="scene"),
    ]
    assert _run_check(qc_checks.check_spelling_catalog, clean) == []


def test_scene_sri_lankan_phone_flagged_as_check_and_foreign_ignored():
    lk_phone = [
        _obs("Call 071 999 8888", 1.0, frame=1, kind="scene"),
        _obs("Call 071 999 8888", 1.5, frame=2, kind="scene"),
        _obs("Call 071 999 8888", 2.0, frame=3, kind="scene"),
    ]
    issues = _run_check(qc_checks.check_contact_mismatch, lk_phone)
    assert len(issues) == 1
    assert issues[0].severity == "RECOMMENDED"
    assert "In-footage text" in issues[0].description

    foreign = [
        _obs("Batch 1234567890 +1 555 234 5678 cerave.com", 4.0, frame=4, kind="scene"),
        _obs("Batch 1234567890 +1 555 234 5678 cerave.com", 4.5, frame=5, kind="scene"),
        _obs("Batch 1234567890 +1 555 234 5678 cerave.com", 5.0, frame=6, kind="scene"),
    ]
    assert _run_check(qc_checks.check_contact_mismatch, foreign) == []


def test_scene_findings_capped_at_three_per_video():
    texts = []
    for idx, word in enumerate(("Garnnier", "Simpel", "Intimat", "Cosmetcs.lk")):
        y0 = 0.1 + idx * 0.2
        for step in range(3):
            texts.append(_obs(word, float(idx * 3 + step * 0.5), frame=idx * 3 + step, kind="scene", box=(y0, 0.2, y0 + 0.08, 0.8)))
    issues = _run_check(qc_checks.check_spelling_catalog, texts)
    assert len(issues) == 3
    assert all(i.severity == "RECOMMENDED" for i in issues)


