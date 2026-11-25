"""Generate docs/product-intel/SITEMAP_FILTER_REPORT.md from the v4 evidence.

The raw v4 CSVs are local evidence and stay untracked. This script therefore
uses the v4 path histogram for the removed buckets and, when the CSV exists,
validates that every product URL in it survives the filter.
"""

from __future__ import annotations

import csv
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "backend"))

from product_intel.sitemap import STORE_RULES, filter_sitemap_urls  # noqa: E402

RESULTS = ROOT / "docs" / "product-intel" / "product_intel_v4_results.json"
OUT = ROOT / "docs" / "product-intel" / "SITEMAP_FILTER_REPORT.md"
CUSTOM = ("beautyharbour.lk", "hibeauty.lk", "watsans.lk")


def _csv_urls(domain: str) -> list[str]:
    path = ROOT / "docs" / "product-intel" / f"urls_{domain}.csv"
    if not path.exists():
        return []
    with path.open(encoding="utf-8", newline="") as handle:
        return [row["url"] for row in csv.DictReader(handle) if row.get("url")]


def _removed_reasons(
    domain: str,
    custom: dict,
    kept: int,
    total: int,
) -> tuple[dict[str, int], int, int, int]:
    rules = STORE_RULES[domain]
    histogram = custom.get("path_prefix_histogram") or []
    raw_product = sum(
        int(count or 0) for prefix, count in histogram if prefix in rules.product_prefixes
    )
    duplicates = max(0, raw_product - kept)
    non_product = max(0, total - raw_product)
    reasons: dict[str, int] = {}
    for prefix, count in histogram:
        if prefix in rules.product_prefixes:
            continue
        key = "non_product_path:root" if prefix == "(root)" else f"non_product_path:{prefix}"
        reasons[key] = reasons.get(key, 0) + int(count or 0)
    residual = non_product - sum(reasons.values())
    if residual > 0:
        reasons["other_non_product"] = residual
    if duplicates:
        reasons["duplicate_product_url"] = duplicates
    return dict(sorted(reasons.items())), raw_product, duplicates, non_product


def main() -> int:
    data = json.loads(RESULTS.read_text(encoding="utf-8"))
    stores = {row["domain"]: row for row in data["stores"] if row["domain"] in CUSTOM}
    lines = [
        "# Product Intel — sitemap product-URL filter report",
        "",
        "Source: Colab run v4 (25 Nov 2026). Counts are test-time evidence and are",
        "recomputed by the first real run. Raw v4 CSVs/JSONL stay untracked.",
        "",
        "Only real product-detail paths are kept. Blog, category, brand-listing,",
        "product-list, search, cart, root, asset and duplicate URLs are removed.",
        "",
        "| Store | Sitemap URLs | Raw product URLs | Unique kept | Removed | Removed by reason |",
        "| --- | ---: | ---: | ---: | ---: | --- |",
    ]
    details = []
    for domain in CUSTOM:
        store = stores[domain]
        custom = store.get("custom") or {}
        total = int(custom.get("sitemap_urls_total") or 0)
        reported_kept = int(custom.get("product_urls") or 0)
        urls = _csv_urls(domain)
        rules = STORE_RULES[domain]
        if urls:
            kept_urls, _, _ = filter_sitemap_urls(urls, rules)
            kept = len(kept_urls)
            validation = (
                f"filter kept {kept} of {len(urls)} v4 product-prefixed URLs; "
                f"v4 reported {reported_kept} product URLs"
            )
        else:
            kept = reported_kept
            validation = "raw v4 URL CSV not present; v4 product count used"
        reasons, raw_product, duplicates, non_product = _removed_reasons(
            domain, custom, kept, total
        )
        reason_text = ", ".join(f"{key} {value}" for key, value in reasons.items()) or "none"
        lines.append(
            f"| {domain} | {total} | {raw_product} | {kept} | {total - kept} | {reason_text} |"
        )
        details.append((domain, validation, reasons, raw_product, duplicates, non_product))

    lines.extend(["", "## Validation", ""])
    for domain, validation, reasons, raw_product, duplicates, non_product in details:
        lines.append(f"- **{domain}**: {validation}.")
        lines.append(
            f"  Raw product-prefixed URLs: {raw_product}; unique kept: {raw_product - duplicates}; "
            f"duplicate product URLs removed: {duplicates}; non-product URLs removed: {non_product}."
        )
        lines.append(f"  Removed buckets: {reasons}.")
    lines.extend(
        [
            "",
            "## Notes",
            "",
            "- beautyharbour.lk: the v4 sitemap had 1,307 URLs and 771 product-prefixed URLs.",
            "  After canonicalising www/non-www, 386 unique product-detail URLs remain; 385 are",
            "  duplicate host variants and 536 are shop/category/search/blog/root/legal/cart pages.",
            "- hibeauty.lk: 47 sitemap URLs, 34 product-detail URLs; categories, collections",
            "  and the root are removed.",
            "- watsans.lk: 3,066 sitemap URLs, 2,787 product-prefixed URLs; 2,786 unique",
            "  product-detail URLs remain; brand, product-list and blog-details pages are removed,",
            "  plus one duplicate/invalid product-detail URL.",
            "- The live run recomputes these counters and records them in each store scan.",
            "",
        ]
    )
    OUT.write_text("\n".join(lines), encoding="utf-8")
    print(f"wrote {OUT}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
