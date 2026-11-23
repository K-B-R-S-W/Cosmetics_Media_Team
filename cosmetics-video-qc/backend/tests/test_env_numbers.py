"""RUN 11b: the shared numeric env parser, and the one classifier timeout variable.

Two things are pinned here.

1. `config/env_numbers.py` is the single empty/invalid-safe parser. Blank means the
   default, garbage means the default, a valid value is honoured, and a value below a
   required minimum falls back to the default rather than being clamped.
2. The VIDEO classifier (`agents/classifier.py`) and the competitor caption classifier
   share ONE variable, `GEMINI_CLASSIFIER_TIMEOUT_MS`. The competitor caption
   classifier was deleted on main in d64ae29 ("remove Competitor Intel caption
   classification from the backend"), so there is exactly one reader; a second
   variable would be dead configuration.
"""

from __future__ import annotations

import importlib
from pathlib import Path

import pytest

from config.env_numbers import env_bool, env_float, env_int

BACKEND = Path(__file__).resolve().parents[1]
REPO = BACKEND.parent


# --------------------------------------------------------------------------- #
# the parser
# --------------------------------------------------------------------------- #
def test_env_int_blank_means_the_default(monkeypatch):
    monkeypatch.setenv("AUDIT_INT", "")
    assert env_int("AUDIT_INT", 20000) == 20000


def test_env_int_unset_means_the_default(monkeypatch):
    monkeypatch.delenv("AUDIT_INT", raising=False)
    assert env_int("AUDIT_INT", 20000) == 20000


def test_env_int_whitespace_means_the_default(monkeypatch):
    monkeypatch.setenv("AUDIT_INT", "   ")
    assert env_int("AUDIT_INT", 20000) == 20000


def test_env_int_garbage_means_the_default(monkeypatch):
    for garbage in ("not-a-number", "12.5", "0x10", "1e3", "--5"):
        monkeypatch.setenv("AUDIT_INT", garbage)
        assert env_int("AUDIT_INT", 20000) == 20000, garbage


def test_env_int_honours_a_valid_value(monkeypatch):
    monkeypatch.setenv("AUDIT_INT", "45000")
    assert env_int("AUDIT_INT", 20000) == 45000


def test_env_int_minimum_falls_back_instead_of_clamping(monkeypatch):
    monkeypatch.setenv("AUDIT_INT", "0")
    assert env_int("AUDIT_INT", 60000, minimum=1) == 60000
    monkeypatch.setenv("AUDIT_INT", "-3")
    assert env_int("AUDIT_INT", 60000, minimum=1) == 60000
    monkeypatch.setenv("AUDIT_INT", "1")
    assert env_int("AUDIT_INT", 60000, minimum=1) == 1


def test_env_float_blank_garbage_and_valid(monkeypatch):
    monkeypatch.setenv("AUDIT_FLOAT", "")
    assert env_float("AUDIT_FLOAT", 0.70) == 0.70
    monkeypatch.setenv("AUDIT_FLOAT", "garbage")
    assert env_float("AUDIT_FLOAT", 0.70) == 0.70
    monkeypatch.setenv("AUDIT_FLOAT", "0.85")
    assert env_float("AUDIT_FLOAT", 0.70) == 0.85


def test_env_float_rejects_nan_and_infinity(monkeypatch):
    for bad in ("nan", "inf", "-inf", "Infinity"):
        monkeypatch.setenv("AUDIT_FLOAT", bad)
        assert env_float("AUDIT_FLOAT", 27.0) == 27.0, bad


def test_env_float_minimum(monkeypatch):
    monkeypatch.setenv("AUDIT_FLOAT", "0")
    assert env_float("AUDIT_FLOAT", 5.0, minimum=0.01) == 5.0


def test_env_bool(monkeypatch):
    for truthy in ("1", "true", "TRUE", "on", "yes"):
        monkeypatch.setenv("AUDIT_BOOL", truthy)
        assert env_bool("AUDIT_BOOL") is True, truthy
    for falsy in ("0", "off", "no", "false", ""):
        monkeypatch.setenv("AUDIT_BOOL", falsy)
        assert env_bool("AUDIT_BOOL") is False, falsy
    monkeypatch.delenv("AUDIT_BOOL", raising=False)
    assert env_bool("AUDIT_BOOL", default=True) is True


# --------------------------------------------------------------------------- #
# one classifier timeout variable, used by the one classifier that exists
# --------------------------------------------------------------------------- #
def _reload_classifier():
    import agents.classifier as classifier
    return importlib.reload(classifier)


def test_the_classifier_timeout_blank_means_the_default(monkeypatch):
    monkeypatch.setenv("GEMINI_CLASSIFIER_TIMEOUT_MS", "")
    assert _reload_classifier().classifier_timeout_ms() == 20000


def test_the_classifier_timeout_garbage_means_the_default(monkeypatch):
    monkeypatch.setenv("GEMINI_CLASSIFIER_TIMEOUT_MS", "not-a-number")
    assert _reload_classifier().classifier_timeout_ms() == 20000


def test_the_classifier_timeout_valid_value_is_honoured(monkeypatch):
    monkeypatch.setenv("GEMINI_CLASSIFIER_TIMEOUT_MS", "45000")
    assert _reload_classifier().classifier_timeout_ms() == 45000


def test_the_classifier_confidence_threshold_is_blank_safe(monkeypatch):
    monkeypatch.setenv("CLASSIFIER_CONFIDENCE_THRESHOLD", "")
    assert _reload_classifier().CLASSIFIER_THRESHOLD == pytest.approx(0.70)
    monkeypatch.setenv("CLASSIFIER_CONFIDENCE_THRESHOLD", "garbage")
    assert _reload_classifier().CLASSIFIER_THRESHOLD == pytest.approx(0.70)
    monkeypatch.setenv("CLASSIFIER_CONFIDENCE_THRESHOLD", "0.85")
    assert _reload_classifier().CLASSIFIER_THRESHOLD == pytest.approx(0.85)


def test_there_is_exactly_one_classifier_module_and_one_reader():
    """The competitor caption classifier was deleted on main (d64ae29).

    If it ever comes back it must reuse GEMINI_CLASSIFIER_TIMEOUT_MS; a second
    variable would be dead configuration. This test fails as soon as a second
    classifier module appears, so the decision is made deliberately.
    """
    assert not (BACKEND / "agents" / "competitor_classifier.py").exists(), (
        "a competitor classifier reappeared: decide whether it shares "
        "GEMINI_CLASSIFIER_TIMEOUT_MS (preferred) or needs its own documented variable"
    )
    readers = []
    for path in BACKEND.rglob("*.py"):
        if "tests" in path.parts or "__pycache__" in path.parts:
            continue
        text = path.read_text(encoding="utf-8", errors="ignore")
        if "GEMINI_CLASSIFIER_TIMEOUT_MS" in text:
            readers.append(path.relative_to(REPO).as_posix())
    assert readers == ["backend/agents/classifier.py"], readers
