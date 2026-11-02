"""P3.3 B2 (A6): product names normalise against rules.json.

The 32 spelling variants are the same ones the A6 harness probe uses, so a fix
here is a fix for the probe.
"""

from __future__ import annotations

import importlib.util
import json
from pathlib import Path
from unittest.mock import patch

from agents.brand import review_brand
from agents.rules_lookup import find_product_rules, normalise_product_name

REPO_ROOT = Path(__file__).resolve().parents[2]
RULES = json.loads((REPO_ROOT / "backend" / "rules.json").read_text(encoding="utf-8"))


def _load_harness():
    spec = importlib.util.spec_from_file_location(
        "run_golden_under_test_a6", REPO_ROOT / "eval" / "run_golden.py"
    )
    module = importlib.util.module_from_spec(spec)
    assert spec.loader is not None
    spec.loader.exec_module(module)
    return module


harness = _load_harness()


def test_normalise_product_name_drops_case_spaces_and_punctuation():
    assert normalise_product_name("Brightening-Serum") == "brighteningserum"
    assert normalise_product_name("  BrighteningSerum  ") == "brighteningserum"
    assert normalise_product_name("SunscreenSPF50") == "sunscreenspf50"
    assert normalise_product_name(None) == ""


def test_every_probe_variant_resolves_to_its_own_product():
    checked = 0
    for product in RULES["products"]:
        for name in product["product_names"]:
            for variant in harness.product_name_variants(name):
                assert find_product_rules(RULES, variant) is product, (name, variant)
                checked += 1

    assert checked == 32


def test_a_genuinely_different_product_does_not_resolve():
    assert find_product_rules(RULES, "Hydrating Toner 200ml") is None
    assert find_product_rules(RULES, "Retinol Night Cream") is None
    assert find_product_rules(RULES, "") is None


def test_the_brand_agent_drops_a_wrong_product_finding_for_a_spelling_variant():
    payload = {"findings": [{
        "title": "Wrong product",
        "description": "The video shows the wrong product: brightening-serum, not the listed one.",
        "severity": "must_fix",
        "timestamp_start_sec": 4.0,
        "timestamp_end_sec": 6.0,
    }]}

    with patch("agents.brand.call_gemini", return_value=payload):
        result = review_brand([], "probe transcript", RULES)

    assert result["findings"] == []
    assert result["warnings"] == []


def test_the_brand_agent_keeps_a_finding_about_a_product_that_is_not_in_rules():
    payload = {"findings": [{
        "title": "Wrong product",
        "description": "A competitor hydrating toner is shown instead of a Cosmetics.lk product.",
        "severity": "must_fix",
    }]}

    with patch("agents.brand.call_gemini", return_value=payload):
        result = review_brand([], "probe transcript", RULES)

    assert [finding["title"] for finding in result["findings"]] == ["Wrong product"]
    assert result["warnings"] == []


def test_a_normal_brand_finding_is_untouched():
    payload = {"findings": [{
        "title": "Price not verifiable",
        "description": "No on-screen price for Sunscreen SPF50 could be read.",
        "severity": "recommended",
    }]}

    with patch("agents.brand.call_gemini", return_value=payload):
        result = review_brand([], "probe transcript", RULES)

    assert [finding["title"] for finding in result["findings"]] == ["Price not verifiable"]
