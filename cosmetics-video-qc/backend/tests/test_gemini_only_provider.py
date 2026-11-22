"""RUN 4 / Step 1: Gemini direct only. No Command Code, no silent substitution.

Three guarantees are pinned here:

1. No module imports or references the removed Command Code adapter or config.
2. Every LLM stage resolves to a Gemini model and calls the Gemini SDK, with a
   mocked client, so no network or paid call happens.
3. A missing Gemini key fails loudly, naming the real variable, model and endpoint,
   instead of falling back to another provider.
"""

from __future__ import annotations

import re
from pathlib import Path
from unittest.mock import MagicMock, patch

import pytest

BACKEND = Path(__file__).resolve().parents[1]
REPO = BACKEND.parent

FORBIDDEN = re.compile(r"commandcode|command_code|command-code", re.IGNORECASE)


def _python_sources():
    for path in BACKEND.rglob("*.py"):
        if "__pycache__" in path.parts:
            continue
        # This test necessarily spells the forbidden name in order to search for it.
        if path.name == Path(__file__).name:
            continue
        yield path


def test_no_python_source_references_command_code():
    offenders = [
        str(path.relative_to(REPO))
        for path in _python_sources()
        if FORBIDDEN.search(path.read_text(encoding="utf-8", errors="ignore"))
    ]
    assert offenders == [], f"Command Code still referenced in: {offenders}"


def test_no_shipped_config_or_docs_reference_command_code():
    targets = [
        BACKEND / ".env.example",
        BACKEND / "fly.toml",
        BACKEND / "Dockerfile.worker",
        REPO / "docs" / "fly-worker-image.md",
        REPO / "docs" / "on-demand-worker.md",
        REPO.parent / ".github" / "workflows" / "ci.yml",
    ]
    offenders = [
        str(path.relative_to(REPO))
        for path in targets
        if path.exists() and FORBIDDEN.search(path.read_text(encoding="utf-8", errors="ignore"))
    ]
    assert offenders == [], f"Command Code still referenced in: {offenders}"


def test_the_command_code_modules_are_gone():
    assert not (BACKEND / "agents" / "openai_compat.py").exists()
    assert not (BACKEND / "config" / "llm_provider.py").exists()
    assert not (REPO / "scripts" / "probe_provider.py").exists()


def test_the_provider_package_is_not_importable():
    with pytest.raises(ModuleNotFoundError):
        __import__("config.llm_provider")
    with pytest.raises(ModuleNotFoundError):
        __import__("agents.openai_compat")


def test_every_llm_stage_resolves_to_the_default_gemini_model(monkeypatch):
    from agents.base import DEFAULT_MODEL, resolve_model

    for name in (
        "GEMINI_MODEL",
        "GEMINI_MODEL_VISION",
        "GEMINI_MODEL_EVENTS",
        "GEMINI_MODEL_JUDGE",
        "GEMINI_MODEL_TRANSCRIBE",
        "GEMINI_MODEL_NARRATIVE",
        "GEMINI_MODEL_OCR",
    ):
        monkeypatch.delenv(name, raising=False)

    assert DEFAULT_MODEL == "gemini-3.1-pro-preview"
    for stage in ("vision", "events", "judge", "transcribe", "narrative", "ocr", None):
        assert resolve_model(stage) == "gemini-3.1-pro-preview"


def test_a_stage_override_is_still_honoured(monkeypatch):
    from agents.base import resolve_model

    monkeypatch.setenv("GEMINI_MODEL_JUDGE", "gemini-3.7-flash")
    assert resolve_model("judge") == "gemini-3.7-flash"


def test_call_gemini_uses_the_gemini_sdk_and_returns_parsed_json(monkeypatch):
    """Mocked Gemini: no network, no key, no paid call."""
    import agents.base as base

    monkeypatch.setenv("GEMINI_API_KEY_VIDEO", "test-key-not-real")
    base.GEMINI_KEY.reload_key()

    response = MagicMock()
    response.text = '{"ok": true, "model": "gemini-3.1-pro-preview"}'
    response.usage_metadata = None

    client = MagicMock()
    client.models.generate_content.return_value = response

    with patch.object(base, "_gemini_client", return_value=client), \
         patch.object(base, "_record_usage", return_value=(0, 0, 0, 0)):
        result = base.call_gemini("hello", stage="vision")

    assert result == {"ok": True, "model": "gemini-3.1-pro-preview"}
    kwargs = client.models.generate_content.call_args.kwargs
    assert kwargs["model"] == "gemini-3.1-pro-preview"
    base.GEMINI_KEY.reload_key()


def test_the_embedding_model_is_unchanged(monkeypatch):
    from agents.base import DEFAULT_EMBEDDING_MODEL

    assert DEFAULT_EMBEDDING_MODEL == "gemini-embedding-001"
    monkeypatch.delenv("GEMINI_EMBEDDING_MODEL", raising=False)


def test_a_missing_gemini_key_fails_loudly_and_names_the_real_provider(monkeypatch):
    import agents.base as base

    monkeypatch.delenv("GEMINI_API_KEY_VIDEO", raising=False)
    base.GEMINI_KEY.reload_key()

    with pytest.raises(Exception) as excinfo:
        base.call_gemini("hello", stage="vision")

    message = str(excinfo.value)
    assert "GEMINI_API_KEY_VIDEO" in message, "the error must name the missing variable"
    base.GEMINI_KEY.reload_key()


def test_the_error_text_names_provider_endpoint_and_model():
    from agents.base import provider_label

    label = provider_label("gemini-3.1-pro-preview")
    assert "provider=Gemini" in label
    assert "generativelanguage.googleapis.com" in label
    assert "gemini-3.1-pro-preview" in label
    assert "commandcode" not in label.lower()


def test_transcription_errors_name_the_real_model(monkeypatch):
    import preprocessor.transcribe as transcribe

    # Force the retry loop to exhaust without touching the network.
    monkeypatch.setattr(transcribe, "_audio_duration_sec", lambda _p: 1.0)
    monkeypatch.setattr(transcribe.Path, "exists", lambda _self: True)
    monkeypatch.setattr(transcribe, "resolve_model", lambda _stage=None: "gemini-3.1-pro-preview")

    fake_client = MagicMock()
    fake_client.models.generate_content.side_effect = RuntimeError("boom")
    monkeypatch.setattr(transcribe.genai, "Client", lambda **_: fake_client)
    monkeypatch.setattr(transcribe, "_audio_part", lambda *_: (MagicMock(), None))
    monkeypatch.setattr(transcribe.time, "sleep", lambda *_: None)
    monkeypatch.setenv("GEMINI_API_KEY_VIDEO", "test-key-not-real")
    transcribe.GEMINI_KEY.reload_key()

    with pytest.raises(transcribe.GeminiExhaustedError) as excinfo:
        transcribe.transcribe("audio.wav")

    message = str(excinfo.value)
    assert "gemini-3.1-pro-preview" in message
    assert "Gemini" in message
    assert "commandcode" not in message.lower()
    transcribe.GEMINI_KEY.reload_key()
