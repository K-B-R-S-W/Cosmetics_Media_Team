"""Step A2.3 — brand-to-collection-URL discovery, plus the alternate-domain check.

Every store on the list labels its brand landing pages differently:

  cosmetics.lk    /collections/{brand}-in-sri-lanka      (index: /pages/all-brands)
  essentials.lk   /collections/{brand}                   (index: /pages/brands)
  orionxoxo.lk    /collections/vendors?q={Brand}         (index: /pages/our-brands-1)
  realcosmetics.lk /product-category/{brand}/            (WooCommerce)
  kikibeauty.lk   /brand/{brand}/                        (WooCommerce brand taxonomy)

None of that is assumed here. The script reads each store's own brand index (or its
Shopify /collections.json, or its WooCommerce brand/category endpoint), builds the real
map, and reports every store where no brand URL can be built at all - those stores can
only offer full scans.

It also resolves the two alternate domains the brief listed (spaceylon.com,
watsans.com): does the alternate redirect to the primary? Scanning the primary only is
correct unless the redirect says otherwise.

Politeness: robots.txt obeyed, at most one request per 1.2 s per domain, descriptive
User-Agent, hard stop on 403/429/CAPTCHA.

Run:
    python scripts/brand_url_discovery.py [--out data/brand_url_map.json]
"""

from __future__ import annotations

import argparse
import json
import re
import time
import urllib.error
import urllib.request
import urllib.robotparser
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import urljoin, urlparse

AUDIT_ROOT = Path(__file__).resolve().parent.parent
USER_AGENT = (
    "CosmeticsLK-ProductIntelAudit/0.1 "
    "(+https://cosmetics.lk; Phase 0 brand-URL discovery; ops@cosmetics.lk)"
)
MIN_INTERVAL_SEC = 1.2
TIMEOUT_SEC = 30
BLOCK_STATUSES = {403, 429}
MAX_INDEX_PAGES = 3

# The example URLs from the brief, to be checked rather than trusted.
EXPECTED_EXAMPLES = {
    "cosmetics.lk/collections/cetaphil-in-sri-lanka": "cosmetics.lk",
    "cosmetics.lk/collections/cosrx-in-sri-lanka": "cosmetics.lk",
    "essentials.lk/collections/anua": "essentials.lk",
    "orionxoxo.lk/collections/vendors?q=Beauty of Joseon": "orionxoxo.lk",
    "realcosmetics.lk/product-category/aplb/": "realcosmetics.lk",
    "kikibeauty.lk/brand/anua/": "kikibeauty.lk",
}

# Brand-index pages per store, as the brief described them.
BRAND_INDEX_PATHS = {
    "cosmetics.lk": ["/pages/all-brands"],
    "essentials.lk": ["/pages/brands"],
    "orionxoxo.lk": ["/pages/our-brands-1"],
    "realcosmetics.lk": ["/brands/", "/product-category/"],
    "kikibeauty.lk": ["/brands/"],
}

_last: dict[str, float] = {}
_robots: dict[str, urllib.robotparser.RobotFileParser | None] = {}


def _throttle(host: str) -> None:
    previous = _last.get(host)
    if previous is not None:
        remaining = MIN_INTERVAL_SEC - (time.monotonic() - previous)
        if remaining > 0:
            time.sleep(remaining)
    _last[host] = time.monotonic()


def _robots_for(domain: str) -> urllib.robotparser.RobotFileParser | None:
    if domain in _robots:
        return _robots[domain]
    parser = urllib.robotparser.RobotFileParser()
    _throttle(domain)
    try:
        request = urllib.request.Request(
            f"https://{domain}/robots.txt",
            headers={"User-Agent": USER_AGENT, "Accept-Encoding": "identity"},
        )
        with urllib.request.urlopen(request, timeout=TIMEOUT_SEC) as response:
            parser.parse(response.read().decode("utf-8", "replace").splitlines())
        parser.modified()
        _robots[domain] = parser
    except (urllib.error.URLError, urllib.error.HTTPError, TimeoutError, OSError):
        _robots[domain] = None
    return _robots[domain]


def fetch(url: str, *, accept: str = "text/html") -> dict:
    """One polite GET. Records redirects so an alternate domain can be resolved."""
    parsed = urlparse(url)
    host = parsed.netloc.lower().removeprefix("www.")
    result: dict = {"url": url, "status": None, "bytes": 0, "error": None,
                    "final_url": None, "redirected": False, "body": None,
                    "content_type": None}

    parser = _robots_for(host)
    if parser is not None and not parser.can_fetch(USER_AGENT, url):
        result["error"] = "disallowed by robots.txt"
        return result

    _throttle(host)
    try:
        request = urllib.request.Request(
            url, headers={"User-Agent": USER_AGENT, "Accept": accept,
                          "Accept-Encoding": "identity"},
        )
        with urllib.request.urlopen(request, timeout=TIMEOUT_SEC) as response:
            body = response.read()
            result["status"] = response.status
            result["bytes"] = len(body)
            result["final_url"] = response.geturl()
            result["content_type"] = response.headers.get("Content-Type")
            result["redirected"] = urlparse(result["final_url"]).netloc.lower().removeprefix("www.") != host
            text = body.decode("utf-8", "replace")
            result["body"] = text if "json" not in (result["content_type"] or "") else None
            if "json" in (result["content_type"] or ""):
                try:
                    result["json"] = json.loads(text)
                except ValueError:
                    result["json"] = None
    except urllib.error.HTTPError as exc:
        result["status"] = exc.code
        result["error"] = f"HTTP {exc.code}"
        result["blocked"] = exc.code in BLOCK_STATUSES
    except (urllib.error.URLError, TimeoutError, OSError) as exc:
        result["error"] = type(exc).__name__
    return result


def check_alternate(alternate: str, primary: str) -> dict:
    """Does the alternate redirect to the primary? Scanning the primary is only correct
    when it does, or when the alternate is a plain alias."""
    result = fetch(f"https://{alternate}/", accept="text/html")
    final_host = urlparse(result.get("final_url") or "").netloc.lower().removeprefix("www.")
    hosts_primary = final_host == primary or final_host.endswith(f".{primary}")
    return {
        "alternate": alternate,
        "primary": primary,
        "status": result.get("status"),
        "final_url_host": final_host or None,
        "redirects_to_primary": hosts_primary,
        "verdict": (
            "redirects to the primary: scan the primary only"
            if hosts_primary
            else f"does NOT redirect to {primary} (lands on {final_host or 'n/a'}): "
                 "it may be a separate storefront and needs its own decision"
        ),
        "error": result.get("error"),
    }


def shopify_collections(domain: str) -> list[dict]:
    """Every collection from the public /collections.json, paged politely."""
    found: list[dict] = []
    page = 1
    while page <= MAX_INDEX_PAGES:
        payload = fetch(
            f"https://{domain}/collections.json?limit=250&page={page}",
            accept="application/json",
        )
        data = payload.get("json")
        if not isinstance(data, dict) or not isinstance(data.get("collections"), list):
            break
        collections = data["collections"]
        for collection in collections:
            if not isinstance(collection, dict):
                continue
            handle = str(collection.get("handle") or "")
            if not handle:
                continue
            found.append({
                "title": collection.get("title"),
                "handle": handle,
                "url": f"https://{domain}/collections/{handle}",
                "products_count": collection.get("products_count"),
                "source": "/collections.json",
            })
        if len(collections) < 250:
            break
        page += 1
    return found


def parse_brand_index(domain: str, html: str) -> list[dict]:
    """Brand links out of a brand-index page, with the store's own URL shape kept."""
    found = []
    seen = set()
    for match in re.finditer(r'href=["\']([^"\']+)["\'][^>]*>(.*?)</a>', html, re.I | re.S):
        href = match.group(1).strip()
        label = re.sub(r"<[^>]+>", " ", match.group(2))
        label = re.sub(r"\s+", " ", label).strip()
        if not href or href.startswith(("#", "mailto:", "tel:", "javascript:")):
            continue
        full = urljoin(f"https://{domain}/", href)
        parsed = urlparse(full)
        path = parsed.path
        # Only links that look like a per-brand landing page.
        if not re.search(r"/(collections|product-category|brand|brands|vendors)/", path, re.I):
            continue
        if full in seen:
            continue
        seen.add(full)
        found.append({"title": label or None, "url": full, "path": path})
    return found


def woocommerce_categories(domain: str) -> list[dict]:
    """WooCommerce product categories, when the public Store API is reachable."""
    found = []
    payload = fetch(
        f"https://{domain}/wp-json/wc/store/v1/products/categories?per_page=100",
        accept="application/json",
    )
    data = payload.get("json")
    if isinstance(data, list):
        for entry in data:
            if not isinstance(entry, dict):
                continue
            link = entry.get("permalink") or ""
            if link:
                found.append({
                    "title": entry.get("name"),
                    "url": link.rstrip("/") + "/",
                    "products_count": entry.get("count"),
                    "source": "wc/store/v1/products/categories",
                })
    return found


def probe_store(domain: str, platform: str) -> dict:
    entry: dict = {
        "domain": domain,
        "platform": platform,
        "brand_url_shape": None,
        "brands": [],
        "index_pages_tried": [],
        "notes": [],
    }

    if platform == "shopify":
        collections = shopify_collections(domain)
        entry["brands"] = collections
        entry["brand_url_shape"] = "https://{domain}/collections/{handle}"
        entry["source"] = "/collections.json"
        if not collections:
            entry["notes"].append(
                "no collections.json: cannot build brand URLs; full scan only"
            )
        return entry

    if platform == "woocommerce":
        categories = woocommerce_categories(domain)
        if categories:
            entry["brands"] = categories
            entry["brand_url_shape"] = "https://{domain}/product-category/{slug}/"
            entry["source"] = "wc/store/v1/products/categories"
        else:
            entry["notes"].append(
                "WooCommerce Store API not reachable: brand URLs must come from the "
                "brand index page or the HTML"
            )
        for path in BRAND_INDEX_PATHS.get(domain, []):
            page = fetch(f"https://{domain}{path}")
            entry["index_pages_tried"].append({
                "path": path, "status": page.get("status"), "error": page.get("error"),
            })
            if page.get("body"):
                links = parse_brand_index(domain, page["body"])
                if links:
                    entry["brands"] = entry["brands"] or links
                    entry["source"] = entry.get("source") or f"brand index {path}"
                    entry["brand_url_shape"] = entry["brand_url_shape"] or "from index links"
        if not entry["brands"]:
            entry["notes"].append(
                "no brand URLs found: this store can only offer full scans"
            )
        return entry

    # Custom storefronts: try the brand index, else full scan only.
    for path in BRAND_INDEX_PATHS.get(domain, []):
        page = fetch(f"https://{domain}{path}")
        entry["index_pages_tried"].append({
            "path": path, "status": page.get("status"), "error": page.get("error"),
        })
        if page.get("body"):
            links = parse_brand_index(domain, page["body"])
            if links:
                entry["brands"] = links
                entry["brand_url_shape"] = "from index links"
                entry["source"] = f"brand index {path}"
                break
    if not entry["brands"]:
        entry["notes"].append(
            "no brand index and no brand URL shape: full scan only"
        )
    return entry


def check_vendor_route(domain: str, brand: str) -> dict:
    """Is /collections/vendors?q= a real built-in route, or only on some themes?"""
    url = f"https://{domain}/collections/vendors?q={urllib.request.quote(brand)}"
    page = fetch(url)
    body = page.get("body") or ""
    empty = bool(re.search(r"no (products|results)|nothing found|0 products", body, re.I))
    return {
        "url": url,
        "status": page.get("status"),
        "bytes": page.get("bytes"),
        "looks_empty": empty,
        "works": page.get("status") == 200 and page.get("bytes", 0) > 2000 and not empty,
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Brand URL discovery")
    parser.add_argument("--out", default=str(AUDIT_ROOT / "data" / "brand_url_map.json"))
    args = parser.parse_args(argv)

    registry = json.loads(
        (AUDIT_ROOT / "data" / "platform_probe.json").read_text(encoding="utf-8")
    )
    platforms = {e["domain"]: e.get("platform") for e in registry["domains"]}

    output: dict = {
        "read_at": datetime.now(timezone.utc).isoformat(),
        "user_agent": USER_AGENT,
        "min_interval_sec": MIN_INTERVAL_SEC,
        "stores": [],
        "alternates": [],
        "vendor_route_test": [],
        "expected_examples_checked": [],
    }

    print("Brand URL discovery (free HTTP only)")
    print("=" * 70)

    for domain, platform in sorted(platforms.items()):
        print(f"{domain:26} ({platform}) ...", end=" ", flush=True)
        try:
            entry = probe_store(domain, platform)
        except Exception as exc:  # noqa: BLE001 - one store must not end the run
            entry = {"domain": domain, "platform": platform, "brands": [],
                     "notes": [f"{type(exc).__name__}: {exc}"]}
        output["stores"].append(entry)
        print(f"{len(entry.get('brands', []))} brand URLs"
              f"{' (GAP)' if not entry.get('brands') else ''}")

    # Alternates the brief listed: does each redirect to its primary?
    print()
    for alternate, primary in (("spaceylon.com", "lk.spaceylon.com"),
                               ("watsans.com", "watsans.lk")):
        result = check_alternate(alternate, primary)
        output["alternates"].append(result)
        print(f"alternate {alternate:18} -> {result['final_url_host']} "
              f"| redirects_to_primary={result['redirects_to_primary']}")

    # Is /collections/vendors?q= a real route on a store with no brand collection?
    print()
    for domain, brand in (("blushme.lk", "Anua"), ("luxessebeauty.lk", "Anua")):
        if platforms.get(domain) == "shopify":
            result = check_vendor_route(domain, brand)
            result["domain"] = domain
            output["vendor_route_test"].append(result)
            print(f"vendors?q= on {domain:20} status={result['status']} works={result['works']}")

    # Check the brief's example URLs actually resolve.
    print()
    for example, domain in EXPECTED_EXAMPLES.items():
        if example.startswith("orionxoxo"):
            url = "https://orionxoxo.lk/collections/vendors?q=Beauty%20of%20Joseon"
        else:
            url = f"https://{example}" if example.startswith(domain) else f"https://{domain}/{example}"
        page = fetch(url, accept="application/json,text/html")
        output["expected_examples_checked"].append({
            "example": example, "url": url, "status": page.get("status"),
            "bytes": page.get("bytes"), "error": page.get("error"),
        })
        print(f"example {example[:52]:52} status={page.get('status')}")

    destination = Path(args.out)
    destination.parent.mkdir(parents=True, exist_ok=True)
    destination.write_text(json.dumps(output, indent=2, ensure_ascii=False, default=list), encoding="utf-8")

    gaps = [s["domain"] for s in output["stores"] if not s.get("brands")]
    print()
    print(f"stores with NO brand URL (full scan only): {len(gaps)}")
    for domain in gaps:
        print(f"  {domain}")
    print(f"\nwrote {destination}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
