"""Step 0b: verify the owner's evidence claims against the real data (read only)."""

from __future__ import annotations

import csv
import json
import sys
from pathlib import Path

BACKEND = Path("backend").resolve()
sys.path.insert(0, str(BACKEND))

from dotenv import load_dotenv  # noqa: E402

load_dotenv(BACKEND / ".env")

from product_intel import repository as repo  # noqa: E402
from product_intel.matching import (  # noqa: E402
    _sizes,
    exact_name_match,
    size_agreement,
    size_text,
)
from product_intel.normalise import UNIT_MAP, canonical_name, strip_edition  # noqa: E402

OUT = Path("E:/kilo-tmp/checkpoint11b2")
OUT.mkdir(parents=True, exist_ok=True)


def score(match):
    try:
        return float(((match.get("evidence") or {}).get("name") or {}).get("score"))
    except (TypeError, ValueError):
        return None


def barcodes(match):
    b = (match.get("evidence") or {}).get("barcode") or {}
    return (
        str(b.get("ours") or ""),
        str(b.get("theirs") or ""),
        bool(b.get("ours_valid")),
        bool(b.get("theirs_valid")),
    )


def base_values(row):
    values = []
    for size in _sizes(row):
        unit = str(size.get("unit") or "").lower().replace(" ", "").replace(".", "")
        family, factor = UNIT_MAP.get(unit, ("", 0.0))
        if factor:
            values.append((family, float(size.get("value") or 0) * factor))
    return values


def unit_classes(row):
    return {family for family, _value in base_values(row) if family != "count"}


def within(a, b, tol):
    return a > 0 and b > 0 and abs(a - b) <= tol * max(a, b)


def main():
    stores = {str(r.get("id")): r for r in repo.list_stores(enabled_only=False)}
    domains = {sid: r.get("domain") for sid, r in stores.items()}
    variants = {str(r.get("id")): r for r in repo.select_all(repo.OWN_VARIANTS)}
    offers = {str(r.get("id")): r for r in repo.select_all(repo.OFFERS)}
    matches = repo.select_all(repo.MATCHES)
    report = {}

    # Claim 1: 26 barcode-accepted ml-vs-g pairs; how many within 10%?
    same_26 = []
    for match in matches:
        ours = variants.get(str(match.get("own_variant_id"))) or {}
        theirs = offers.get(str(match.get("offer_id"))) or {}
        if not ours or not theirs:
            continue
        ob, tb, ov, tv = barcodes(match)
        if not (ov and tv and ob == tb):
            continue
        left = unit_classes(ours)
        right = unit_classes(theirs)
        if not left or not right or left & right:
            continue
        pairs = [(a, b) for fa, a in base_values(ours) for fb, b in base_values(theirs) if fa != fb]
        close = any(within(a, b, 0.10) for a, b in pairs)
        same_26.append(
            {
                "store": domains.get(str(match.get("store_id"))),
                "ours": ours.get("title"),
                "theirs": theirs.get("title"),
                "ours_size": size_text(ours),
                "theirs_size": size_text(theirs),
                "within_10pct": close,
            }
        )
    report["claim1_barcode_accepted_unit_mismatch"] = {
        "total": len(same_26),
        "within_10pct": sum(1 for row in same_26 if row["within_10pct"]),
        "examples": same_26[:10],
    }

    # Claim 2: golden_set_200 unit_type_conflict rows within 10% + uniqueness.
    golden_path = Path("E:/kilo-tmp/checkpoint11b/golden_set_200.csv")
    golden_rows = list(csv.DictReader(golden_path.open(encoding="utf-8-sig")))
    golden_keys = {(r["store"], r["our_title"], r["their_title"]) for r in golden_rows}
    unit_rows = [r for r in golden_rows if r.get("rule") == "unit_type_conflict"]
    close_rows = 0
    for row in unit_rows:
        from product_intel.normalise import parse_sizes

        left = parse_sizes(row.get("our_size") or row.get("our_title") or "")
        right = parse_sizes(row.get("their_size") or row.get("their_title") or "")
        pairs = [
            (abs(float(a.get("value") or 0) * UNIT_MAP.get(str(a.get("unit")), ("", 0))[1]),
             abs(float(b.get("value") or 0) * UNIT_MAP.get(str(b.get("unit")), ("", 0))[1]))
            for a in left
            for b in right
        ]
        if any(within(a, b, 0.10) for a, b in pairs):
            close_rows += 1
    report["claim2_golden_set"] = {
        "rows": len(golden_rows),
        "unique_pairs": len(golden_keys),
        "columns": list(golden_rows[0].keys()) if golden_rows else [],
        "unit_type_conflict_rows": len(unit_rows),
        "unit_rows_within_10pct": close_rows,
    }

    # Claim 3: barcode-different pairs, identical title after stripping, equal size.
    veto = []
    for match in matches:
        ours = variants.get(str(match.get("own_variant_id"))) or {}
        theirs = offers.get(str(match.get("offer_id"))) or {}
        if not ours or not theirs:
            continue
        ob, tb, ov, tv = barcodes(match)
        if not (ov and tv) or ob == tb:
            continue
        if canonical_name(ours.get("title") or "") != canonical_name(theirs.get("title") or ""):
            continue
        if size_agreement(ours, theirs) is not True:
            continue
        veto.append(
            {
                "store": domains.get(str(match.get("store_id"))),
                "brand": ours.get("brand_key"),
                "ours": ours.get("title"),
                "theirs": theirs.get("title"),
                "score": score(match),
                "state": match.get("state"),
                "detail": match.get("decision_detail") or match.get("reason"),
                "our_country": strip_edition(ours.get("title") or "") != (ours.get("title") or ""),
            }
        )
    report["claim3_identical_title_equal_size_diff_barcode"] = {
        "pairs": len(veto),
        "own_variants_affected": len({row["ours"] for row in veto}),
        "stores": sorted({row["store"] for row in veto}),
        "currently_accepted": sum(1 for row in veto if row["state"] == "accepted"),
        "currently_rejected": sum(1 for row in veto if row["state"] == "rejected"),
        "currently_pending": sum(1 for row in veto if row["state"] == "pending"),
        "with_country_on_our_side": sum(1 for row in veto if row["our_country"]),
        "examples": veto[:10],
    }

    # Claim 4: barcode-equal pairs whose size text differs by 1-3%.
    near = []
    for match in matches:
        ours = variants.get(str(match.get("own_variant_id"))) or {}
        theirs = offers.get(str(match.get("offer_id"))) or {}
        if not ours or not theirs:
            continue
        ob, tb, ov, tv = barcodes(match)
        if not (ov and tv and ob == tb):
            continue
        left = _sizes(ours)
        right = _sizes(theirs)
        if not left or not right:
            continue
        for a in left:
            for b in right:
                if str(a.get("unit")) != str(b.get("unit")):
                    continue
                av = float(a.get("value") or 0)
                bv = float(b.get("value") or 0)
                if av <= 0 or bv <= 0 or av == bv:
                    continue
                diff = abs(av - bv) / max(av, bv)
                if diff <= 0.05:
                    near.append(
                        {
                            "ours_size": size_text(ours),
                            "theirs_size": size_text(theirs),
                            "diff_pct": round(100 * diff, 2),
                            "ours": ours.get("title"),
                            "theirs": theirs.get("title"),
                        }
                    )
    report["claim4_barcode_equal_near_sizes"] = {
        "pairs": len(near),
        "examples": near[:15],
    }

    # Claim 5: OGX barcode-equal bundle pair in the 40 gaps.
    gaps = json.loads(
        Path("E:/kilo-tmp/checkpoint11b/step0_analysis.json").read_text(encoding="utf-8")
    )["015_largest_gaps"]
    ogx = [row for row in gaps if "OGX" in (row.get("ours_title") or "").upper()]
    report["claim5_ogx_in_gaps"] = {"count": len(ogx), "rows": ogx}

    # Claim 6: FN split by score.
    fn_below = 0
    fn_above = 0
    fn_above_examples = []
    for match in matches:
        ours = variants.get(str(match.get("own_variant_id"))) or {}
        theirs = offers.get(str(match.get("offer_id"))) or {}
        if not ours or not theirs:
            continue
        ob, tb, ov, tv = barcodes(match)
        if not (ov and tv and ob == tb):
            continue
        says_same = exact_name_match(ours, theirs) and size_agreement(ours, theirs) is True
        if says_same:
            continue
        value = score(match)
        if value is None:
            continue
        if value < 0.86:
            fn_below += 1
        else:
            fn_above += 1
            if len(fn_above_examples) < 15:
                fn_above_examples.append(
                    {
                        "score": value,
                        "ours": ours.get("title"),
                        "theirs": theirs.get("title"),
                        "ours_size": size_text(ours),
                        "theirs_size": size_text(theirs),
                        "sizes_agree": size_agreement(ours, theirs),
                        "names_identical": exact_name_match(ours, theirs),
                    }
                )
    report["claim6_false_negatives_by_score"] = {
        "below_0.86": fn_below,
        "at_or_above_0.86": fn_above,
        "examples_blocked_above_threshold": fn_above_examples,
    }

    path = OUT / "step0b_claims.json"
    path.write_text(json.dumps(report, indent=2, default=str), encoding="utf-8")
    print(json.dumps({k: (v if not isinstance(v, dict) else {kk: vv for kk, vv in v.items() if kk not in ("examples", "rows")}) for k, v in report.items()}, indent=2, default=str))
    print("written", path)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
