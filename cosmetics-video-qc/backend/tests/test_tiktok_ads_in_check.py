"""P18 STEP 4: TIKTOK_ADS_IN_CHECK gates the SilentFlow sweep inside a check.

Every actor call here is mocked; no network, database or media is used.
"""

from __future__ import annotations

from unittest.mock import MagicMock

from competitors.check_run import run_tiktok_ads_step
from config.competitor_check import tiktok_ads_in_check


def test_the_flag_is_off_by_default(monkeypatch):
    monkeypatch.delenv("TIKTOK_ADS_IN_CHECK", raising=False)
    assert tiktok_ads_in_check() is False


def test_the_flag_accepts_the_usual_truthy_spellings(monkeypatch):
    for value in ("1", "true", "YES", "on"):
        monkeypatch.setenv("TIKTOK_ADS_IN_CHECK", value)
        assert tiktok_ads_in_check() is True
    for value in ("0", "false", "off", ""):
        monkeypatch.setenv("TIKTOK_ADS_IN_CHECK", value)
        assert tiktok_ads_in_check() is False


def test_off_skips_the_silentflow_actor_and_still_reports_a_line(monkeypatch):
    from competitors import tiktok_ads

    monkeypatch.delenv("TIKTOK_ADS_IN_CHECK", raising=False)
    monkeypatch.delenv("ADYNTEL_ENABLED", raising=False)
    sweep = MagicMock(side_effect=AssertionError("the silentflow actor must not be launched"))
    monkeypatch.setattr(tiktok_ads, "sweep_for_check", sweep)

    status = run_tiktok_ads_step(MagicMock())

    sweep.assert_not_called()
    assert status["silentflow"]["skipped"] == "TIKTOK_ADS_IN_CHECK is off"
    assert status["cost_usd"] == 0.0
    assert any("TIKTOK_ADS_IN_CHECK is off" in line for line in status["lines"])


def test_on_runs_the_silentflow_actor(monkeypatch):
    from competitors import tiktok_ads

    monkeypatch.setenv("TIKTOK_ADS_IN_CHECK", "1")
    monkeypatch.delenv("TIKTOK_ADS_ENABLED", raising=False)
    payload = {
        "source": "TikTok brand search", "mode": "brand_search", "runs": 1,
        "keywords": 2, "matched": 0, "stored": 0, "competitors_with_ads": 0,
        "cost_usd": 0.02,
    }
    sweep = MagicMock(return_value=payload)
    monkeypatch.setattr(tiktok_ads, "sweep_for_check", sweep)

    status = run_tiktok_ads_step(MagicMock())

    sweep.assert_called_once()
    assert status["silentflow"] == payload
    assert status["cost_usd"] == 0.02

def test_adyntel_is_called_with_the_keyword_db(monkeypatch):
    from unittest.mock import MagicMock
    from competitors import adyntel_tiktok
    from competitors.check_run import run_tiktok_ads_step

    monkeypatch.delenv("TIKTOK_ADS_IN_CHECK", raising=False)
    monkeypatch.setattr(adyntel_tiktok, "enabled", lambda: True)
    run = MagicMock(return_value={"source": "Adyntel", "credits": 0})
    monkeypatch.setattr(adyntel_tiktok, "run", run)
    monkeypatch.setattr(adyntel_tiktok, "status_line", lambda payload: "Adyntel: ok")
    db = MagicMock()

    run_tiktok_ads_step(db)

    run.assert_called_once_with(db=db)
