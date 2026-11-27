"""CHECKPOINT 11B read-only analyses.

Covers 0.3 (prefix brand pairs), 0.2/0.4 (brand coverage after title inference),
0.7 (blank size rates), 0.12 (name-rule precision against GTINs) and 0.15 (the
40 largest price gaps). Nothing is written.

    python scripts/product_intel_step0_analysis.py
"""

from __future__ import annotations

import json
import sys
from collections import Counter
from pathlib import Path

BACKEND = Path(__file__).resolve().parents[1] / "backend"
sys.path.insert(0, str(BACKEND))

from dotenv import load_dotenv  # noqa: E402

load_dotenv(BACKEND / ".env")

from product_intel import repository as repo  # noqa: E402
from product_intel.known_brands import brand_from_title, build_known_brands  # noqa: E402
from product_intel.matching import (  # noqa: E402
    accepts_match,
    exact_name_match,
    size_agreement,
    size_text,
)
from product_intel.normalise import brand_key, parse_sizes  # noqa: E402

OUT = Path("E:/kilo-tmp/checkpoint11b")


def _stores() -> dict[str, dict]:
    return {str(row.get("id")): row for row in repo.list_stores(enabled_only=False)}


def prefix_pairs(offers: list[dict], variants: list[dict]) -> list[dict]:
    """0.3: every pair of brand keys where one is a prefix of the other."""
    counts = Counter()
    labels: dict[str, str] = {}
    for row in offers + variants:
        key = str(row.get("brand_key") or "")
        if not key:
            continue
        counts[key] += 1
        if key not in labels and row.get("brand_raw"):
            labels[key] = str(row["brand_raw"])
    keys = sorted(counts)
    pairs = []
    for index, left in enumerate(keys):
        for right in keys[index + 1 :]:
            if right.startswith(left) or left.startswith(right):
                pairs.append(
                    {
                        "short": left if len(left) <= len(right) else right,
                        "long": right if len(left) <= len(right) else left,
                        "short_offers": counts[left if len(left) <= len(right) else right],
                        "long_offers": counts[right if len(left) <= len(right) else left],
                        "short_label": labels.get(left if len(left) <= len(right) else right, ""),
                        "long_label": labels.get(right if len(left) <= len(right) else left, ""),
                    }
                )
    return sorted(pairs, key=lambda row: -(row["short_offers"] + row["long_offers"]))


def main() -> int:
    stores = _stores()
    offers = repo.select_all(repo.OFFERS)
    variants = repo.select_all(repo.OWN_VARIANTS)
    matches = repo.select_all(repo.MATCHES)
    domains = {sid: store.get("domain") for sid, store in stores.items()}

    known = build_known_brands(offers + variants)

    # --- 0.2 blind stores: brand from the title -----------------------------
    blind = {}
    for domain in ("angelsbeauty.lk", "naturalcosmeticslk.com"):
        store_id = next((sid for sid, s in stores.items() if s.get("domain") == domain), None)
        rows = [o for o in offers if str(o.get("store_id")) == store_id]
        before = sum(1 for row in rows if brand_key(row.get("brand_key") or row.get("brand_raw")))
        after = 0
        resolved = Counter()
        for row in rows:
            if brand_key(row.get("brand_key") or row.get("brand_raw")):
                after += 1
                continue
            found = brand_from_title(row.get("title"), known)
            if found:
                after += 1
                resolved[found[0]] += 1
        blind[domain] = {
            "offers": len(rows),
            "with_brand_before": before,
            "with_brand_after": after,
            "top_resolved": dict(resolved.most_common(10)),
        }

    # --- 0.4 own brand coverage --------------------------------------------
    own_before = sum(1 for row in variants if brand_key(row.get("brand_key") or row.get("brand_raw")))
    own_after = 0
    own_unresolved = []
    own_resolved = Counter()
    for row in variants:
        if brand_key(row.get("brand_key") or row.get("brand_raw")):
            own_after += 1
            continue
        found = brand_from_title(row.get("title"), known)
        if found:
            own_after += 1
            own_resolved[found[0]] += 1
        else:
            own_unresolved.append(row)
    unbranded_titles = Counter(
        str(row.get("title") or "") for row in variants if not brand_key(row.get("brand_key"))
    )

    # --- 0.7 blank size rates ----------------------------------------------
    by_store = Counter()
    blank_store = Counter()
    recoverable = Counter()
    for row in offers:
        domain = domains.get(str(row.get("store_id"))) or "?"
        by_store[domain] += 1
        if row.get("size_value") in (None, ""):
            blank_store[domain] += 1
            if parse_sizes(row.get("title") or ""):
                recoverable[domain] += 1
    blank_rates = {
        domain: {
            "total": total,
            "blank": blank_store[domain],
            "pct": round(100 * blank_store[domain] / total, 1) if total else 0,
            "parseable_from_title": recoverable[domain],
        }
        for domain, total in sorted(by_store.items())
    }

    # --- 0.12 name-rule precision against the barcode ----------------------
    #
    # The barcode is ground truth here. What matters for the 90% gate is
    # PRECISION: when the name rule says "same product", how often does the
    # barcode agree? A name rule that is conservative (says "different" when the
    # barcode says same) is not a correctness problem, it only confirms fewer
    # pairs, so recall is reported separately and does not gate.
    variants_by_id = {str(row.get("id")): row for row in variants}
    offers_by_id = {str(row.get("id")): row for row in offers}
    agreement = Counter()
    disagreements = []
    for match in matches:
        evidence = match.get("evidence") or {}
        barcode = evidence.get("barcode") or {}
        if not (barcode.get("ours_valid") and barcode.get("theirs_valid")):
            continue
        ours = variants_by_id.get(str(match.get("own_variant_id")))
        theirs = offers_by_id.get(str(match.get("offer_id")))
        if not ours or not theirs:
            continue
        barcode_same = str(barcode.get("ours")) == str(barcode.get("theirs"))
        name_says = exact_name_match(ours, theirs) and size_agreement(ours, theirs) is True
        domain = domains.get(str(match.get("store_id"))) or "?"
        if name_says and barcode_same:
            verdict = "true_positive"
        elif name_says and not barcode_same:
            verdict = "false_positive"
        elif not name_says and barcode_same:
            verdict = "false_negative"
        else:
            verdict = "true_negative"
        agreement[(domain, verdict)] += 1
        if verdict in ("false_positive", "false_negative") and len(disagreements) < 60:
            disagreements.append(
                {
                    "store": domain,
                    "verdict": verdict,
                    "ours": ours.get("title"),
                    "theirs": theirs.get("title"),
                    "ours_size": size_text(ours),
                    "theirs_size": size_text(theirs),
                    "barcodes_equal": barcode_same,
                    "name_says_same": name_says,
                    "score": (evidence.get("name") or {}).get("score"),
                }
            )
    per_store_precision = {}
    totals = Counter()
    for domain in sorted({domain for domain, _verdict in agreement}):
        counts = Counter(
            {verdict: agreement[(domain, verdict)] for verdict in (
                "true_positive", "false_positive", "false_negative", "true_negative"
            )}
        )
        for verdict_name, verdict_count in counts.items():
            totals[verdict_name] += verdict_count
        per_store_precision[domain] = {
            **counts,
            "precision_pct": round(
                100 * counts["true_positive"]
                / max(1, counts["true_positive"] + counts["false_positive"]),
                1,
            ),
            "recall_pct": round(
                100 * counts["true_positive"]
                / max(1, counts["true_positive"] + counts["false_negative"]),
                1,
            ),
        }
    precision_overall = round(
        100 * totals["true_positive"]
        / max(1, totals["true_positive"] + totals["false_positive"]),
        1,
    )
    recall_overall = round(
        100 * totals["true_positive"]
        / max(1, totals["true_positive"] + totals["false_negative"]),
        1,
    )

    # --- 0.15 the 40 largest gaps -----------------------------------------
    ours_price = {
        str(row.get("id")): float(row.get("effective_price_lkr") or 0) for row in variants
    }
    gaps = []
    for match in matches:
        if not accepts_match(match):
            continue
        ours = variants_by_id.get(str(match.get("own_variant_id")))
        theirs = offers_by_id.get(str(match.get("offer_id")))
        if not ours or not theirs or str(theirs.get("stock_state")) != "in_stock":
            continue
        our_price = ours_price.get(str(ours.get("id")))
        their_price = float(theirs.get("effective_price_lkr") or 0)
        if not our_price or their_price <= 0:
            continue
        pct = (their_price - our_price) / our_price * 100
        gaps.append(
            {
                "pct": round(pct, 1),
                "lkr": round(their_price - our_price, 2),
                "store": domains.get(str(match.get("store_id"))) or "?",
                "ours_title": ours.get("title"),
                "theirs_title": theirs.get("title"),
                "ours_size": size_text(ours),
                "theirs_size": size_text(theirs),
                "ours_gtin": ours.get("gtin"),
                "theirs_gtin": theirs.get("gtin"),
                "rule": match.get("system_rule") or match.get("reason"),
                "score": ((match.get("evidence") or {}).get("name") or {}).get("score"),
                "name_identical": exact_name_match(ours, theirs),
                "size_agrees": size_agreement(ours, theirs),
            }
        )
    gaps.sort(key=lambda row: abs(row["pct"]), reverse=True)

    # The 0.4a own blank-size count after the fix.
    own_blank_before = sum(
        1 for row in variants if row.get("size_value") in (None, "") or not row.get("size_unit")
    )
    own_blank_after = sum(
        1
        for row in variants
        if (row.get("size_value") in (None, "") or not row.get("size_unit"))
        and not parse_sizes(row.get("title") or "")
    )

    payload = {
        "002_blind_stores": blind,
        "004_own_brand": {
            "own_variants": len(variants),
            "with_brand_before": own_before,
            "with_brand_after": own_after,
            "resolved": dict(own_resolved.most_common(15)),
            "still_unbranded": len(own_unresolved),
        },
        "004_largest_unbranded_titles": unbranded_titles.most_common(40),
        "004a_own_blank_sizes": {
            "before": own_blank_before,
            "after": own_blank_after,
        },
        "007_blank_size_rates": blank_rates,
        "012_precision": {
            "precision_pct": precision_overall,
            "recall_pct": recall_overall,
            "confusion": dict(totals),
            "per_store": per_store_precision,
            "disagreements": disagreements[:30],
        },
        "015_largest_gaps": gaps[:40],
        "003_prefix_pairs": prefix_pairs(offers, variants),
    }

    OUT.mkdir(parents=True, exist_ok=True)
    path = OUT / "step0_analysis.json"
    path.write_text(json.dumps(payload, indent=2, default=str), encoding="utf-8")

    print(json.dumps(
        {
            "blind": payload["002_blind_stores"],
            "own_brand": payload["004_own_brand"],
            "own_blank_sizes": payload["004a_own_blank_sizes"],
            "precision_overall": payload["012_precision"]["precision_pct"],
            "recall_overall": payload["012_precision"]["recall_pct"],
            "confusion": payload["012_precision"]["confusion"],
            "prefix_pairs": len(payload["003_prefix_pairs"]),
            "gaps": len(payload["015_largest_gaps"]),
            "written": str(path),
        },
        indent=2,
        default=str,
    ))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
