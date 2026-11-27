"""0b.4: the effect of each barcode-veto option on the strict KPIs (read only)."""

from __future__ import annotations

import json
import statistics
import sys
from pathlib import Path

BACKEND = Path("backend").resolve()
sys.path.insert(0, str(BACKEND))

from dotenv import load_dotenv  # noqa: E402

load_dotenv(BACKEND / ".env")

from product_intel import repository as repo  # noqa: E402
from product_intel.matching import accepts_match, size_agreement  # noqa: E402
from product_intel.normalise import canonical_name  # noqa: E402

stores = {str(r.get("id")): r for r in repo.list_stores(enabled_only=False)}
domains = {sid: r.get("domain") for sid, r in stores.items()}
variants = {str(r.get("id")): r for r in repo.select_all(repo.OWN_VARIANTS)}
offers = {str(r.get("id")): r for r in repo.select_all(repo.OFFERS)}
matches = repo.select_all(repo.MATCHES)
prices = {str(v.get("id")): float(v.get("effective_price_lkr") or 0) for v in variants.values()}

veto = []
for match in matches:
    ours = variants.get(str(match.get("own_variant_id"))) or {}
    theirs = offers.get(str(match.get("offer_id"))) or {}
    if not ours or not theirs:
        continue
    b = (match.get("evidence") or {}).get("barcode") or {}
    if not (b.get("ours_valid") and b.get("theirs_valid")):
        continue
    if str(b.get("ours")) == str(b.get("theirs")):
        continue
    if canonical_name(ours.get("title") or "") != canonical_name(theirs.get("title") or ""):
        continue
    if size_agreement(ours, theirs) is not True:
        continue
    veto.append((match, ours, theirs))


def kpis(extra: list[tuple]) -> dict:
    accepted = [m for m in matches if accepts_match(m)]
    covered = {str(m.get("own_variant_id")) for m in accepted}
    ratios = []
    for m in accepted:
        theirs = offers.get(str(m.get("offer_id"))) or {}
        if str(theirs.get("stock_state")) != "in_stock":
            continue
        ours_price = prices.get(str(m.get("own_variant_id"))) or 0
        their_price = float(theirs.get("effective_price_lkr") or 0)
        if ours_price and their_price:
            ratios.append(their_price / ours_price)
    for _match, _ours, theirs in extra:
        if str(theirs.get("stock_state")) != "in_stock":
            continue
        ours_price = prices.get(str(_match.get("own_variant_id"))) or 0
        their_price = float(theirs.get("effective_price_lkr") or 0)
        if ours_price and their_price:
            ratios.append(their_price / ours_price)
    for _match, _ours, _theirs in extra:
        covered.add(str(_match.get("own_variant_id")))
    return {
        "accepted_matches": len(accepted) + len(extra),
        "own_products_covered": len(covered),
        "price_index": round(100 * statistics.median(ratios), 2) if ratios else None,
        "samples": len(ratios),
    }


# Price-gap list: how many of the current 40 largest gaps are veto pairs, and
# how many new gaps Option B would inject into the top 40.
def gap_rows(extra_ids: set[str] | None = None) -> list[dict]:
    rows = []
    for match in matches:
        if not accepts_match(match) and str(match.get("id")) not in (extra_ids or set()):
            continue
        ours = variants.get(str(match.get("own_variant_id"))) or {}
        theirs = offers.get(str(match.get("offer_id"))) or {}
        if not ours or not theirs or str(theirs.get("stock_state")) != "in_stock":
            continue
        ours_price = prices.get(str(ours.get("id"))) or 0
        their_price = float(theirs.get("effective_price_lkr") or 0)
        if not ours_price or not their_price:
            continue
        rows.append(
            {
                "pct": round((their_price - ours_price) / ours_price * 100, 1),
                "store": domains.get(str(match.get("store_id"))) or "?",
                "ours": ours.get("title"),
                "theirs": theirs.get("title"),
            }
        )
    rows.sort(key=lambda row: abs(row["pct"]), reverse=True)
    return rows


option_a = kpis([])
extra_ids = {str(m.get("id")) for m, _o, _t in veto}
option_b = kpis(veto)
top_before = gap_rows()[:40]
top_after = gap_rows(extra_ids)[:40]
new_in_top = [row for row in top_after if row not in top_before][:10]

payload = {
    "veto_pairs": len(veto),
    "option_a": option_a,
    "option_b": option_b,
    "top40_change": {
        "new_entries": len([r for r in top_after if r not in top_before]),
        "examples": new_in_top,
    },
    "note_option_b_price_choice": (
        "When one offer matches several own editions, the comparison uses the "
        "cheapest verified in-stock offer price per own variant, which is the "
        "existing priceRows rule; the edition shown is the own variant whose "
        "price was used."
    ),
}
Path("E:/kilo-tmp/checkpoint11b2/0b4_veto_options.json").write_text(
    json.dumps(payload, indent=2, ensure_ascii=False), encoding="utf-8"
)
print(json.dumps(payload, indent=2, ensure_ascii=False))
