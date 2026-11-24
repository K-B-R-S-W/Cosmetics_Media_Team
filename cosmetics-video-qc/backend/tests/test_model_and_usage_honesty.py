"""RUN 5 / Steps 3 and 5: the model that was actually sent, and every call logged.

Three defects, all visible in job 61f3372a:

1. every usage_events row had ``stage = NULL``, so spend could not be attributed;
2. ``note_model`` used ``setdefault``, so a stage reported whichever model answered
   FIRST. The events call used gemini-4-argon, but the audit said
   gemini-3.1-pro-preview because that arrived first;
3. ``preprocessor/transcribe.py`` called ``generate_content`` directly, bypassing
   ``_record_usage``, so a 200 response cost money with no usage row (the call at
   06:44:05 inside speech_music).
"""

from __future__ import annotations

import inspect
from types import SimpleNamespace
from unittest.mock import MagicMock

import agents.base as base
import preprocessor.transcribe as transcribe_mod
from worker.orchestrator import _StageAudit


# --------------------------------------------------------------------------- #
# Step 3: the ledger records the stage and the model actually used
# --------------------------------------------------------------------------- #
def test_the_usage_sink_receives_the_stage():
    seen = []
    base.set_usage_sink(lambda model, i, o, stage: seen.append((model, stage)))
    try:
        response = MagicMock()
        response.usage_metadata = SimpleNamespace(
            prompt_token_count=10, candidates_token_count=5,
            thoughts_token_count=0, total_token_count=15, prompt_tokens_details=[],
        )
        base._record_usage("gemini-4-argon", response, stage="events")
    finally:
        base.set_usage_sink(None)
    assert seen == [("gemini-4-argon", "events")]


def test_a_missing_stage_stays_none_instead_of_inventing_one():
    seen = []
    base.set_usage_sink(lambda model, i, o, stage: seen.append(stage))
    try:
        response = MagicMock()
        response.usage_metadata = SimpleNamespace(
            prompt_token_count=1, candidates_token_count=1,
            thoughts_token_count=0, total_token_count=2, prompt_tokens_details=[],
        )
        base._record_usage("gemini-3.1-pro-preview", response, stage=None)
    finally:
        base.set_usage_sink(None)
    assert seen == [None]


def test_the_audit_records_every_model_a_stage_used_in_first_use_order():
    """RUN 5m: overwriting lost provenance when a stage called more than one model.

    The row must name both, in the order they were first used, so a reader can see
    that the events stage really did call two models rather than only the last one.
    """
    audit = _StageAudit()
    audit.start("vision_events")
    audit.note_model("gemini-3.1-pro-preview", provider="gemini", stage="vision_events")
    audit.note_model("gemini-4-argon", provider="gemini", stage="vision_events")
    audit.finish("vision_events", 1.0, True)

    row = audit.to_dict(warnings=[], started_at="a", finished_at="b")["stages"]["vision_events"]
    assert row["model"] == "gemini-3.1-pro-preview + gemini-4-argon"


def test_an_explicit_stage_overrides_the_thread_local_stage():
    audit = _StageAudit()
    audit.start("ocr")
    audit.start("vision_events")
    # A background sensor reports its own stage from another thread.
    audit.note_model("gemini-3.1-pro-preview", stage="ocr")
    trail = audit.to_dict(warnings=[], started_at="a", finished_at="b")["stages"]
    assert trail["ocr"]["model"] == "gemini-3.1-pro-preview"
    assert trail["vision_events"]["model"] is None


def test_the_usage_recorder_passes_the_stage_to_the_ledger():
    from worker.orchestrator import AnalysisOrchestrator

    calls = []
    router = MagicMock()
    router.log_usage.side_effect = lambda **kwargs: calls.append(kwargs)
    orchestrator = AnalysisOrchestrator(cost_router=router)
    recorder = orchestrator._usage_recorder("job-1", None)

    recorder("gemini-3.1-pro-preview", 100, 50, "ocr")
    assert calls[0]["stage"] == "ocr"
    assert calls[0]["model"] == "gemini-3.1-pro-preview"


def test_the_ocr_audit_row_never_says_unknown():
    """The model is recorded before the first call, so a failure still names it."""
    from worker.orchestrator import AnalysisOrchestrator

    source = inspect.getsource(AnalysisOrchestrator._OcrStageTask._run) if hasattr(
        AnalysisOrchestrator, "_OcrStageTask"
    ) else ""
    if not source:
        from worker import orchestrator as orch_mod

        source = inspect.getsource(orch_mod._OcrStageTask._run)
    assert 'note_model(' in source
    assert 'resolve_model("ocr")' in source
    assert 'stage="ocr"' in source


def test_a_failed_stage_keeps_its_model():
    audit = _StageAudit()
    audit.start("ocr")
    audit.note_model('gemini-3.1-pro-preview', provider="gemini", stage="ocr")
    audit.finish("ocr", 296.4, False)

    row = audit.to_dict(warnings=[], started_at="a", finished_at="b")["stages"]["ocr"]
    assert row["status"] == "failed"
    assert row["model"] == "gemini-3.1-pro-preview", "a failed OCR must not read unknown"


# --------------------------------------------------------------------------- #
# Step 5: transcription must write a usage row
# --------------------------------------------------------------------------- #
def test_transcription_records_usage_before_parsing(monkeypatch):
    """A 200 response is billed even if the answer cannot be parsed.

    RUN 11b: GEMINI_KEY.get_key() runs before genai.Client is used, so this test used
    to pass only on a machine with a real .env — on a clean checkout it raised
    MissingProviderKeyError instead. The key is stubbed, so the test no longer depends
    on a developer secret.
    """
    recorded = []
    monkeypatch.setattr(transcribe_mod.GEMINI_KEY, "get_key", lambda **_: "test-key")
    monkeypatch_target = transcribe_mod
    original = monkeypatch_target._record_usage

    def spy(model, response, stage=None):
        recorded.append((model, stage))
        return original(model, response, stage=stage)

    response = MagicMock()
    response.text = '{"segments": []}'
    response.usage_metadata = SimpleNamespace(
        prompt_token_count=1000, candidates_token_count=100,
        thoughts_token_count=0, total_token_count=1100, prompt_tokens_details=[],
    )
    client = MagicMock()
    client.models.generate_content.return_value = response

    import pathlib
    import tempfile

    with tempfile.NamedTemporaryFile(suffix=".wav", delete=False) as handle:
        handle.write(b"RIFF")
        audio_path = handle.name

    module = transcribe_mod
    old_client, old_part, old_duration = module.genai.Client, module._audio_part, module._audio_duration_sec
    old_record = module._record_usage
    module.genai.Client = lambda **_: client
    module._audio_part = lambda *_: (MagicMock(), None)
    module._audio_duration_sec = lambda *_: 3.0
    module._record_usage = spy
    try:
        module.transcribe(audio_path)
    finally:
        module.genai.Client = old_client
        module._audio_part = old_part
        module._audio_duration_sec = old_duration
        module._record_usage = old_record
        pathlib.Path(audio_path).unlink(missing_ok=True)

    assert recorded, "the transcription call must record usage"
    assert recorded[0][1] == "transcribe"


def test_no_module_calls_generate_content_outside_the_recorder():
    """A direct SDK call is exactly how the 06:44:05 spend went missing."""
    from pathlib import Path

    backend = Path(__file__).resolve().parents[1]
    offenders = []
    for path in backend.rglob("*.py"):
        if "__pycache__" in path.parts or path.name.startswith("test_"):
            continue
        text = path.read_text(encoding="utf-8", errors="ignore")
        if "generate_content(" not in text:
            continue
        if path.name in {"base.py", "gemini_ads_client.py"}:
            continue  # base.py records usage; the ads client logs its own
        if "scripts" in path.parts:
            continue  # a manual smoke script, not the analysis pipeline
        # A direct SDK caller is acceptable only if it records the spend itself.
        if "_record_usage(" in text:
            continue
        offenders.append(str(path.relative_to(backend)))
    assert offenders == [], (
        "these call the SDK directly and must be checked for usage recording: "
        f"{offenders}"
    )


def test_every_direct_sdk_caller_records_usage():
    """The ads client has its own client, but it must still log usage.

    ``intelligence/gemini_ads_client.py`` is allowed to own a client (it is a
    separate text-only path); what matters is that it calls ``log_usage``. The
    transcription path must go through ``_record_usage``.
    """
    from pathlib import Path

    ads = (Path(__file__).resolve().parents[1] / "intelligence" / "gemini_ads_client.py").read_text(
        encoding="utf-8"
    )
    assert "log_usage" in ads, "the ads client must record its spend"

    transcription = (Path(__file__).resolve().parents[1] / "preprocessor" / "transcribe.py").read_text(
        encoding="utf-8"
    )
    assert "_record_usage(model_name, response, stage=\"transcribe\")" in transcription
