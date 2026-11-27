"""CHECKPOINT 11B-2: the before/after numbers for the report (READ ONLY).

Prints:
  * matches by state and decision, overall and per store;
  * the dry-run outcomes of the held rules, per store;
  * Strict coverage and the price index, before/after the proposed rules;
  * tracked URLs per custom store.

Nothing is written to the database. A JSON copy goes to E:/kilo-tmp.
"""

from __future__ import annotations

import json
import statistics
import sys
from collections import Counter, defaultdict
from pathlib import Path

BACKEND = Path(__file__).resolve().parents[1] / "backend"
sys.path.insert(0, str(BACKEND))

from dotenv import load_dotenv  # noqa: E402

load_dotenv(BACKEND / ".env")

from product_intel import repository as repo  # noqa: E402
from product_intel.auto_rules import apply_rules, candidate_counts  # noqa: E402
from product_intel.matching import accepts_match  # noqa: E402

OUT = Path("E:/kilo-tmp/checkpoint11b2")


def main() -> int:
    stores = {str(row.get("id")): row for row in repo.list_stores(enabled_only=False)}
    domains = {sid: row.get("domain") for sid, row in stores.items()}
    variants = {str(row.get("id")): row for row in repo.select_all(repo.OWN_VARIANTS)}
    offers = {str(row.get("id")): row for row in repo.select_all(repo.OFFERS)}
    matches = repo.select_all(repo.MATCHES)
    events = repo.select_all(repo.EVENTS)

    by_state = Counter(str(row.get("state") or "") for row in matches)
    by_detail = Counter(str(row.get("decision_detail") or row.get("reason") or "") for row in matches)
    per_store_state: dict[str, Counter] = defaultdict(Counter)
    for row in matches:
        per_store_state[domains.get(str(row.get("store_id"))) or "?"][str(row.get("state") or "")] += 1

    # Dry run of the held rules: what each would add.
    counts = candidate_counts(matches, variants)
    held = Counter()
    held_by_store: dict[str, Counter] = defaultdict(Counter)
    for match in matches:
        if str(match.get("state")) not in ("pending", "rejected"):
            continue
        if match.get("reviewed_by"):
            continue
        ours = variants.get(str(match.get("own_variant_id"))) or {}
        theirs = offers.get(str(match.get("offer_id"))) or {}
        if not ours or not theirs:
            continue
        outcome = apply_rules(match, own_variant=ours, offer=theirs, store_candidates=counts)
        if outcome.action == "none":
            continue
        detail = outcome.detail or outcome.reason or "?"
        held[(outcome.action, detail)] += 1
        held_by_store[domains.get(str(match.get("store_id"))) or "?"][(outcome.action, detail)] += 1

    # Strict coverage and price index, as the dashboard computes them.
    our_price = {str(row.get("id")): float(row.get("effective_price_lkr") or 0) for row in variants.values()}

    def coverage(accepted_ids: set[str]) -> dict:
        covered = 0
        ratios = []
        per_store_ratios: dict[str, list[float]] = defaultdict(list)
        for match in matches:
            key = str(match.get("id") or "")
            if key not in accepted_ids:
                continue
            ours = variants.get(str(match.get("own_variant_id"))) or {}
            theirs = offers.get(str(match.get("offer_id"))) or {}
            if not ours or not theirs:
                continue
            covered += 1
            if str(theirs.get("stock_state")) != "in_stock":
                continue
            ours_value = our_price.get(str(ours.get("id"))) or 0
            their_value = float(theirs.get("effective_price_lkr") or 0)
            if not ours_value or not their_value:
                continue
            ratio = their_value / ours_value
            ratios.append(ratio)
            per_store_ratios[domains.get(str(match.get("store_id"))) or "?"].append(ratio)
        return {
            "accepted_matches": covered,
            "own_products_covered": len(
                {str(m.get("own_variant_id")) for m in matches if str(m.get("id")) in accepted_ids}
            ),
            "price_index": round(100 * statistics.median(ratios), 2) if ratios else None,
            "price_index_samples": len(ratios),
            "per_store": {
                domain: {
                    "samples": len(values),
                    "median_index": round(100 * statistics.median(values), 2) if values else None,
                }
                for domain, values in sorted(per_store_ratios.items())
            },
        }

    accepted_now = {str(m.get("id")) for m in matches if accepts_match(m)}
    # The four held outcomes are NOT applied. The "after" figure is a PROJECTION:
    # every row the dry run would accept is counted as accepted, so the owner can
    # see the effect of approving them without anything being written.
    projected_accepts = {
        str(match.get("id"))
        for match in matches
        if str(match.get("state")) in ("pending", "rejected")
        and apply_rules(
            match,
            own_variant=variants.get(str(match.get("own_variant_id"))) or {},
            offer=offers.get(str(match.get("offer_id"))) or {},
            store_candidates=counts,
        ).action == "accept"
    }
    before = coverage(accepted_now)
    after = coverage(accepted_now | projected_accepts)

    # Tracked URLs per store: distinct accepted matches in that store.
    tracked: Counter[str] = Counter()
    for match in matches:
        if not accepts_match(match):
            continue
        tracked[domains.get(str(match.get("store_id"))) or "?"] += 1

    payload = {
        "matches_total": len(matches),
        "by_state": dict(sorted(by_state.items())),
        "by_detail": dict(by_detail.most_common()),
        "per_store_state": {
            domain: dict(sorted(counts.items())) for domain, counts in sorted(per_store_state.items())
        },
        "held_dry_run": {
            "total": sum(held.values()),
            "by_outcome": {f"{action}:{detail}": count for (action, detail), count in held.most_common()},
            "per_store": {
                domain: {f"{action}:{detail}": count for (action, detail), count in counts.most_common()}
                for domain, counts in sorted(held_by_store.items())
                if counts
            },
        },
        "coverage_before": before,
        "coverage_after_nothing_applied": after,
        "tracked_urls_per_store": dict(sorted(tracked.items())),
        "events": len(events),
    }
    OUT.mkdir(parents=True, exist_ok=True)
    path = OUT / "preflight_counts.json"
    path.write_text(json.dumps(payload, indent=2, default=str), encoding="utf-8")
    print(json.dumps({k: v for k, v in payload.items() if k not in ("per_store_state", "held_dry_run", "coverage_before", "coverage_after_nothing_applied")}, indent=2, default=str))
    print("written", path)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
