"""Step B3b — save each Shopify store's real public catalogue for offline analysis.

This is the ground truth the pilot's coverage is measured against, and the input to the
offline matching experiment. It reads only the store's own public catalogue JSON
(``/products.json``), obeys robots.txt, and waits 1.2 s between pages.

Raw output goes OUTSIDE git (it is large); only the derived numbers are committed.

Run:
    python scripts/collect_catalogues.py
"""

from __future__ import annotations

import json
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
    "(+https://cosmetics.lk; Phase 0 ground-truth catalogue read; ops@cosmetics.lk)"
)
MIN_INTERVAL_SEC = 1.2
TIMEOUT_SEC = 30
BLOCK_STATUSES = {403, 429}
MAX_PAGES = 80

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


def save_catalogue(domain: str) -> dict:
    """Page through the public catalogue and save the raw products outside git."""
    out: dict = {
        "domain": domain, "source": "/products.json", "pages": 0, "products": 0,
        "status": None, "blocked": False, "error": None, "path": None,
    }
    parser = _robots_for(domain)
    probe = f"https://{domain}/products.json?limit=1"
    if parser is not None and not parser.can_fetch(USER_AGENT, probe):
        out["error"] = "disallowed by robots.txt"
        return out

    collected: list[dict] = []
    page = 1
    while page <= MAX_PAGES:
        url = f"https://{domain}/products.json?limit=250&page={page}"
        _throttle(domain)
        try:
            request = urllib.request.Request(
                url, headers={"User-Agent": USER_AGENT, "Accept": "application/json",
                              "Accept-Encoding": "identity"},
            )
            with urllib.request.urlopen(request, timeout=TIMEOUT_SEC) as response:
                out["status"] = response.status
                payload = json.loads(response.read().decode("utf-8", "replace"))
        except urllib.error.HTTPError as exc:
            out["status"] = exc.code
            out["error"] = f"HTTP {exc.code}"
            out["blocked"] = exc.code in BLOCK_STATUSES
            break
        except (urllib.error.URLError, TimeoutError, OSError, ValueError) as exc:
            out["error"] = type(exc).__name__
            break
        products = payload.get("products") if isinstance(payload, dict) else None
        if not isinstance(products, list) or not products:
            break
        collected.extend(products)
        out["pages"] = page
        if len(products) < 250:
            break
        page += 1

    out["products"] = len(collected)
    destination = RAW_ROOT / domain / "products.json"
    destination.parent.mkdir(parents=True, exist_ok=True)
    destination.write_text(json.dumps(collected, ensure_ascii=False), encoding="utf-8")
    out["path"] = str(destination)
    return out


def main() -> int:
    probe = json.loads(
        (AUDIT_ROOT / "data" / "platform_probe.json").read_text(encoding="utf-8")
    )
    shopify = [
        entry["domain"] for entry in probe["domains"]
        if entry.get("platform") == "shopify"
    ]
    print(f"Shopify stores to collect: {len(shopify)}")

    results = []
    for domain in shopify:
        print(f"  {domain} ...", end=" ", flush=True)
        entry = save_catalogue(domain)
        results.append(entry)
        print(
            f"{entry['products']} products in {entry['pages']} page(s)"
            f"{' BLOCKED' if entry['blocked'] else ''}"
            f"{' ' + entry['error'] if entry['error'] else ''}"
        )

    output = {
        "read_at": datetime.now(timezone.utc).isoformat(),
        "user_agent": USER_AGENT,
        "min_interval_sec": MIN_INTERVAL_SEC,
        "stores": results,
        "totals": {
            "stores": len(results),
            "products": sum(entry["products"] for entry in results),
            "blocked": sum(1 for entry in results if entry["blocked"]),
        },
    }
    destination = AUDIT_ROOT / "data" / "catalogue_ground_truth.json"
    destination.write_text(json.dumps(output, indent=2, ensure_ascii=False), encoding="utf-8")
    print(f"\nwrote {destination}")
    print(f"total products: {output['totals']['products']}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
