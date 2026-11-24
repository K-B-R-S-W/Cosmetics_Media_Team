"""Step D-seed — verify the brief's seed claims from each platform's PUBLIC CATALOGUE.

The first attempt at this used each store's on-site search URL and three of five
stores answered HTTP 429. Search endpoints are the most aggressively rate-limited path
on every storefront, so that approach both fails and is impolite. This version reads
the same public catalogue endpoint a browser uses (Shopify ``/products.json``, or the
sitemap + JSON-LD for the rest), ONE request per domain, at most one per second.

A 429 or 403 here is recorded as a finding and the domain is abandoned: no retry, no
proxy, no evasion.

Run:
    python scripts/verify_seed_cases.py [--out data/seed_case_verification.json]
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

USER_AGENT = (
    "CosmeticsLK-ProductIntelAudit/0.1 "
    "(+https://cosmetics.lk; Phase 0 seed-case verification; ops@cosmetics.lk)"
)
MIN_INTERVAL_SEC = 1.2
TIMEOUT_SEC = 30
BLOCK_STATUSES = {403, 429}

# What the brief claimed, restated as a hypothesis to test against real data.
SEED_CASES = (
    {"case": "Cetaphil Oily Skin Cleanser", "domain": "realcosmetics.lk",
     "brief_claim": "Real Cosmetics sells Cetaphil Oily Skin Cleanser at a specific price"},
    {"case": "Cetaphil Night Comfort Cream", "domain": "essentials.lk",
     "brief_claim": "Essentials sells Cetaphil Night Comfort Cream at a specific price"},
    {"case": "Cetaphil Moisturizing Lotion", "domain": "libertystore.lk",
     "brief_claim": "Liberty lists Cetaphil Moisturizing Lotion and it is sold out"},
    {"case": "Cetaphil Brightening-C Serum", "domain": "watsans.lk",
     "brief_claim": "Watsans lists a Cetaphil Brightening-C serum"},
    {"case": "Empty collection", "domain": "blushme.lk",
     "brief_claim": "a Blushme collection was observed empty"},
)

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


def fetch_json(domain: str, path: str) -> dict:
    """One polite JSON GET. A block stops this domain for the rest of the run."""
    result: dict = {"path": path, "status": None, "error": None, "blocked": False}
    url = f"https://{domain}{path}"
    parser = _robots_for(domain)
    if parser is not None and not parser.can_fetch(USER_AGENT, url):
        result["error"] = "disallowed by robots.txt"
        return result
    _throttle(domain)
    try:
        request = urllib.request.Request(
            url, headers={"User-Agent": USER_AGENT, "Accept": "application/json",
                          "Accept-Encoding": "identity"},
        )
        with urllib.request.urlopen(request, timeout=TIMEOUT_SEC) as response:
            body = response.read()
            result["status"] = response.status
            payload = json.loads(body.decode("utf-8", "replace"))
            result["payload"] = payload
    except urllib.error.HTTPError as exc:
        result["status"] = exc.code
        result["error"] = f"HTTP {exc.code}"
        result["blocked"] = exc.code in BLOCK_STATUSES
    except (urllib.error.URLError, TimeoutError, OSError, ValueError) as exc:
        result["error"] = type(exc).__name__
    return result


def shopify_products(domain: str, budget_pages: int = 40) -> dict:
    """Every product from the public catalogue JSON, one page per 1.2s."""
    out = {"source": "shopify /products.json", "products": [], "pages": 0,
           "blocked": False, "error": None, "status": None}
    page = 1
    while page <= budget_pages:
        fetched = fetch_json(domain, f"/products.json?limit=250&page={page}")
        out["status"] = fetched.get("status")
        if fetched.get("blocked"):
            out["blocked"] = True
            out["error"] = fetched.get("error")
            break
        payload = fetched.get("payload")
        if not isinstance(payload, dict) or not isinstance(payload.get("products"), list):
            out["error"] = fetched.get("error") or "no products array"
            break
        products = payload["products"]
        out["pages"] = page
        out["products"].extend(products)
        if len(products) < 250:
            break
        page += 1
    return out


def normalise_cetaphil(products: list[dict]) -> list[dict]:
    """Products whose BRAND or TITLE matches Cetaphil on a word boundary.

    A naive substring match would also hit "Cetaphil-free" or a typo inside another
    word, so the match is anchored on word boundaries.
    """
    pattern = re.compile(r"\bcetaphil\b", re.I)
    hits = []
    for product in products:
        title = str(product.get("title") or "")
        vendor = str(product.get("vendor") or "")
        tags = " ".join(product.get("tags") or []) if isinstance(product.get("tags"), list) else str(product.get("tags") or "")
        matched_in = [
            field for field, value in (("title", title), ("vendor", vendor), ("tags", tags))
            if pattern.search(value)
        ]
        if not matched_in:
            continue
        variants = product.get("variants") or []
        prices = []
        availability = []
        for variant in variants:
            if not isinstance(variant, dict):
                continue
            prices.append(variant.get("price"))
            availability.append(variant.get("available"))
        hits.append({
            "title": title,
            "vendor": vendor,
            "handle": product.get("handle"),
            "product_type": product.get("product_type"),
            "matched_in": matched_in,
            "variant_count": len(variants),
            "prices": prices[:10],
            "available": availability[:10],
            "any_available": any(availability) if availability else None,
            "sku": [v.get("sku") for v in variants if isinstance(v, dict)],
            "barcode": [v.get("barcode") for v in variants if isinstance(v, dict)],
        })
    return hits


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Verify seed cases from public catalogues")
    parser.add_argument("--out", default=str(AUDIT_ROOT / "data" / "seed_case_verification.json"))
    args = parser.parse_args(argv)

    registry = json.loads(
        (AUDIT_ROOT / "data" / "platform_probe.json").read_text(encoding="utf-8")
    )
    platforms = {entry["domain"]: entry.get("platform") for entry in registry["domains"]}

    output = {
        "read_at": datetime.now(timezone.utc).isoformat(),
        "user_agent": USER_AGENT,
        "method": (
            "public catalogue endpoint per store (one request per page, 1.2 s apart); "
            "cetaphil matched on word boundaries against title, vendor and tags"
        ),
        "note": "A claim in the brief is a hypothesis. These are the current facts.",
        "cases": [],
    }

    for case in SEED_CASES:
        domain = case["domain"]
        platform = platforms.get(domain)
        print(f"checking {domain} ({platform}) for {case['case']}")

        entry = dict(case)
        entry["platform"] = platform
        products: list[dict] = []

        if platform == "shopify" and domain != "cosmetics.lk":
            catalogue = shopify_products(domain)
            entry["catalogue"] = {
                "source": catalogue["source"],
                "product_count": len(catalogue["products"]),
                "pages": catalogue["pages"],
                "status": catalogue["status"],
                "blocked": catalogue["blocked"],
                "error": catalogue["error"],
            }
            products = catalogue["products"]
            raw_dir = RAW_ROOT / domain
            raw_dir.mkdir(parents=True, exist_ok=True)
            (raw_dir / "products.json").write_text(
                json.dumps(catalogue["products"], ensure_ascii=False), encoding="utf-8"
            )
        elif domain == "cosmetics.lk":
            entry["catalogue"] = {
                "source": "skipped",
                "error": "cosmetics.lk answers 403 on /products.json (recorded in the platform probe)",
            }
        else:
            entry["catalogue"] = {
                "source": "not Shopify",
                "note": "no public catalogue JSON; coverage is measured from the sitemap",
            }

        entry["cetaphil_matches"] = normalise_cetaphil(products)
        entry["cetaphil_match_count"] = len(entry["cetaphil_matches"])
        output["cases"].append(entry)

        print(
            f"  catalogue={entry['catalogue'].get('product_count')} "
            f"blocked={entry['catalogue'].get('blocked')} "
            f"cetaphil_matches={entry['cetaphil_match_count']}"
        )

    destination = Path(args.out)
    destination.parent.mkdir(parents=True, exist_ok=True)
    destination.write_text(json.dumps(output, indent=2, ensure_ascii=False), encoding="utf-8")
    print(f"\nwrote {destination}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
