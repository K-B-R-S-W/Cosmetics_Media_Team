"""Parity between the test-only Python oracle (product_intel/kpi.py) and the
production KPI implementation (frontend kpi.js).

The API computes KPIs in JavaScript; kpi.py exists only as an independent
oracle for backend tests. This test runs both on one fixture and fails on any
difference, so the oracle cannot drift from the code that ships.

It imports the JS module with Node and calls it; skip if Node is unavailable.
"""

from __future__ import annotations

import json
import shutil
import subprocess
from pathlib import Path

import pytest

from product_intel.kpi import compute_kpis

FIXTURE = Path(__file__).parent / "fixtures" / "product_intel" / "kpi_parity_scenario.json"
FRONTEND = Path(__file__).resolve().parents[2] / "frontend"


def _python_kpis(scenario: dict, trust_mode: str) -> dict:
    matches_by_own: dict[str, list[dict]] = {}
    for match in scenario["matches"]:
        matches_by_own.setdefault(str(match["own_variant_id"]), []).append(match)
    offers_by_id = {str(offer["id"]): offer for offer in scenario["offers"]}
    result = compute_kpis(
        scenario["own_variants"],
        matches_by_own,
        offers_by_id,
        trust_mode=trust_mode,
        store_health=scenario["store_health"],
        store_ids=scenario["store_ids"],
        exclusion_reasons=scenario["exclusion_reasons"],
    )
    return {
        "totals": result["totals"],
        "matching_coverage": result["matching_coverage"],
        "price_position": result["price_position"],
        "competitor_price_index": result["competitor_price_index"],
    }


def _js_kpis(scenario: dict, trust_mode: str) -> dict:
    node = shutil.which("node")
    if node is None:
        pytest.skip("node is not available")
    script = """
import { computeKpis } from "./src/lib/productIntel/kpi.js";
const scenario = JSON.parse(process.env.KPI_SCENARIO);
const trustMode = process.env.KPI_TRUST_MODE;
const matchesByOwn = {};
for (const match of scenario.matches) {
  (matchesByOwn[String(match.own_variant_id)] ||= []).push(match);
}
const offersById = Object.fromEntries(scenario.offers.map((offer) => [String(offer.id), offer]));
const result = computeKpis(scenario.own_variants, matchesByOwn, offersById, {
  trustMode,
  storeHealth: scenario.store_health,
  storeIds: scenario.store_ids,
  exclusionReasons: scenario.exclusion_reasons,
  now: new Date("2026-11-25T00:00:00Z"),
});
console.log(JSON.stringify({
  totals: result.totals,
  matching_coverage: result.matching_coverage,
  price_position: result.price_position,
  competitor_price_index: result.competitor_price_index,
}));
"""
    import os

    env = dict(os.environ)
    env["KPI_SCENARIO"] = json.dumps(scenario)
    env["KPI_TRUST_MODE"] = trust_mode
    completed = subprocess.run(
        [node, "--input-type=module", "-e", script],
        cwd=FRONTEND,
        capture_output=True,
        text=True,
        timeout=120,
        env=env,
    )
    assert completed.returncode == 0, completed.stderr[-800:]
    return json.loads(completed.stdout.strip().splitlines()[-1])


@pytest.mark.parametrize("trust_mode", ["strict", "expanded"])
def test_python_oracle_matches_the_shipped_js_implementation(trust_mode):
    """Both values are exercised because the system has one mode.

    `expanded` is the legacy parameter an old bookmark can still carry; it must
    produce exactly the same result as `strict`, in Python and in JavaScript.
    """
    scenario = json.loads(FIXTURE.read_text(encoding="utf-8"))
    python_result = _python_kpis(scenario, trust_mode)
    js_result = _js_kpis(scenario, trust_mode)
    assert python_result["totals"] == js_result["totals"], trust_mode
    assert python_result["matching_coverage"] == js_result["matching_coverage"], trust_mode
    assert python_result["price_position"] == js_result["price_position"], trust_mode
    assert (
        python_result["competitor_price_index"] == js_result["competitor_price_index"]
    ), trust_mode


def test_a_legacy_expanded_parameter_is_identical_to_strict():
    scenario = json.loads(FIXTURE.read_text(encoding="utf-8"))
    strict = _python_kpis(scenario, "strict")
    expanded = _python_kpis(scenario, "expanded")
    assert strict == expanded


def test_the_oracle_and_js_agree_on_the_verification_breakdown():
    node = shutil.which("node")
    if node is None:
        pytest.skip("node is not available")
    scenario = json.loads(FIXTURE.read_text(encoding="utf-8"))
    matches_by_own: dict[str, list[dict]] = {}
    for match in scenario["matches"]:
        matches_by_own.setdefault(str(match["own_variant_id"]), []).append(match)
    offers_by_id = {str(offer["id"]): offer for offer in scenario["offers"]}
    result = compute_kpis(
        scenario["own_variants"],
        matches_by_own,
        offers_by_id,
        store_health=scenario["store_health"],
        store_ids=scenario["store_ids"],
        exclusion_reasons=scenario["exclusion_reasons"],
    )
    script = """
import { computeKpis } from "./src/lib/productIntel/kpi.js";
const scenario = JSON.parse(process.env.KPI_SCENARIO);
const matchesByOwn = {};
for (const match of scenario.matches) {
  (matchesByOwn[String(match.own_variant_id)] ||= []).push(match);
}
const offersById = Object.fromEntries(scenario.offers.map((offer) => [String(offer.id), offer]));
const result = computeKpis(scenario.own_variants, matchesByOwn, offersById, {
  storeHealth: scenario.store_health,
  storeIds: scenario.store_ids,
  exclusionReasons: scenario.exclusion_reasons,
  now: new Date("2026-11-25T00:00:00Z"),
});
console.log(JSON.stringify(result.verification));
"""
    import os

    env = dict(os.environ)
    env["KPI_SCENARIO"] = json.dumps(scenario)
    completed = subprocess.run(
        [node, "--input-type=module", "-e", script],
        cwd=FRONTEND,
        capture_output=True,
        text=True,
        timeout=120,
        env=env,
    )
    assert completed.returncode == 0, completed.stderr[-800:]
    js_verification = json.loads(completed.stdout.strip().splitlines()[-1])
    assert result["verification"] == js_verification


def test_the_oracle_is_imported_only_by_tests():
    """If product code imports kpi.py, the oracle is no longer independent."""
    package = Path(__file__).resolve().parents[1]
    offenders = []
    for path in package.rglob("*.py"):
        if "tests" in path.parts or "__pycache__" in path.parts:
            continue
        text = path.read_text(encoding="utf-8", errors="ignore")
        if "product_intel.kpi" in text or "product_intel import kpi" in text:
            offenders.append(str(path.relative_to(package)))
    assert offenders == [], offenders
