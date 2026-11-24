"""Condition #4 — build the brand map from the store's BRAND INDEX PAGE, not collections.json.

The instruction is explicit: never queue a collection crawl for a brand that is not on
the index page. This matters more than it looks.

``/collections.json`` on cosmetics.lk returns **292** collections. Filtering them by the
store's ``-in-sri-lanka`` URL suffix keeps 89 — and **30 of those 89 are categories**,
not brands ("all-products", "face-toners", "salicylic-acid", "cocoa-butter-products",
"tresemme-shampoo-and-conditioner"). A word-based filter is no better: "care", "skin"
and "hair" appear in plenty of genuine brand handles.

The index page solves it STRUCTURALLY. ``/pages/all-brands`` renders an
``ai-brand-nav`` block of alphabetical headings ("A", "B", "C" …) followed by one link
per brand. Brands are read from that block; everything else on the page is a category.

Run:
    python scripts/brand_index_map.py [--out data/brand_index_map.json]
"""

from __future__ import annotations

import argparse
import json
import re
import urllib.error
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

AUDIT_ROOT = Path(__file__).resolve().parent.parent
USER_AGENT = (
    "CosmeticsLK-ProductIntelAudit/0.1 "
    "(+https://cosmetics.lk; Phase 0 brand-index map; ops@cosmetics.lk)"
)
INDEX_URL = "https://cosmetics.lk/pages/all-brands"
COLLECTIONS_JSON = AUDIT_ROOT / "data" / "brand_url_map.json"

# The alphabetical single-letter headings that open each section of the brand nav.
LETTER_HEADING = re.compile(r"^[A-Z]$")


def fetch(url: str) -> tuple[int, str]:
    request = urllib.request.Request(
        url,
        headers={
            "User-Agent": USER_AGENT,
            "Accept": "text/html,application/xhtml+xml;q=0.9,*/*;q=0.8",
            "Accept-Encoding": "identity",
        },
    )
    try:
        with urllib.request.urlopen(request, timeout=30) as response:
            return response.status, response.read().decode("utf-8", "replace")
    except urllib.error.HTTPError as exc:
        return exc.code, ""
    except (urllib.error.URLError, TimeoutError, OSError):
        return 0, ""


def brand_nav_block(html: str) -> str | None:
    """The ``ai-brand-nav`` region, which is what makes this classification reliable."""
    start = html.find("ai-brand-nav-container")
    if start == -1:
        return None
    # The block runs to the end of its enclosing section; take a generous window and let
    # the heading/link parser stop at the first non-brand structure.
    return html[start:start + 200_000]


def extract_links(html: str) -> list[dict]:
    links = []
    seen = set()
    for match in re.finditer(
        r'<a[^>]+href=["\']([^"\']*?/collections/[^"\']+)["\'][^>]*>(.*?)</a>',
        html, re.I | re.S,
    ):
        href = match.group(1).strip()
        label = re.sub(r"<[^>]+>", " ", match.group(2))
        label = re.sub(r"\s+", " ", label).strip().replace("&amp;", "&").replace("&#39;", "'")
        if not href or href in seen:
            continue
        seen.add(href)
        links.append({"label": label, "href": href})
    return links


def brands_from_nav(block: str) -> list[dict]:
    """Brands only: links that follow an alphabetical heading inside the brand nav.

    Walking the block in document order and tracking whether a single-letter heading has
    been seen is what separates brands from the category menus that share the page.
    """
    brands = []
    seen = set()
    in_brand_section = False
    for token in re.finditer(
        r"<h[1-6][^>]*>(.*?)</h[1-6]>"
        r"|<a[^>]+href=[\"']([^\"']*?/collections/[^\"']+)[\"'][^>]*>(.*?)</a>",
        block, re.I | re.S,
    ):
        if token.group(1) is not None:
            heading = re.sub(r"<[^>]+>", " ", token.group(1))
            heading = re.sub(r"\s+", " ", heading).strip()
            if LETTER_HEADING.match(heading):
                in_brand_section = True
            elif heading.lower() in ("collections", "brands", "our brands", "shop by brand"):
                in_brand_section = False
            continue
        if not in_brand_section:
            continue
        href = token.group(2).strip()
        label = re.sub(r"<[^>]+>", " ", token.group(3))
        label = re.sub(r"\s+", " ", label).strip().replace("&amp;", "&")
        if not href or href in seen or not label:
            continue
        seen.add(href)
        brands.append({"label": label, "href": href})
    return brands


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Brand map from the index page")
    parser.add_argument("--out", default=str(AUDIT_ROOT / "data" / "brand_index_map.json"))
    args = parser.parse_args(argv)

    saved = json.loads(COLLECTIONS_JSON.read_text(encoding="utf-8"))
    counts: dict[str, int | None] = {}
    for store in saved.get("stores", []):
        if store.get("domain") != "cosmetics.lk":
            continue
        for entry in store.get("brands", []):
            handle = str(entry.get("handle") or "").lower().split("/")[-1]
            counts[handle] = entry.get("products_count")

    print(f"fetching {INDEX_URL}")
    status, html = fetch(INDEX_URL)
    output: dict = {
        "read_at": datetime.now(timezone.utc).isoformat(),
        "method": (
            "the store's own /pages/all-brands index page, one request; brands are read "
            "from the ai-brand-nav block (alphabetical headings), never inferred from the "
            "unfiltered /collections.json list"
        ),
        "user_agent": USER_AGENT,
        "index_url": INDEX_URL,
        "status": status,
        "rule": (
            "A link is a brand ONLY when it appears inside the index page's brand nav. "
            "Classification is structural, not word-based: a word filter cannot separate "
            "'Cetaphil' from 'all-products-in-sri-lanka'."
        ),
        "brands": [],
        "not_brands": [],
        "totals": {},
    }

    if status != 200 or not html:
        output["note"] = f"the index page returned {status}; nothing classified, not retried"
        Path(args.out).write_text(json.dumps(output, indent=2), encoding="utf-8")
        print(f"  status {status}: recorded and stopped")
        return 0

    block = brand_nav_block(html)
    if block is None:
        output["note"] = (
            "no ai-brand-nav block found on the index page, so no brand could be "
            "confirmed. Nothing is guessed; the store falls back to full_store scans."
        )
        Path(args.out).write_text(json.dumps(output, indent=2), encoding="utf-8")
        print("  no ai-brand-nav block: nothing classified")
        return 0

    brand_links = brands_from_nav(block)
    all_links = extract_links(html)
    brand_hrefs = {link["href"] for link in brand_links}

    for link in brand_links:
        handle = link["href"].rstrip("/").split("/")[-1]
        output["brands"].append({
            "label": link["label"],
            "handle": handle,
            "url": link["href"] if link["href"].startswith("http")
            else f"https://cosmetics.lk{link['href']}",
            "brand_key": re.sub(r"-in-sri-lanka$", "", handle.lower()),
            "products_count": counts.get(handle.lower()),
            "on_index": True,
        })

    for link in all_links:
        if link["href"] in brand_hrefs:
            continue
        handle = link["href"].rstrip("/").split("/")[-1]
        output["not_brands"].append({
            "label": link["label"],
            "handle": handle,
            "url": link["href"] if link["href"].startswith("http")
            else f"https://cosmetics.lk{link['href']}",
        })

    # A brand on the index with no collection cannot be scanned brand-scoped.
    unresolved = [b for b in output["brands"] if b["products_count"] is None]
    output["brands_without_a_count"] = unresolved

    output["totals"] = {
        "collection_links_on_page": len(all_links),
        "brands_on_index": len(output["brands"]),
        "not_brands": len(output["not_brands"]),
        "brands_with_a_count": sum(1 for b in output["brands"] if b["products_count"] is not None),
        "brands_without_a_count": len(unresolved),
        "collections_json_brands_estimate": 89,
        "collections_json_categories_mistaken_for_brands": 30,
    }

    destination = Path(args.out)
    destination.parent.mkdir(parents=True, exist_ok=True)
    destination.write_text(json.dumps(output, indent=2, ensure_ascii=False), encoding="utf-8")

    print()
    print(f"brands on the index        : {output['totals']['brands_on_index']}")
    print(f"not brands (categories etc): {output['totals']['not_brands']}")
    print(f"brands with a product count: {output['totals']['brands_with_a_count']}")
    print(f"brands with no count       : {output['totals']['brands_without_a_count']}")
    print()
    print("first 18 brands:")
    for brand in output["brands"][:18]:
        print(f"  {brand['label'][:30]:30} {str(brand['products_count']):>6}  {brand['url']}")
    print()
    print("first 8 non-brands (would have been crawled as 'brands' from collections.json):")
    for entry in output["not_brands"][:8]:
        print(f"  {entry['label'][:30]:30} {entry['url']}")
    print(f"\nwrote {destination}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
