"""0c.3 helper: the effect of switching the unit-label rule on, measured
against the pairs the LEGACY rule calls a unit-type conflict.

READ ONLY. Nothing in the database carries `unit_type_conflict` (that outcome was
held and never applied), so the comparison has to be computed: decide every row
under the legacy rule, then under the D2 rule set, and report where the verdict
changes.
"""

from __future__ import annotations

import json
import sys
from collections import Counter, defaultdict
from pathlib import Path

BACKEND = Path(__file__).resolve().parents[1] / "backend"
sys.path.insert(0, str(BACKEND))

from dotenv import load_dotenv  # noqa: E402

load_dotenv(BACKEND / ".env")

from product_intel import experiments  # noqa: E402
from product_intel import repository as repo  # noqa: E402
from product_intel.auto_rules import apply_rules, candidate_counts  # noqa: E402
from product_intel.matching import size_text  # noqa: E402

OUT = Path("E:/kilo-tmp/checkpoint11b3")


def _decide(matches, variants, offers, counts, *, unit_rule, title_rule, bundle, edition):
    experiments.set_flags(
        unit_label_rule=unit_rule,
        title_normalisation=title_rule,
        bundle_set_rule=bundle,
        edition_match_rule=edition,
    )
    out = {}
    for match in matches:
        ours = variants.get(str(match.get("own_variant_id"))) or {}
        theirs = offers.get(str(match.get("offer_id"))) or {}
        outcome = apply_rules(match, own_variant=ours, offer=theirs, store_candidates=counts)
        out[str(match.get("id"))] = (outcome.action, outcome.detail or outcome.reason, outcome.rule)
    return out


def main() -> int:
    stores = {str(r.get("id")): r for r in repo.list_stores(enabled_only=False)}
    domains = {sid: r.get("domain") for sid, r in stores.items()}
    variants = {str(r.get("id")): r for r in repo.select_all(repo.OWN_VARIANTS)}
    offers = {str(r.get("id")): r for r in repo.select_all(repo.OFFERS)}
    matches = repo.select_all(repo.MATCHES)
    counts = candidate_counts(matches, variants)

    legacy = _decide(
        matches, variants, offers, counts,
        unit_rule="legacy", title_rule="v1", bundle=False, edition=False,
    )
    d2 = _decide(
        matches, variants, offers, counts,
        unit_rule="label_noise", title_rule="v2", bundle=True, edition=True,
    )
    experiments.set_flags(
        unit_label_rule="legacy", title_normalisation="v1",
        bundle_set_rule=False, edition_match_rule=False,
    )

    transitions = Counter()
    examples: dict[str, list[dict]] = defaultdict(list)
    affected_rows = 0
    for match in matches:
        mid = str(match.get("id"))
        old = legacy.get(mid)
        new = d2.get(mid)
        if not old or not new or old == new:
            continue
        # Only rows whose LEGACY verdict was a unit-type conflict interest us.
        if old[1] != "unit_type_conflict":
            continue
        affected_rows += 1
        key = f"{old[0]}:{old[1]} -> {new[0]}:{new[1]}"
        transitions[key] += 1
        if len(examples[key]) < 15:
            ours = variants.get(str(match.get("own_variant_id"))) or {}
            theirs = offers.get(str(match.get("offer_id"))) or {}
            examples[key].append(
                {
                    "store": domains.get(str(match.get("store_id"))) or "?",
                    "ours": ours.get("title"),
                    "theirs": theirs.get("title"),
                    "our_size": size_text(ours),
                    "their_size": size_text(theirs),
                }
            )

    payload = {
        "rows_that_were_unit_type_conflict_under_legacy": affected_rows,
        "transitions": dict(transitions),
        "examples": dict(examples),
    }
    path = OUT / "unit_label_effect.json"
    path.write_text(json.dumps(payload, indent=2, ensure_ascii=False), encoding="utf-8")
    print(json.dumps({"affected": affected_rows, "transitions": dict(transitions)}, indent=2))
    print("written", path)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
