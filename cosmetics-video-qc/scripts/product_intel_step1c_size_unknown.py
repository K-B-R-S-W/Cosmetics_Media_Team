"""1c.3: classify the 102 size_unknown pending rows by cause.

READ ONLY. Applies nothing; only a parser bug fix may be applied later.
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
from product_intel.matching import (  # noqa: E402
    _sizes,
    _unit_family,
    exact_name_match,
    size_text,
)
from product_intel.normalise import parse_sizes  # noqa: E402

OUT = Path("E:/kilo-tmp/checkpoint12")


def _parseable_from_text(row: dict) -> bool:
    """Would the size parser recover a size from the title/variant/description?"""
    for field in ("title", "variant_text", "size_text"):
        value = row.get(field)
        if value and parse_sizes(str(value)):
            return True
    return False


def main() -> int:
    experiments.set_flags(
        unit_label_rule="label_noise",
        title_normalisation="v2",
        bundle_set_rule=True,
        edition_match_rule=True,
        descriptor_match_rule=True,
    )
    variants = {str(r.get("id")): r for r in repo.select_all(repo.OWN_VARIANTS)}
    offers = {str(r.get("id")): r for r in repo.select_all(repo.OFFERS)}
    stores = {str(r.get("id")): r for r in repo.list_stores(enabled_only=False)}
    matches = repo.select_all(repo.MATCHES)

    rows = []
    causes: Counter = Counter()
    per_store: dict[str, Counter] = defaultdict(Counter)
    for match in matches:
        if str(match.get("state")) != "pending" or str(match.get("decision_detail")) != "size_unknown":
            continue
        ours = variants.get(str(match.get("own_variant_id"))) or {}
        theirs = offers.get(str(match.get("offer_id"))) or {}
        store = (stores.get(str(match.get("store_id"))) or {}).get("domain") or "?"
        our_sizes = _sizes(ours)
        their_sizes = _sizes(theirs)
        our_recoverable = not our_sizes and _parseable_from_text(ours)
        their_recoverable = not their_sizes and _parseable_from_text(theirs)
        our_families = {_unit_family(size) for size in our_sizes if size.get("unit")}
        their_families = {_unit_family(size) for size in their_sizes if size.get("unit")}
        our_families.discard("")
        their_families.discard("")

        if not our_sizes and our_recoverable:
            cause = "our_size_parseable_from_text"
        elif not their_sizes and their_recoverable:
            cause = "their_size_parseable_from_text"
        elif not our_sizes and not their_sizes:
            cause = "neither_side_states_a_size"
        elif not our_sizes:
            cause = "no_size_on_our_side"
        elif not their_sizes:
            cause = "no_size_on_their_side"
        elif our_families and their_families and not (our_families & their_families):
            cause = "unit_class_differs"
        elif not our_families or not their_families:
            cause = "unparseable_unit"
        else:
            cause = "other"

        causes[cause] += 1
        per_store[store][cause] += 1
        rows.append(
            {
                "match_id": str(match.get("id")),
                "store": store,
                "cause": cause,
                "ours": ours.get("title"),
                "theirs": theirs.get("title"),
                "our_size": size_text(ours),
                "their_size": size_text(theirs),
                "our_size_value": ours.get("size_value"),
                "their_size_value": theirs.get("size_value"),
                "their_variant_text": theirs.get("variant_text"),
                "exact_name": exact_name_match(ours, theirs),
            }
        )

    examples = {}
    for cause in causes:
        examples[cause] = [row for row in rows if row["cause"] == cause][:5]

    payload = {
        "rows": len(rows),
        "causes": dict(causes),
        "per_store": {store: dict(counts) for store, counts in sorted(per_store.items())},
        "examples": examples,
        "proposals": {
            "their_size_parseable_from_text": {
                "fix": "parser bug: the size is in the title but was not parsed at ingest",
                "needs_rule_decision": False,
                "would_resolve": causes.get("their_size_parseable_from_text", 0),
            },
            "our_size_parseable_from_text": {
                "fix": "parser bug on our own catalogue rows",
                "needs_rule_decision": False,
                "would_resolve": causes.get("our_size_parseable_from_text", 0),
            },
            "no_size_on_their_side": {
                "fix": "the existing 0.6a rule-2 (size_not_stated) confirms when the name is identical and exactly one own variant has that name",
                "needs_rule_decision": True,
                "would_resolve": causes.get("no_size_on_their_side", 0),
            },
            "no_size_on_our_side": {
                "fix": "our catalogue row states no size; needs the own product to be corrected",
                "needs_rule_decision": True,
                "would_resolve": 0,
            },
            "unit_class_differs": {
                "fix": "the unit-label rule already decides this when names are identical; these names differ",
                "needs_rule_decision": True,
                "would_resolve": 0,
            },
            "neither_side_states_a_size": {
                "fix": "nothing to compare; a person must decide",
                "needs_rule_decision": True,
                "would_resolve": 0,
            },
            "unparseable_unit": {
                "fix": "add the unit to the parser",
                "needs_rule_decision": False,
                "would_resolve": causes.get("unparseable_unit", 0),
            },
        },
    }
    OUT.mkdir(parents=True, exist_ok=True)
    path = OUT / "size_unknown.json"
    path.write_text(json.dumps(payload, indent=2, ensure_ascii=False), encoding="utf-8")
    print(json.dumps({"rows": payload["rows"], "causes": payload["causes"]}, indent=2))
    print("written", path)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
