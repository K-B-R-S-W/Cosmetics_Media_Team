"""Offline tests for scripts/smoke_ads_gemini.py (no network, no database, no key).

The live script is loaded by path because ``scripts/`` is not a package. Every
generation test replaces ``genai.Client`` with a fake, and the key tests use a
fake resolver that reads only ``os.environ``.
"""

from __future__ import annotations

import importlib.util
import os
import subprocess
import sys
from pathlib import Path
from types import SimpleNamespace

import pytest
from google.genai import types as genai_types

from config.provider_settings import clear_provider_settings_cache

SCRIPT_PATH = Path(__file__).resolve().parents[1] / "scripts" / "smoke_ads_gemini.py"


def _load_script():
    spec = importlib.util.spec_from_file_location("smoke_ads_gemini_offline", SCRIPT_PATH)
    module = importlib.util.module_from_spec(spec)
    # dataclasses resolves the class module through sys.modules, so register it first.
    sys.modules[spec.name] = module
    try:
        spec.loader.exec_module(module)
    except Exception:
        sys.modules.pop(spec.name, None)
        raise
    return module


smoke = _load_script()


@pytest.fixture(autouse=True)
def _clean_provider_settings():
    clear_provider_settings_cache()
    yield
    clear_provider_settings_cache()


def _env_resolver(name, *, aliases=(), default="", force=False):
    for candidate in (name, *aliases):
        value = os.environ.get(candidate, "").strip()
        if value:
            return value
    return default


def _response(
    text,
    *,
    finish=genai_types.FinishReason.STOP,
    input_tokens=1200,
    output_tokens=300,
    thought_tokens=200,
):
    return SimpleNamespace(
        text=text,
        usage_metadata=SimpleNamespace(
            prompt_token_count=input_tokens,
            candidates_token_count=output_tokens,
            thoughts_token_count=thought_tokens,
        ),
        candidates=[SimpleNamespace(finish_reason=finish)],
    )


def _install_fake_sdk(monkeypatch, responses):
    """Replace genai.Client with a fake and return the recorded generate_content calls."""
    calls = []

    class _Models:
        async def generate_content(self, *, model, contents, config):
            calls.append({"model": model, "contents": contents, "config": config})
            item = responses.pop(0)
            if isinstance(item, Exception):
                raise item
            return item

        async def get(self, *, model, config=None):
            return SimpleNamespace(name=f"models/{model}")

    class _Aio:
        def __init__(self):
            self.models = _Models()

        async def aclose(self):
            return None

    def factory(*, api_key=None, http_options=None):
        return SimpleNamespace(api_key=api_key, http_options=http_options, aio=_Aio())

    monkeypatch.setattr(smoke.ads_client.genai, "Client", factory)
    return calls


def _canned_json():
    return smoke._canned_verdict_json(smoke.compact_facts(smoke.synthetic_facts()))


def _live_env(monkeypatch, *, ads=None, video="test-video-key"):
    if ads is None:
        monkeypatch.delenv("GEMINI_API_KEY_ADS", raising=False)
    else:
        monkeypatch.setenv("GEMINI_API_KEY_ADS", ads)
    monkeypatch.setenv("GEMINI_API_KEY_VIDEO", video)
    monkeypatch.setattr(smoke.ads_client, "resolve_provider_value", _env_resolver)


def test_dry_run_passes_without_a_key(monkeypatch, capsys):
    monkeypatch.delenv("GEMINI_API_KEY_ADS", raising=False)
    monkeypatch.delenv("GEMINI_API_KEY_VIDEO", raising=False)
    monkeypatch.setattr(
        smoke.ads_client,
        "resolve_provider_value",
        lambda *a, **k: (_ for _ in ()).throw(
            AssertionError("--dry-run must not resolve a key or read settings")
        ),
    )

    code = smoke.main(["--dry-run"])
    out = capsys.readouterr().out

    assert code == 0
    assert "key source: dry-run fake (no key needed)" in out
    assert out.count("[PASS]") == 7
    assert "RESULT: PASS" in out


def test_the_key_value_never_appears_in_captured_output(monkeypatch, capsys):
    sentinel = "SECRET-SENTINEL-123"
    _live_env(monkeypatch, video=sentinel)
    _install_fake_sdk(monkeypatch, [_response(_canned_json())])

    code = smoke.main(["--yes"])
    captured = capsys.readouterr()

    assert code == 0
    assert sentinel not in captured.out
    assert sentinel not in captured.err
    assert "key source: GEMINI_API_KEY_VIDEO (fallback)" in captured.out


def test_key_source_reports_the_fallback_then_the_ads_key(monkeypatch, capsys):
    monkeypatch.setattr(smoke.ads_client, "resolve_provider_value", _env_resolver)
    monkeypatch.delenv("GEMINI_API_KEY_ADS", raising=False)
    monkeypatch.setenv("GEMINI_API_KEY_VIDEO", "video-key")
    _install_fake_sdk(monkeypatch, [_response(_canned_json())])

    assert smoke.main(["--yes"]) == 0
    assert "key source: GEMINI_API_KEY_VIDEO (fallback)" in capsys.readouterr().out

    monkeypatch.setenv("GEMINI_API_KEY_ADS", "ads-key")
    _install_fake_sdk(monkeypatch, [_response(_canned_json())])

    assert smoke.main(["--yes"]) == 0
    out = capsys.readouterr().out
    assert "key source: GEMINI_API_KEY_ADS" in out
    assert "(fallback)" not in out


def test_a_thinking_level_400_is_classified_and_calls_once(monkeypatch, capsys):
    _live_env(monkeypatch)
    calls = _install_fake_sdk(
        monkeypatch,
        [RuntimeError("400 INVALID_ARGUMENT: thinking level MEDIUM is not supported")],
    )

    code = smoke.main(["--yes"])
    out = capsys.readouterr().out

    assert code == 1
    assert "THINKING LEVEL NOT SUPPORTED" in out
    assert len(calls) == 1


def test_a_max_tokens_empty_response_is_classified_as_truncated(monkeypatch, capsys):
    _live_env(monkeypatch)
    _install_fake_sdk(
        monkeypatch,
        [_response("", finish=genai_types.FinishReason.MAX_TOKENS)],
    )

    code = smoke.main(["--yes"])
    out = capsys.readouterr().out

    assert code == 1
    assert "finish_reason: length" in out
    assert "TRUNCATED" in out


def test_minimal_thinking_is_rejected_without_a_call(monkeypatch, capsys):
    code = smoke.main(["--thinking", "MINIMAL", "--dry-run"])
    out = capsys.readouterr().out

    assert code == 2
    assert "MINIMAL is not allowed" in out


def test_persist_switches_the_cost_router(monkeypatch, capsys):
    from worker.cost_router import CostRouter

    seen = []

    class _Recorder(CostRouter):
        def __init__(self, *, persist=True, **kwargs):
            seen.append(persist)
            super().__init__(persist=False)

        def log_usage(self, *args, **kwargs):
            return None

    monkeypatch.setattr(smoke, "CostRouter", _Recorder)

    assert smoke.main(["--dry-run"]) == 0
    assert seen == [False]

    seen.clear()
    assert smoke.main(["--dry-run", "--persist"]) == 0
    assert seen == [True]


def test_matrix_runs_low_medium_high_in_order(monkeypatch, capsys):
    _live_env(monkeypatch)
    calls = _install_fake_sdk(monkeypatch, [_response(_canned_json()) for _ in range(3)])

    code = smoke.main(["--matrix", "--yes"])
    out = capsys.readouterr().out

    assert code == 0
    assert len(calls) == 3
    assert [call["config"].thinking_config.thinking_level for call in calls] == [
        genai_types.ThinkingLevel.LOW,
        genai_types.ThinkingLevel.MEDIUM,
        genai_types.ThinkingLevel.HIGH,
    ]
    assert "RESULT: PASS" in out


def test_a_non_tty_without_yes_refuses_to_run_live():
    result = subprocess.run(
        [sys.executable, str(SCRIPT_PATH), "--check-model"],
        capture_output=True,
        text=True,
        timeout=60,
    )

    assert result.returncode == 2
    assert "Refusing to run live" in result.stderr
