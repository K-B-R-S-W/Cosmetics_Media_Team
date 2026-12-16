"""Per-company prompts and rules: the original company is untouched, another company is isolated."""
import re
from pathlib import Path

import pytest

from agents import ai_suggestions, brand, classifier, rules_lookup
from config import company_profile
from preprocessor import qc_checks, transcribe

PROMPTS = Path(__file__).resolve().parent.parent / "prompts"
PROFILE = {
    "name": "Acme Vitamins",
    "sector": "dietary supplement",
    "categories": [{"key": "vitamins", "description": "vitamins and minerals"},
                   {"key": "protein", "description": "protein powders"}],
    "transcript_hint": "collagen, whey",
    "claim_rules": "- Never say a product cures an illness.",
    "websites": ["acme.example"],
    "own_watermark_texts": ["Acme Vitamins"],
    "brand_catalog": ["Swisse", "Blackmores"],
}


def _use(monkeypatch, profile):
    company_profile.clear_cache()
    monkeypatch.setattr(company_profile, "get_profile", lambda: profile)
    monkeypatch.setattr(brand, "get_profile", lambda: profile)
    monkeypatch.setattr(transcribe, "get_profile", lambda: profile)


@pytest.mark.parametrize("path", sorted(PROMPTS.glob("*.txt")), ids=lambda p: p.name)
def test_original_company_prompts_are_unchanged(monkeypatch, path):
    _use(monkeypatch, None)
    text = path.read_text(encoding="utf-8")
    assert company_profile.localise(text) == text
    assert company_profile.localise(text, for_format=True) == text


@pytest.mark.parametrize("path", sorted(PROMPTS.glob("*.txt")), ids=lambda p: p.name)
def test_another_company_never_sees_the_original_company(monkeypatch, path):
    _use(monkeypatch, PROFILE)
    text = path.read_text(encoding="utf-8")
    if path.name == "classifier_prompt.txt":
        text = classifier.prompt_template()
    else:
        text = company_profile.localise(text)
    assert not re.search(r"cosmetic|skincare|makeup|lipstick|fragrance", text, re.I)


def test_classifier_uses_the_company_categories(monkeypatch):
    _use(monkeypatch, PROFILE)
    prompt = classifier.prompt_template().format(transcript="hi")
    assert "vitamins | protein | general" in prompt
    assert classifier.valid_product_categories() == {"vitamins", "protein", "general"}
    _use(monkeypatch, None)
    assert classifier.prompt_template() == classifier._PROMPT_TEMPLATE
    assert classifier.valid_product_categories() == classifier.VALID_PRODUCT_CATEGORIES


def test_braces_in_a_company_name_do_not_break_formatting(monkeypatch):
    _use(monkeypatch, {"name": "Odd {Name}"})
    assert company_profile.localise("For Cosmetics.lk: {x}", for_format=True).format(x=1) == "For Odd {Name}: 1"


def test_transcript_hint(monkeypatch):
    _use(monkeypatch, PROFILE)
    assert transcribe.prompt_hint() == "collagen, whey"
    _use(monkeypatch, None)
    assert transcribe.prompt_hint() == transcribe.COSMETICS_PROMPT_HINT


def test_settings_rules_reach_the_brand_reviewer(monkeypatch):
    _use(monkeypatch, PROFILE)
    seen = {}

    def fake(prompt, **_):
        seen["prompt"] = prompt
        return {"findings": []}

    monkeypatch.setattr(brand, "call_gemini", fake)
    rules = {"brand_rules": {"prohibited_claims": "burns fat", "mandatory_cta": "Link in bio",
                             "transformation_disclaimer": "Results vary."}}
    brand.review_brand([], "hello", rules)
    for expected in ("burns fat", "Link in bio", "Results vary.", "cures an illness", "Acme Vitamins"):
        assert expected in seen["prompt"]
    assert "Cosmetics" not in seen["prompt"]


def test_no_rules_means_no_compliance_block(monkeypatch):
    _use(monkeypatch, None)
    assert brand.compliance_block({}) == ""


def _finding(title, kind=None, start=1.0):
    row = {"title": title, "evidence": "Says guaranteed results, link in bio.", "timestamp_start_sec": start}
    return {**row, "kind": kind} if kind else row


def test_claim_findings_survive_the_never_raise_filter():
    kept, dropped = ai_suggestions.build_ai_suggestions_with_drops(
        [_finding("Remove the guaranteed claim", "claim"), _finding("Remove the guaranteed claim")],
        agent="brand",
    )
    assert [row.get("kind") for row in kept] == ["claim"]
    assert sum(dropped.values()) == 1


def test_only_the_brand_reviewer_can_raise_a_claim():
    kept, _ = ai_suggestions.build_ai_suggestions_with_drops(
        [_finding("Remove the guaranteed claim", "claim")], agent="visual",
    )
    assert kept == []


def test_claims_are_not_crowded_out_by_the_three_item_cap():
    tips = [{"agent": "visual", "title": t, "evidence": t, "timestamp_start_sec": i * 10.0,
             "timestamp_end_sec": i * 10.0 + 1}
            for i, t in enumerate(["Brighten opening shot", "Trim long intro", "Steady final frame", "Enlarge price tag"])]
    claim = {"agent": "brand", "kind": "claim", "title": "Remove cure wording",
             "evidence": "says cures", "timestamp_start_sec": 90.0, "timestamp_end_sec": 91.0}
    kept = ai_suggestions.dedupe_ai_suggestions(tips + [claim])
    assert sum(row.get("kind") == "claim" for row in kept) == 1
    assert sum(row.get("kind") != "claim" for row in kept) == 3


def test_another_company_never_loads_rules_json(monkeypatch):
    _use(monkeypatch, PROFILE)
    monkeypatch.setattr(rules_lookup, "_cached_rules", None)

    def no_db():
        raise RuntimeError("no database")

    monkeypatch.setattr("db.client.get_db", no_db)
    assert rules_lookup.load_rules(force_refresh=True) == {}


def test_qc_config_uses_the_company_contacts_and_catalogues(monkeypatch):
    _use(monkeypatch, PROFILE)
    config = qc_checks.load_thresholds()
    assert config["allowed_contacts"]["websites"] == ["acme.example"]
    assert config["allowed_contacts"]["phones"] == []
    assert config["allowed_contacts"]["watermark_names"]
    assert config["approved_phrases"] == []
    brands, terms = qc_checks.load_catalogues(config)
    assert [row["entry"] for row in brands] == ["Swisse", "Blackmores"]
    assert terms == []


def test_qc_config_is_unchanged_for_the_original_company(monkeypatch):
    _use(monkeypatch, None)
    config = qc_checks.load_thresholds()
    assert config == qc_checks.load_thresholds(qc_checks.THRESHOLDS_PATH)


@pytest.mark.parametrize(("key", "other"), [("", False), ("cosmetics", False), ("cosmetics-lk", False), ("acme", True)])
def test_company_key(monkeypatch, key, other):
    monkeypatch.setenv("COMPANY_KEY", key)
    assert company_profile.is_other_company_env() is other


def test_unreadable_profile_for_another_company_is_still_not_the_original(monkeypatch):
    monkeypatch.setenv("COMPANY_KEY", "acme")
    monkeypatch.setenv("BRAND_NAME", "Acme Vitamins")
    monkeypatch.setattr(company_profile, "_read_row", lambda: None)
    company_profile.clear_cache()
    assert company_profile.get_profile() == {"name": "Acme Vitamins"}
    company_profile.clear_cache()


def test_own_account_label(monkeypatch):
    from scrapers import own_account

    _use(monkeypatch, None)
    assert own_account.own_account_label() == "cosmetics.lk"
    _use(monkeypatch, PROFILE)
    assert own_account.own_account_label() == "acme.example"


def test_legacy_scheduler_has_no_jobs_for_another_company(monkeypatch):
    from scrapers import scheduler

    monkeypatch.delenv("SCRAPER_JOBS", raising=False)
    _use(monkeypatch, None)
    assert scheduler.get_jobs() == scheduler.DEFAULT_JOBS
    _use(monkeypatch, PROFILE)
    assert scheduler.get_jobs() == []


def test_report_pdf_picks_the_own_row_by_company(monkeypatch):
    from export import competitor_report_pdf as pdf

    _use(monkeypatch, None)
    assert pdf._is_own_brand({"name": "Cosmetics.lk"})
    assert pdf._market_label() == "Sri Lanka cosmetics market"
    _use(monkeypatch, PROFILE)
    assert not pdf._is_own_brand({"name": "Cosmetics.lk"})
    assert pdf._is_own_brand({"name": "Acme Vitamins"})
    assert pdf._is_own_brand({"name": "anything", "is_own": True})
    assert pdf._market_label() == "Sri Lanka dietary supplement market"


def test_tiktok_sweep_has_the_beauty_filter_only_for_the_original_company(monkeypatch):
    from competitors import tiktok_ads

    _use(monkeypatch, None)
    assert all(row["industries"] == [tiktok_ads.BEAUTY_INDUSTRY_ID] for row in tiktok_ads.sweep_inputs())
    _use(monkeypatch, PROFILE)
    assert all("industries" not in row for row in tiktok_ads.sweep_inputs())
