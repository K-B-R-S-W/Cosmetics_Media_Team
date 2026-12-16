"""Another company never gets Cosmetics' competitors, brands, aliases or SKU rule."""

from __future__ import annotations

import re
from pathlib import Path
from unittest.mock import MagicMock

import pytest

from config import company_profile
from db import seed, seed_website_domains
from product_intel import company_vocab, known_brands, new_product, normalise, repository

ROOT = Path(__file__).resolve().parents[2]
PROFILE = {"name": "Other Co", "websites": ["otherco.lk"],
           "brand_catalog": ["Other Co", "otherco.lk", "Optimum Nutrition | ON", "BB Lab"]}


@pytest.fixture
def other(monkeypatch):
    monkeypatch.setenv("COMPANY_KEY", "other-co")
    monkeypatch.setattr(company_profile, "get_profile", lambda: PROFILE)
    monkeypatch.setattr(company_vocab, "store_tokens",
                        lambda: company_vocab.tokens_for_domains(["healthshop.lk"]))


@pytest.fixture(params=[None, "cosmetics"])
def original(request, monkeypatch):
    if request.param:
        monkeypatch.setenv("COMPANY_KEY", request.param)
    else:
        monkeypatch.delenv("COMPANY_KEY", raising=False)


def _db(company=None):
    db = MagicMock()
    rows = [{"value": {"key": company}}] if company else []
    db.table.return_value.select.return_value.eq.return_value.limit.return_value.execute.return_value.data = rows
    db.table.return_value.select.return_value.execute.return_value.count = 0
    return db


# ---------------------------------------------------------------- seed scripts

def test_competitor_seed_refuses_another_companys_environment(other):
    db = _db()
    assert seed.seed_competitors(db) == 0
    db.table.return_value.upsert.assert_not_called()


def test_competitor_seed_refuses_another_companys_database_even_with_no_env(monkeypatch):
    monkeypatch.delenv("COMPANY_KEY", raising=False)
    db = _db("supplement-vault")
    assert seed.seed_competitors(db) == 0
    db.table.return_value.upsert.assert_not_called()


def test_competitor_seed_still_works_for_the_original_company(original):
    db = _db("cosmetics")
    assert seed.seed_competitors(db) > 0
    db.table.return_value.upsert.assert_called_once()


def test_website_seed_refuses_another_companys_database(monkeypatch):
    monkeypatch.delenv("COMPANY_KEY", raising=False)
    monkeypatch.setattr(seed_website_domains, "get_db", lambda: _db("supplement-vault"))
    save = MagicMock()
    monkeypatch.setattr(seed_website_domains, "save_competitors", save)
    assert seed_website_domains.main(["--apply"]) == 1
    save.assert_not_called()


# ------------------------------------------------------------- Product Intel

def test_other_company_priority_brands_are_its_own(other, monkeypatch):
    monkeypatch.setattr(repository, "_data", lambda _r: [])
    assert repository.get_priority_brands(db=MagicMock()) == ["optimumnutrition", "bblab"]


def test_original_priority_brands_unchanged(original, monkeypatch):
    monkeypatch.setattr(repository, "_data", lambda _r: [])
    assert "cerave" in repository.get_priority_brands(db=MagicMock())


def test_other_company_title_vocabulary_has_no_beauty_brands(other):
    keys = {key for _form, key, _label in known_brands.build_known_brands([])}
    assert keys == {"optimumnutrition", "bblab"}


def test_original_title_vocabulary_unchanged(original):
    keys = {key for _form, key, _label in known_brands.build_known_brands([])}
    assert {"cerave", "cosrx", "spaceylon", "dove"} <= keys


def test_other_company_brand_keys_skip_built_in_spellings_and_stores(other):
    assert normalise.brand_key("Ordinary") == "ordinary"
    assert normalise.brand_key("Janet") == "janet"
    assert normalise.brand_key("HealthShop.lk") == ""


def test_original_brand_keys_unchanged(original):
    assert normalise.brand_key("Ordinary") == "theordinary"
    assert normalise.brand_key("Janet") == ""


def test_other_company_brand_spellings_carry_no_built_ins(other):
    spellings = new_product._brand_spellings({"theordinary"})
    assert "ordinary" not in spellings and "janet" not in spellings
    assert "healthshop" in spellings


ROWS = [{"alias_key": "k", "canonical_key": "ksecret"}, {"alias_key": "on", "canonical_key": "optimumnutrition"}]
RULES = [{"rule_key": "bundle_sku_prefix"}, {"rule_key": "zero_or_missing_price"}]


def test_other_company_ignores_seeded_aliases_and_the_bu_rule(other, monkeypatch):
    monkeypatch.setattr(repository, "_data", lambda _r: list(ROWS))
    assert repository.list_brand_aliases(db=MagicMock()) == [ROWS[1]]
    monkeypatch.setattr(repository, "_data", lambda _r: list(RULES))
    assert repository.list_exclusion_rules(db=MagicMock()) == [RULES[1]]


def test_original_keeps_seeded_aliases_and_the_bu_rule(original, monkeypatch):
    monkeypatch.setattr(repository, "_data", lambda _r: list(ROWS))
    assert repository.list_brand_aliases(db=MagicMock()) == ROWS
    monkeypatch.setattr(repository, "_data", lambda _r: list(RULES))
    assert repository.list_exclusion_rules(db=MagicMock()) == RULES


# ------------------------------------------------- the list cannot drift

def test_seeded_alias_list_matches_the_migrations():
    found = set()
    for name in ("migration_036_product_intel_matching.sql",
                 "migration_046_product_intel_brand_aliases.sql",
                 "migration_047_product_intel_brand_repair.sql"):
        sql = (ROOT / "backend" / "db" / name).read_text(encoding="utf-8")
        for block in re.findall(r"INSERT INTO public\.product_intel_brand_aliases.*?ON CONFLICT", sql, re.S):
            found |= set(re.findall(r"\('([a-z0-9]+)',\s*'([a-z0-9]+)'\)", block))
    assert found == set(company_vocab.SEEDED_ALIASES)


def test_frontend_mirror_matches():
    js = (ROOT / "frontend/src/lib/productIntel/companyVocab.js").read_text(encoding="utf-8")
    block = js.split("SEEDED_ALIASES = [", 1)[1].split("];", 1)[0]
    assert set(re.findall(r'\["([a-z0-9]+)", "([a-z0-9]+)"\]', block)) == set(company_vocab.SEEDED_ALIASES)
    for rule in company_vocab.ORIGINAL_ONLY_RULES:
        assert f'"{rule}"' in js
