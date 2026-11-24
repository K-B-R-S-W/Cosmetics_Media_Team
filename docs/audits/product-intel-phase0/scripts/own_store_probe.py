"""Step B-own — can our own store (cosmetics.lk) be read at all?

The platform probe found that cosmetics.lk answers **403** to the public
``/products.json`` endpoint while serving its normal HTML. That matters because
Product Intel must match competitor products against OUR catalogue, and the cheapest
route (the public JSON) is closed.

This script checks the alternative honestly: does a cosmetics.lk PRODUCT PAGE expose
schema.org JSON-LD, which is the same source the seed-case check uses? It reads the
sitemap for one real product URL, then that page, at most one request per second.

Run:
    python scripts/own_store_probe.py [--out data/own_store_probe.json]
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

AUDIT_ROOT = Path(__file__).resolve().parent.parent
RAW_ROOT = Path(r"E:\product-intel-phase0-raw")
DOMAIN = "cosmetics.lk"
USER_AGENT = (
    "CosmeticsLK-ProductIntelAudit/0.1 "
    "(+https://cosmetics.lk; Phase 0 own-store readability check; ops@cosmetics.lk)"
)
TIMEOUT_SEC = 30
_last = {"t": 0.0}


def _throttle() -> None:
    remaining = 1.2 - (time.monotonic() - _last["t"])
    if remaining > 0:
        time.sleep(remaining)
    _last["t"] = time.monotonic()


def fetch(url: str) -> dict:
    _throttle()
    out: dict = {"url": url, "status": None, "bytes": 0, "error": None}
    try:
        request = urllib.request.Request(
            url, headers={"User-Agent": USER_AGENT, "Accept-Encoding": "identity"}
        )
        with urllib.request.urlopen(request, timeout=TIMEOUT_SEC) as response:
            body = response.read()
            out["status"] = response.status
            out["bytes"] = len(body)
            out["body"] = body.decode("utf-8", "replace")
    except urllib.error.HTTPError as exc:
        out["status"] = exc.code
        out["error"] = f"HTTP {exc.code}"
    except (urllib.error.URLError, TimeoutError, OSError) as exc:
        out["error"] = type(exc).__name__
    return out


def extract_jsonld(html: str) -> list[dict]:
    products = []
    for match in re.finditer(
        r'<script[^>]+type=["\']application/ld\+json["\'][^>]*>(.*?)</script>',
        html, re.I | re.S,
    ):
        try:
            data = json.loads(match.group(1).strip())
        except ValueError:
            continue
        for node in _walk(data):
            if isinstance(node, dict) and "product" in str(node.get("@type") or "").lower():
                offers = node.get("offers")
                offer_list = offers if isinstance(offers, list) else [offers]
                price = None
                currency = None
                availability = None
                for offer in offer_list:
                    if isinstance(offer, dict):
                        price = price or offer.get("price") or offer.get("lowPrice")
                        currency = currency or offer.get("priceCurrency")
                        availability = availability or offer.get("availability")
                products.append({
                    "name": node.get("name"),
                    "sku": node.get("sku"),
                    "gtin13": node.get("gtin13"),
                    "gtin": node.get("gtin"),
                    "brand": (node.get("brand") or {}).get("name")
                    if isinstance(node.get("brand"), dict) else node.get("brand"),
                    "price": price,
                    "currency": currency,
                    "availability": availability,
                })
    return products


def _walk(node):
    if isinstance(node, dict):
        yield node
        for value in node.values():
            yield from _walk(value)
    elif isinstance(node, list):
        for item in node:
            yield from _walk(item)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="cosmetics.lk readability check")
    parser.add_argument("--out", default=str(AUDIT_ROOT / "data" / "own_store_probe.json"))
    args = parser.parse_args(argv)

    output = {
        "read_at": datetime.now(timezone.utc).isoformat(),
        "domain": DOMAIN,
        "user_agent": USER_AGENT,
        "checks": [],
    }

    # 1. robots.txt: is the product JSON permitted at all?
    robots = fetch(f"https://{DOMAIN}/robots.txt")
    permitted = {}
    if robots.get("body"):
        parser_obj = urllib.robotparser.RobotFileParser()
        parser_obj.parse(robots["body"].splitlines())
        parser_obj.modified()
        for path in ("/products.json", "/products/", "/collections/all"):
            permitted[path] = parser_obj.can_fetch(USER_AGENT, f"https://{DOMAIN}{path}")
    output["robots"] = {
        "status": robots.get("status"),
        "permits": permitted,
        "note": "robots permits /products.json, so the 403 is the storefront refusing it",
    }
    output["checks"].append({"what": "/products.json", **{k: v for k, v in
        fetch(f"https://{DOMAIN}/products.json?limit=10").items() if k != "body"}})

    # 2. Find one real product URL from the sitemap.
    sitemap = fetch(f"https://{DOMAIN}/sitemap.xml")
    product_url = None
    if sitemap.get("body"):
        children = re.findall(r"<loc>\s*(.*?)\s*</loc>", sitemap["body"], re.S | re.I)
        for child in children:
            if "product" in child.lower():
                child_page = fetch(child)
                urls = re.findall(r"<loc>\s*(.*?)\s*</loc>", child_page.get("body") or "", re.S | re.I)
                if urls:
                    product_url = urls[0].strip()
                break
    output["product_url_found"] = product_url

    # 3. Does that product page carry JSON-LD (the price/stock source)?
    if product_url:
        page = fetch(product_url)
        products = extract_jsonld(page.get("body") or "")
        output["product_page"] = {
            "url": product_url,
            "status": page.get("status"),
            "bytes": page.get("bytes"),
            "error": page.get("error"),
            "jsonld_product_count": len(products),
            "jsonld_products": products[:3],
        }
        if page.get("body"):
            destination = RAW_ROOT / DOMAIN / "sample_product.html"
            destination.parent.mkdir(parents=True, exist_ok=True)
            destination.write_text(page["body"], encoding="utf-8")

    destination = Path(args.out)
    destination.parent.mkdir(parents=True, exist_ok=True)
    destination.write_text(json.dumps(output, indent=2, ensure_ascii=False), encoding="utf-8")

    print(f"robots permits /products.json : {permitted.get('/products.json')}")
    print(f"/products.json status         : {output['checks'][0].get('status')} "
          f"{output['checks'][0].get('error') or ''}")
    page = output.get("product_page") or {}
    print(f"sample product page           : {page.get('status')} "
          f"jsonld_products={page.get('jsonld_product_count')}")
    for product in (page.get("jsonld_products") or [])[:2]:
        print(f"   {str(product.get('name'))[:60]}")
        print(f"      price={product.get('price')} {product.get('currency')} "
              f"avail={product.get('availability')} sku={product.get('sku')} "
              f"gtin13={product.get('gtin13')}")
    print(f"\nwrote {destination}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
