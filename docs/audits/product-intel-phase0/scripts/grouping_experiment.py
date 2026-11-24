"""Step A2.4 — offline grouping experiment on the MANUAL run dataset.

The user already ran apify/e-commerce-scraping-tool on cosmetics.lk, so a real 44-row
dataset exists on disk. It is the only actor output inspectable without spending
anything, and it is used here to test the filtering and grouping rules the product needs
and to quantify what those rules would have saved.

Every claim in the brief about this dataset is RE-CHECKED, not trusted: the row count
against the requested cap, the distinct URLs, the ?variant= duplicates, the off-site row,
the null gtin/availability, the brand-string inconsistency and the country duplicates.

Run:
    python scripts/grouping_experiment.py [--out data/grouping_experiment.json]
"""

from __future__ import annotations

import argparse
import json
import re
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import urlparse

AUDIT_ROOT = Path(__file__).resolve().parent.parent
RAW = Path(
    r"E:\product-intel-phase0-raw\cosmetics.lk"
    r"\manual_run_fbqmBoRucwO0eg1DQ\all_fields.json"
)
OWN_HOST = "cosmetics.lk"

# The manual run billed $0.292 for 44 rows. The list price is $0.006/product, but the
# REAL cost included a start fee, a Product Listing event and browser rendering, so the
# effective per-row cost is measured from the invoice rather than assumed.
MANUAL_RUN_ACTUAL_USD = 0.292
LIST_PRICE_PER_ITEM_USD = 0.006

# Brand strings that mean the same brand. Built from what this dataset actually contains.
BRAND_ALIASES = {
    "cerave": "CeraVe",
    "cosrx": "COSRX",
    "dr.althea": "Dr. Althea",
    "dr. althea": "Dr. Althea",
    "dr althea": "Dr. Althea",
    "the ordinary": "The Ordinary",
    "palmers": "Palmer's",
    "palmer's": "Palmer's",
}

# A title ending in a country is a COUNTRY LISTING of the same product, not a new one.
ORIGIN_SUFFIX_RE = re.compile(
    r"[\s\-]+(canada|usa|u\.s\.a\.?|uk|u\.k\.?|australia|india|singapore|malaysia|"
    r"japan|korea|south korea|france|germany|thailand|dubai|uae)\s*$",
    re.I,
)
SIZE_RE = re.compile(
    r"(\d+(?:\.\d+)?)\s*(ml|mls|millilitre|l|litre|liter|g|gm|gms|gram|grams|kg|oz)\b",
    re.I,
)
UNIT_TO_BASE = {
    "ml": ("ml", 1.0), "mls": ("ml", 1.0), "millilitre": ("ml", 1.0),
    "l": ("ml", 1000.0), "litre": ("ml", 1000.0), "liter": ("ml", 1000.0),
    "g": ("g", 1.0), "gm": ("g", 1.0), "gms": ("g", 1.0), "gram": ("g", 1.0),
    "grams": ("g", 1.0), "kg": ("g", 1000.0), "oz": ("g", 28.3495),
}


def load_rows() -> list[dict]:
    return json.loads(RAW.read_text(encoding="utf-8"))


def strip_query(url: str) -> str:
    parsed = urlparse(str(url or ""))
    return f"{parsed.scheme}://{parsed.netloc}{parsed.path}".rstrip("/")


def has_variant_param(url: str) -> bool:
    return bool(re.search(r"[?&]variant=", str(url or ""), re.I))


def host_of(url: str) -> str:
    return urlparse(str(url or "")).netloc.lower().removeprefix("www.")


def price_of(row: dict) -> float | None:
    """The price lives inside offers.price in this actor's output."""
    offers = row.get("offers")
    candidates = []
    if isinstance(offers, dict):
        candidates.append(offers.get("price"))
    elif isinstance(offers, list):
        candidates.extend(
            offer.get("price") for offer in offers if isinstance(offer, dict)
        )
    for key in ("price", "salePrice", "regularPrice"):
        candidates.append(row.get(key))
    for value in candidates:
        if value in (None, ""):
            continue
        try:
            return float(str(value).replace(",", ""))
        except (TypeError, ValueError):
            continue
    return None


def availability_of(row: dict):
    offers = row.get("offers")
    if isinstance(offers, dict):
        return offers.get("availability")
    if isinstance(offers, list) and offers and isinstance(offers[0], dict):
        return offers[0].get("availability")
    return None


def currency_of(row: dict) -> str | None:
    offers = row.get("offers")
    if isinstance(offers, dict):
        return offers.get("priceCurrency")
    return None


def brand_of(row: dict) -> str | None:
    brand = row.get("brand")
    if isinstance(brand, dict):
        brand = brand.get("name")
    if brand in (None, "", "None"):
        return None
    return str(brand).strip()


def normalise_brand(raw: str | None) -> str | None:
    if not raw:
        return None
    return BRAND_ALIASES.get(str(raw).strip().lower(), str(raw).strip())


def parse_size(title: str) -> dict:
    matches = SIZE_RE.findall(str(title or ""))
    if not matches:
        return {"found": False, "base_unit": None, "amount": None, "ambiguous": False}
    parsed = []
    for amount, unit in matches:
        base, factor = UNIT_TO_BASE.get(unit.lower(), (unit.lower(), 1.0))
        parsed.append((base, float(amount) * factor))
    units = {unit for unit, _value in parsed}
    return {
        "found": True,
        "base_unit": parsed[0][0],
        "amount": parsed[0][1],
        # Two unit families in one title cannot become one unit price without a decision.
        "ambiguous": len(units) > 1 or len(parsed) > 1,
    }


def split_origin(title: str) -> tuple[str, str | None]:
    """(base title, origin or None). No suffix means no origin and no guessing."""
    text = str(title or "").strip()
    match = ORIGIN_SUFFIX_RE.search(text)
    if not match:
        return text, None
    raw = match.group(1).strip()
    # Badges are user-facing, so the country is written the way a person writes it.
    canonical = {
        "usa": "USA", "u.s.a": "USA", "u.s.a.": "USA", "us": "USA",
        "uk": "UK", "u.k": "UK", "u.k.": "UK", "uae": "UAE",
    }
    return text[: match.start()].strip(), canonical.get(raw.lower(), raw.title())


def reject_reason(row: dict) -> str | None:
    """Why this row is not a real in-domain product, or None when it is one."""
    url = str(row.get("url") or "")
    if not url:
        return "no url"
    host = host_of(url)
    if host and host != OWN_HOST:
        return f"off-domain ({host})"
    if price_of(row) is None:
        return "null price"
    if not str(row.get("name") or "").strip():
        return "no name"
    return None


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Offline grouping experiment")
    parser.add_argument("--out", default=str(AUDIT_ROOT / "data" / "grouping_experiment.json"))
    args = parser.parse_args(argv)

    rows = load_rows()
    total = len(rows)
    urls = [str(row.get("url") or "") for row in rows]

    # ---------- the brief's claims, re-checked ----------------------------------
    stripped = [strip_query(url) for url in urls if url]
    in_domain = [url for url in stripped if host_of(url) == OWN_HOST]
    off_domain_rows = [row for row in rows if host_of(str(row.get("url") or "")) != OWN_HOST]
    variant_rows = [row for row in rows if has_variant_param(str(row.get("url") or ""))]

    claims = {
        "rows_returned": total,
        "requested_max_items": 25,
        "item_cap_honoured": total <= 25,
        "distinct_stripped_urls_all": len(set(stripped)),
        "distinct_stripped_urls_in_domain": len(set(in_domain)),
        "rows_with_variant_param": len(variant_rows),
        "off_domain_rows": len(off_domain_rows),
        "rows_with_null_price": sum(1 for row in rows if price_of(row) is None),
        "rows_with_gtin": sum(1 for row in rows if row.get("gtin") not in (None, "")),
        "rows_with_availability": sum(
            1 for row in rows if availability_of(row) not in (None, "")
        ),
        "distinct_brand_strings": len({brand_of(row) for row in rows if brand_of(row)}),
        "has_sku_field": any("sku" in row for row in rows),
        "has_mpn_field": any("mpn" in row for row in rows),
        "has_compare_at_field": any("compareAtPrice" in row for row in rows),
        "has_variant_list_field": any(
            isinstance(row.get("variants"), list) for row in rows
        ),
    }

    # ---------- filtering --------------------------------------------------------
    dropped = []
    kept_unique: dict[str, dict] = {}
    for row in rows:
        reason = reject_reason(row)
        if reason is not None:
            dropped.append({
                "url": str(row.get("url") or ""),
                "name": str(row.get("name") or "")[:70],
                "reason": reason,
            })
            continue
        # Collapse the ?variant= duplicate rows: one row per product page.
        kept_unique.setdefault(strip_query(str(row.get("url") or "")), row)

    # ---------- grouping ---------------------------------------------------------
    cards: dict[str, dict] = {}
    origin_badges: Counter = Counter()
    size_badges: Counter = Counter()
    parse_failures = []
    raw_to_norm = {}

    for url, row in kept_unique.items():
        raw_title = str(row.get("name") or "").strip()
        base_title, origin = split_origin(raw_title)
        size = parse_size(base_title)
        raw_brand = brand_of(row)
        norm_brand = normalise_brand(raw_brand)
        if raw_brand:
            raw_to_norm[raw_brand] = norm_brand

        key = f"{(norm_brand or '').lower()}|{base_title.lower()}"
        card = cards.setdefault(key, {
            "brand": norm_brand,
            "brand_raw": raw_brand,
            "title": base_title,
            "sizes": set(),
            "origins": set(),
            "prices": [],
            "urls": [],
        })
        if size["found"]:
            card["sizes"].add(f"{size['amount']:g}{size['base_unit']}")
            size_badges[f"{size['amount']:g}{size['base_unit']}"] += 1
        else:
            parse_failures.append(base_title[:70])
        if origin:
            card["origins"].add(origin)
            origin_badges[origin] += 1
        price = price_of(row)
        if price is not None:
            card["prices"].append(price)
        card["urls"].append(url)

    grouped = []
    for card in cards.values():
        prices = card["prices"]
        grouped.append({
            "brand": card["brand"],
            "brand_raw": card["brand_raw"],
            "title": card["title"],
            "size_badges": sorted(card["sizes"]),
            "origin_badges": sorted(card["origins"]),
            "price_min": min(prices) if prices else None,
            "price_max": max(prices) if prices else None,
            "show_price_range": bool(prices) and min(prices) != max(prices),
            "row_count": len(card["urls"]),
        })

    useful = len(kept_unique)
    wasted = total - useful
    output = {
        "read_at": datetime.now(timezone.utc).isoformat(),
        "source_dataset": str(RAW),
        "note": "Offline analysis of the user's manual run. No network call, no spend.",
        "claims_rechecked": claims,
        "filtering": {
            "rows_in": total,
            "rows_dropped": len(dropped),
            "dropped_detail": dropped,
            "distinct_products_after_filter": useful,
        },
        "grouping": {
            "cards_after_dedupe": len(grouped),
            "origin_badges": dict(origin_badges),
            "size_badges": dict(size_badges),
            "unit_price_parse_failures": len(parse_failures),
            "unit_price_failure_examples": parse_failures[:10],
            "cards": grouped,
        },
        "brand_normalisation": {
            "distinct_raw_brand_strings": claims["distinct_brand_strings"],
            "alias_table": BRAND_ALIASES,
            "raw_to_normalised": raw_to_norm,
        },
        "cost": {
            "list_price_per_item_usd": LIST_PRICE_PER_ITEM_USD,
            "manual_run_actual_usd": MANUAL_RUN_ACTUAL_USD,
            "rows_billed": total,
            "useful_products": useful,
            "wasted_rows": wasted,
            "wasted_usd_at_actual_rate": round(
                wasted * (MANUAL_RUN_ACTUAL_USD / total), 4
            ),
            "effective_cost_per_useful_product_usd": round(
                MANUAL_RUN_ACTUAL_USD / useful, 4
            ) if useful else None,
            "effective_vs_list_ratio": round(
                (MANUAL_RUN_ACTUAL_USD / useful) / LIST_PRICE_PER_ITEM_USD, 2
            ) if useful else None,
        },
    }

    destination = Path(args.out)
    destination.parent.mkdir(parents=True, exist_ok=True)
    destination.write_text(
        json.dumps(output, indent=2, ensure_ascii=False, default=list), encoding="utf-8"
    )

    print("Manual run dataset, re-checked (no network, no spend)")
    print("=" * 66)
    for key, value in claims.items():
        print(f"  {key:38} {value}")
    print()
    print("Filtering")
    print(f"  rows in                                {total}")
    print(f"  rows dropped                           {len(dropped)}")
    for entry in dropped:
        print(f"      {entry['reason']:26} {entry['name'][:40]}")
    print(f"  distinct products after filter          {useful}")
    print()
    print("Grouping")
    print(f"  cards after dedupe                     {len(grouped)}")
    print(f"  origin badges                          {dict(origin_badges)}")
    print(f"  size badges                            {dict(size_badges)}")
    print(f"  unit-price parse failures              {len(parse_failures)}")
    print()
    cost = output["cost"]
    print("Cost")
    print(f"  list price / item                      ${cost['list_price_per_item_usd']}")
    print(f"  manual run actual                      ${cost['manual_run_actual_usd']}")
    print(f"  rows billed / useful products          {cost['rows_billed']} / {cost['useful_products']}")
    print(f"  wasted rows                            {cost['wasted_rows']}")
    print(f"  effective cost per USEFUL product      ${cost['effective_cost_per_useful_product_usd']}"
          f"  ({cost['effective_vs_list_ratio']}x list)")
    print(f"\nwrote {destination}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
