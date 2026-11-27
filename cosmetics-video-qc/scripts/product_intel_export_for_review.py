"""CHECKPOINT 11 section B - one read-only export zip for review.

Creates a zip of CSVs (UTF-8 with BOM so Excel opens them) with:
  offers_by_store.csv     every competitor offer: title, raw brand field, derived
                          brand key, brand source (field/title/url), size, price,
                          available, URL
  brand_summary.csv       brand key, stores carrying it, offers, in stock, and
                          whether we carry it
  candidate_junk_brands.csv  quantity-like tokens, store names/domains and single
                          generic words currently stored as brands, with where
                          each came from
  own_products.csv        our own records with brand
  match_counts.csv        per-store match counts by decision

No database writes. Nothing is deleted or updated.

    python scripts/product_intel_export_for_review.py
"""

from __future__ import annotations

import csv
import io
import re
import sys
import zipfile
from collections import Counter, defaultdict
from pathlib import Path

BACKEND = Path(__file__).resolve().parents[1] / "backend"
sys.path.insert(0, str(BACKEND))

from dotenv import load_dotenv  # noqa: E402

load_dotenv(BACKEND / ".env")

from product_intel import repository as repo  # noqa: E402
from product_intel.normalise import brand_key  # noqa: E402

OUT = Path("E:/kilo-tmp/product_intel_review_export.zip")

QUANTITY_RE = (
    "pcs",
    "pc",
    "pieces",
    "piece",
    "count",
    "ct",
    "patches",
    "sheets",
    "tablets",
    "capsules",
    "caps",
    "ml",
    "g",
    "kg",
    "oz",
    "l",
)
GENERIC_WORDS = {
    "skincare",
    "haircare",
    "bodycare",
    "makeup",
    "beauty",
    "cosmetics",
    "cosmetic",
    "new",
    "sale",
    "best",
    "top",
    "all",
    "other",
    "others",
    "unknown",
    "unbranded",
    "default",
    "brand",
    "item",
    "items",
    "product",
    "products",
    "serum",
    "cream",
    "lotion",
    "shampoo",
    "conditioner",
    "cleanser",
    "mask",
    "sunscreen",
    "toner",
}
STORE_TOKENS = {
    "watsans",
    "beautyharbour",
    "hibeauty",
    "kikibeauty",
    "essentials",
    "libertystore",
    "realcosmetics",
    "blushme",
    "glowskinlk",
    "luxessebeauty",
    "runrabbit",
    "orionxoxo",
    "cosmeticslk",
    "cosmetics",
    "lk",
    "com",
    "www",
}


def _bom_text(buffer: io.StringIO) -> bytes:
    return "\ufeff".encode("utf-8") + buffer.getvalue().encode("utf-8")


def _csv_text(rows: list[dict], columns: list[str]) -> bytes:
    buffer = io.StringIO()
    writer = csv.DictWriter(buffer, fieldnames=columns, extrasaction="ignore", lineterminator="\n")
    writer.writeheader()
    for row in rows:
        writer.writerow({column: row.get(column, "") for column in columns})
    return _bom_text(buffer)


def _stores() -> dict[str, dict]:
    return {str(row.get("id")): row for row in repo.list_stores(enabled_only=False)}


def _brand_source(offer: dict, store: dict) -> str:
    if str(offer.get("brand_raw") or "").strip():
        return "field"
    title = str(offer.get("title") or "")
    key = brand_key(offer.get("brand_key") or offer.get("brand_raw"))
    if key and key in brand_key(title):
        return "title"
    if str(offer.get("source_url") or ""):
        return "url"
    return "unknown"


def _looks_like_quantity(value: str) -> bool:
    compact = value.replace(" ", "")
    return any(compact.endswith(token) for token in QUANTITY_RE) and any(
        character.isdigit() for character in compact
    )


def _legacy_compact(value: str) -> str:
    """The lowercased alphanumeric form the database stores as brand_key."""
    return re.sub(r"[^a-z0-9]+", "", str(value or "").lower())


def _looks_like_store(value: str, domains: set[str]) -> bool:
    compact = value.replace(" ", "")
    if compact in domains:
        return True
    return any(token == compact for token in STORE_TOKENS)


def main() -> int:
    stores = _stores()
    offers = repo.select_all(repo.OFFERS)
    own_variants = repo.select_all(repo.OWN_VARIANTS)
    matches = repo.select_all(repo.MATCHES)

    domains = {
        str(store.get("domain") or "").replace(".", "").lower()
        for store in stores.values()
    }

    offer_rows = []
    brand_stores: dict[str, set[str]] = defaultdict(set)
    brand_offers = Counter()
    brand_in_stock = Counter()
    junk_rows = []
    brand_first_seen: dict[str, dict] = {}

    for offer in offers:
        store = stores.get(str(offer.get("store_id"))) or {}
        key = brand_key(offer.get("brand_key") or offer.get("brand_raw")) or brand_key(offer.get("title"))
        domain = str(store.get("domain") or "")
        source = _brand_source(offer, store)
        in_stock = str(offer.get("stock_state") or "") == "in_stock"
        offer_rows.append(
            {
                "store": domain,
                "title": offer.get("title"),
                "brand_raw": offer.get("brand_raw"),
                "brand_key": key,
                "brand_source": source,
                "size": offer.get("size_text"),
                "price_lkr": offer.get("effective_price_lkr"),
                "available": offer.get("stock_state"),
                "url": offer.get("source_url"),
            }
        )
        if key:
            brand_stores[key].add(domain)
            brand_offers[key] += 1
            if in_stock:
                brand_in_stock[key] += 1
            brand_first_seen.setdefault(
                key,
                {
                    "brand_key": key,
                    "first_store": domain,
                    "first_raw": offer.get("brand_raw"),
                    "first_source": source,
                },
            )

        raw_key = str(offer.get("brand_key") or offer.get("brand_raw") or "").strip()
        if not raw_key:
            continue
        # Test the STORED value, not the normalised one: the point is to show
        # which values already in the table are not real brands.
        compact = _legacy_compact(raw_key)
        reason = ""
        if _looks_like_quantity(compact):
            reason = "quantity_like"
        elif _looks_like_store(compact, domains):
            reason = "store_name_or_domain"
        elif compact in GENERIC_WORDS:
            reason = "generic_word"
        elif not brand_key(raw_key):
            reason = "excluded_by_normaliser"
        if reason:
            junk_rows.append(
                {
                    "brand_key": raw_key,
                    "derived_key": compact,
                    "reason": reason,
                    "store": domain,
                    "came_from": source,
                    "raw_brand": offer.get("brand_raw"),
                    "title": offer.get("title"),
                    "url": offer.get("source_url"),
                }
            )

    own_brands: Counter = Counter()
    own_rows = []
    for variant in own_variants:
        key = brand_key(variant.get("brand_key") or variant.get("brand_raw")) or brand_key(
            variant.get("title")
        )
        own_brands[key] += 1
        own_rows.append(
            {
                "title": variant.get("title"),
                "brand_raw": variant.get("brand_raw"),
                "brand_key": key,
                "size": variant.get("size_text"),
                "sku": variant.get("sku"),
                "price_lkr": variant.get("effective_price_lkr"),
            }
        )

    brand_rows = []
    for key in sorted(brand_offers, key=lambda name: (-brand_offers[name], name)):
        brand_rows.append(
            {
                "brand_key": key,
                "stores_carrying": len(brand_stores[key]),
                "store_list": "; ".join(sorted(brand_stores[key])),
                "offers": brand_offers[key],
                "in_stock": brand_in_stock[key],
                "we_carry_it": "yes" if own_brands.get(key) else "no",
                "own_products": own_brands.get(key, 0),
                "first_store": brand_first_seen[key]["first_store"],
                "first_raw": brand_first_seen[key]["first_raw"],
                "first_source": brand_first_seen[key]["first_source"],
            }
        )

    match_rows = []
    grouped: dict[tuple[str, str, str], int] = Counter()
    for match in matches:
        store = stores.get(str(match.get("store_id"))) or {}
        grouped[
            (
                str(store.get("domain") or ""),
                str(match.get("state") or ""),
                str(match.get("decision_detail") or match.get("reason") or ""),
            )
        ] += 1
    for (domain, state, detail), count in sorted(grouped.items()):
        match_rows.append(
            {"store": domain, "state": state, "decision": detail, "matches": count}
        )

    files = {
        "offers_by_store.csv": _csv_text(
            offer_rows,
            [
                "store",
                "title",
                "brand_raw",
                "brand_key",
                "brand_source",
                "size",
                "price_lkr",
                "available",
                "url",
            ],
        ),
        "brand_summary.csv": _csv_text(
            brand_rows,
            [
                "brand_key",
                "stores_carrying",
                "store_list",
                "offers",
                "in_stock",
                "we_carry_it",
                "own_products",
                "first_store",
                "first_raw",
                "first_source",
            ],
        ),
        "candidate_junk_brands.csv": _csv_text(
            junk_rows,
            [
                "brand_key",
                "derived_key",
                "reason",
                "store",
                "came_from",
                "raw_brand",
                "title",
                "url",
            ],
        ),
        "own_products.csv": _csv_text(
            own_rows,
            ["title", "brand_raw", "brand_key", "size", "sku", "price_lkr"],
        ),
        "match_counts.csv": _csv_text(
            match_rows, ["store", "state", "decision", "matches"]
        ),
    }

    OUT.parent.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(OUT, "w", compression=zipfile.ZIP_DEFLATED) as archive:
        for name, payload in files.items():
            archive.writestr(name, payload)

    print(f"wrote {OUT}")
    print(f"stores={len(stores)} offers={len(offer_rows)} own={len(own_rows)} brands={len(brand_rows)}")
    print(f"junk brand rows={len(junk_rows)}")
    print("junk reasons:", dict(Counter(row["reason"] for row in junk_rows)))
    cosmetics_rows = [row for row in junk_rows if row["derived_key"] == "cosmeticslk"]
    print("cosmetics.lk as a brand, rows:", len(cosmetics_rows))
    for row in cosmetics_rows[:5]:
        print("  ", row["store"], "|", row["raw_brand"], "|", row["came_from"], "|", row["title"][:60])
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
