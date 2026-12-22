"""RUN 5m: Run details must name the models a stage actually used.

Before this, three stages read "unknown" even though the ledger held their model,
because the sink records a CALL SITE stage name that differs from the audit stage:

    audit stage      sink stage     call site
    classification   vision         agents/classifier.py
    vision_events    events         agents/video_events.py
    speech_music     transcribe     preprocessor/transcribe.py

and the embedding call recorded stage=None, so `intelligence` could not report it.

The expectations below are copied from job ca20412d's real usage_events rows.
"""

from __future__ import annotations

from worker.orchestrator import PIPELINE_TO_USAGE_STAGE, _StageAudit

# The exact ledger rows for job ca20412d (stage, model), in first-use order.
JOB_ROWS = [
    ("ocr", "gemini-3.1-pro-preview"),
    ("vision", "gemini-3.1-pro-preview"),
    ("transcribe", "gemini-3.1-pro-preview"),
    ("narrative", "gemini-3.1-pro-preview"),
    ("events", "gemini-4-argon"),
    ("intelligence", "gemini-embedding-001"),
]

EXPECTED = {
    "classification": "gemini-3.1-pro-preview",
    "vision_events": "gemini-4-argon",
    "speech_music": "gemini-3.1-pro-preview",
    "intelligence": "gemini-3.1-pro-preview + gemini-embedding-001",
    "ocr": "gemini-3.1-pro-preview",
}


def _audit_with_job_rows() -> _StageAudit:
    audit = _StageAudit()
    for stage, model in JOB_ROWS:
        audit.note_model(model, provider="gemini", endpoint="generativelanguage.googleapis.com",
                         stage=stage)
        audit.start(stage)
        audit.finish(stage, 1.0, True)
    return audit


def _stage_models() -> dict[str, str | None]:
    audit = _audit_with_job_rows()
    # Ensure every audit stage exists even when no call bound it.
    for stage in PIPELINE_TO_USAGE_STAGE:
        audit.start(stage)
        audit.finish(stage, 0.0, True)
    trail = audit.to_dict(warnings=[], started_at="a", finished_at="b")
    return {stage: row["model"] for stage, row in trail["stages"].items()}


# --------------------------------------------------------------------------- #
# the five real expectations
# --------------------------------------------------------------------------- #
def test_classification_reports_the_vision_model():
    assert _stage_models()["classification"] == EXPECTED["classification"]


def test_vision_events_reports_the_events_model():
    """The argon model, which the old code reported as pro."""
    assert _stage_models()["vision_events"] == EXPECTED["vision_events"]


def test_speech_music_reports_the_transcribe_model():
    assert _stage_models()["speech_music"] == EXPECTED["speech_music"]


def test_intelligence_reports_both_its_models_joined():
    assert _stage_models()["intelligence"] == EXPECTED["intelligence"]


def test_ocr_reports_its_model():
    assert _stage_models()["ocr"] == EXPECTED["ocr"]


def test_no_stage_reports_a_model_it_did_not_use():
    models = _stage_models()
    allowed = {model for _stage, model in JOB_ROWS}
    for stage, value in models.items():
        if value is None:
            continue
        for part in value.split(" + "):
            assert part in allowed, f"{stage} claims {part!r}, which the ledger never recorded"


# --------------------------------------------------------------------------- #
# ordering, joining, and the unknown case
# --------------------------------------------------------------------------- #
def test_models_are_joined_in_first_use_order():
    audit = _StageAudit()
    audit.note_model("first-model", stage="narrative")
    audit.note_model("second-model", stage="narrative")
    audit.start("intelligence")
    audit.finish("intelligence", 0.0, True)
    stage = audit.to_dict(warnings=[], started_at="a", finished_at="b")["stages"]["intelligence"]
    assert stage["model"] == "first-model + second-model"


def test_a_repeated_model_is_not_duplicated():
    audit = _StageAudit()
    for _ in range(4):
        audit.note_model("gemini-3.1-pro-preview", stage="vision")
    audit.start("classification")
    audit.finish("classification", 0.0, True)
    stage = audit.to_dict(warnings=[], started_at="a", finished_at="b")["stages"]["classification"]
    assert stage["model"] == "gemini-3.1-pro-preview"


def test_a_stage_with_no_ledger_rows_stays_none():
    """Old reports, and deterministic stages, must read "unknown" rather than guess."""
    audit = _StageAudit()
    audit.start("classification")
    audit.finish("classification", 1.0, True)
    stage = audit.to_dict(warnings=[], started_at="a", finished_at="b")["stages"]["classification"]
    assert stage["model"] is None


def test_an_unmapped_stage_falls_back_to_its_own_name():
    """A stage absent from the alias map must not inherit another stage's models."""
    audit = _StageAudit()
    audit.note_model("gemini-3.1-pro-preview", stage="quality")
    audit.start("quality")
    audit.finish("quality", 0.0, True)
    audit.start("preprocessing")
    audit.finish("preprocessing", 0.0, True)
    stages = audit.to_dict(warnings=[], started_at="a", finished_at="b")["stages"]
    assert stages["quality"]["model"] == "gemini-3.1-pro-preview"
    assert stages["preprocessing"]["model"] is None


def test_the_alias_map_matches_the_call_sites():
    """A typo in either the map or a call site silently reintroduces "unknown"."""
    assert PIPELINE_TO_USAGE_STAGE["classification"] == ("vision",)
    assert PIPELINE_TO_USAGE_STAGE["vision_events"] == ("events",)
    assert PIPELINE_TO_USAGE_STAGE["speech_music"] == ("transcribe",)
    # Sinhala proofreading runs in the OCR background thread and is reported under the OCR row.
    assert PIPELINE_TO_USAGE_STAGE["ocr"] == ("ocr", "sinhala_proofread", "caption_recheck")
    assert "narrative" in PIPELINE_TO_USAGE_STAGE["intelligence"]
    assert "intelligence" in PIPELINE_TO_USAGE_STAGE["intelligence"]


def test_ocr_and_sinhala_proofread_stage_constants_are_mapped_under_ocr():
    from preprocessor import ocr_facts, sinhala_proofread

    ocr_stages = PIPELINE_TO_USAGE_STAGE["ocr"]
    assert ocr_facts.STAGE in ocr_stages
    assert sinhala_proofread.STAGE in ocr_stages


def test_the_embedding_call_is_labelled_intelligence():
    """Otherwise its row has stage=None and intelligence cannot report that model."""
    from pathlib import Path

    source = (Path(__file__).resolve().parents[1] / "agents" / "base.py").read_text(
        encoding="utf-8"
    )
    assert 'fallback_text=text, stage="intelligence"' in source


def test_a_legacy_report_without_usage_rows_still_renders():
    """The audit must serialise cleanly with no models at all."""
    audit = _StageAudit()
    audit.start("classification")
    audit.finish("classification", 1.0, True)
    trail = audit.to_dict(warnings=[], started_at="a", finished_at="b")
    assert trail["stages"]["classification"]["model"] is None
    assert isinstance(trail, dict)


def test_the_model_field_is_a_string_or_none():
    for value in _stage_models().values():
        assert value is None or isinstance(value, str)
