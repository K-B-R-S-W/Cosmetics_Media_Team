"""One-off probe: can Bright Data return the four bodies "Check price" reads?

Spends AT MOST FOUR credits per run: the target list is fixed at four, each one
reserves one credit through ``reserve_product_intel_brightdata_credit`` (the
monthly ledger from migration 053) and sends exactly one scrape request. Nothing
is retried; a 202 is followed by polling that same snapshot, which costs nothing.

Prints pass/fail, size and price only. Never the key, dataset id or a body.

    python scripts/product_intel_probe_brightdata.py            # dry run, free
    python scripts/product_intel_probe_brightdata.py --spend    # up to 4 credits
"""

from __future__ import annotations

import json
import os
import sys
import time
from pathlib import Path
from urllib.parse import quote_plus

import requests

for _candidate in (Path.cwd(), Path(__file__).resolve().parents[1] / "backend", Path("/app")):
    if (_candidate / "product_intel").is_dir():
        sys.path.insert(0, str(_candidate))
        break

from product_intel import brightdata_fallback as bd  # noqa: E402
from product_intel import repository as repo  # noqa: E402
from product_intel.extract.custom.base import parse_jsonld_page  # noqa: E402
from product_intel.models import StoreConfig  # noqa: E402
from product_intel.polite_http import PoliteHttp  # noqa: E402

SUGGEST_QUERY = quote_plus("Tresemme Anti Breakage")

# (name, store domain, kind, url, last saved price in LKR)
TARGETS = (
    ("shopify_js", "essentials.lk", "product_js",
     "https://essentials.lk/products/tresemme-anti-breakage-shampoo-828ml-1.js?country=LK", 4900.0),
    ("shopify_suggest", "essentials.lk", "search_json",
     f"https://essentials.lk/search/suggest.json?q={SUGGEST_QUERY}"
     "&resources[type]=product&resources[limit]=10&country=LK", 4900.0),
    ("woo_item", "realcosmetics.lk", "woo_json",
     "https://realcosmetics.lk/wp-json/wc/store/v1/products/8627", 4950.0),
    ("custom_html", "beautyharbour.lk", "html",
     "https://beautyharbour.lk/product/cerave-acne-control-gel-30ml", 9900.0),
)
MAX_CREDITS = 4


def judge(kind: str, body: str, url: str, store: StoreConfig) -> tuple[bool, str]:
    """(passed, price description) for one body. Never returns body text."""
    if kind == "html":
        offers, priced = parse_jsonld_page(body, url, store)
        if not priced:
            return False, "parser found no price"
        offer = offers[0]
        return True, f"{offer['price_lkr']} {offer['currency']}"
    try:
        data = json.loads(body)
    except ValueError:
        return False, "body is not JSON"
    try:
        if kind == "product_js":
            cents = [v["price"] for v in data["variants"]]
            if not cents:
                return False, "no variants"
            return True, f"raw={cents[0]} -> {cents[0] / 100:.2f} (cents)"
        if kind == "search_json":
            products = data["resources"]["results"]["products"]
            if not products:
                return False, "empty products list"
            return True, f"raw={products[0]['price']} ({len(products)} results)"
        prices = data["prices"]
        minor = int(prices["currency_minor_unit"])
        price = int(prices["price"]) / (10 ** minor)
        code = str(prices["currency_code"])
        return code == "LKR", f"{price:.2f} {code}"
    except (KeyError, TypeError, ValueError, IndexError):
        return False, "unexpected shape"


def through_brightdata(config: bd.Settings, url: str) -> tuple[str | None, str]:
    """(page_html, reason). Exactly one scrape POST."""
    session = requests.Session()
    session.trust_env = False
    headers = {"Authorization": f"Bearer {config.api_key}"}
    entry = {"url": url, "country": "LK"}
    try:
        response = session.post(
            bd.SCRAPE_ENDPOINT,
            params={"dataset_id": config.dataset_id, "format": "json", "include_errors": "true"},
            json={"input": [entry]},
            headers=headers,
            timeout=config.timeout_sec,
        )
        if response.status_code == 202:
            snapshot = str(response.json().get("snapshot_id") or "")
            deadline = time.monotonic() + 180
            state = ""
            while snapshot and time.monotonic() < deadline:
                progress = session.get(
                    bd.PROGRESS_ENDPOINT.format(snapshot_id=snapshot), headers=headers, timeout=30
                )
                state = str(progress.json().get("status") or "").lower()
                if state in ("ready", "failed", "error"):
                    break
                time.sleep(10)
            if state != "ready":
                return None, f"snapshot {state or 'missing'}"
            response = session.get(
                bd.SNAPSHOT_ENDPOINT.format(snapshot_id=snapshot),
                params={"format": "json"}, headers=headers, timeout=60,
            )
        if response.status_code != 200:
            return None, f"HTTP {response.status_code}"
        records = response.json()
        if not isinstance(records, list) or len(records) != 1:
            return None, "unexpected record count"
        if records[0].get("error"):
            return None, "record error"
        html = records[0].get("page_html")
        if not isinstance(html, str) or not html.strip():
            return None, "no page_html"
        return html, "ok"
    except (requests.RequestException, ValueError, AttributeError) as exc:
        return None, type(exc).__name__


def main() -> int:
    spend = "--spend" in sys.argv[1:]
    config = bd.settings()
    month = bd.utc_month_key()
    print(f"enabled={config.enabled} configured={config.configured} "
          f"all_shopify={config.all_shopify}")
    print(f"hosts={','.join(config.hosts)} (explicitly set: {bool(os.getenv(bd.HOSTS_ENV))})")
    print(f"month={month} used={repo.brightdata_used_credits(month)} "
          f"ceiling={config.ceiling} competitor_reserve={config.competitor_reserve}")
    if spend and not config.configured:
        print("Bright Data is not configured here; nothing sent")
        return 2

    client = PoliteHttp(timeout_sec=30)
    cap = max(0, config.ceiling - config.competitor_reserve)
    reserved = 0
    for name, domain, kind, url, saved in TARGETS:
        row = repo.get_store_by_domain(domain)
        store = StoreConfig.from_row(row)
        direct = client.fetch(url, cap=8_000_000)
        if direct.ok:
            passed, price = judge(kind, direct.text, url, store)
            print(f"{name} direct: {'PASS' if passed else 'FAIL'} "
                  f"bytes={len(direct.content)} price={price} saved={saved}")
        else:
            print(f"{name} direct: FAIL {direct.error_class}")
        if direct.error_class == "robots_disallowed" or not spend:
            continue
        if reserved >= MAX_CREDITS:
            break
        budget = repo.reserve_brightdata_credit(month, cap)
        if not budget["allowed"]:
            print(f"{name} brightdata: not sent, budget refused")
            break
        reserved += 1
        body, reason = through_brightdata(config, url)
        passed, price = judge(kind, body, url, store) if body is not None else (False, reason)
        size = len(body.encode("utf-8")) if body is not None else 0
        print(f"{name} brightdata: {'PASS' if passed else 'FAIL'} bytes={size} price={price}")
        if not passed:
            repo.record_brightdata_failure(month)
        repo.record_brightdata_request({
            "month_key": month, "store_id": None, "scan_id": None, "page": 1,
            "outcome": "ok" if passed else "failed",
            "reason": None if passed else "probe",
        })
    print(f"credits reserved by this run: {reserved}; "
          f"month used now={repo.brightdata_used_credits(month)}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
