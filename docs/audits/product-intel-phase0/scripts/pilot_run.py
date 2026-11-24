"""The Phase 0 pilot runner: ledger-gated, capped, dry-run by default.

This is the ONLY script in Phase 0 that can spend money, and it will not do so unless
all of the following are true:

  1. ``--confirm-spend`` is passed (a bare run prints the plan and calls nothing);
  2. the ledger accepts the worst case for the run's bucket (see ``ledger.py``);
  3. every cap the actor supports is set on the run:
     ``max_total_charge_usd``, ``max_items``, ``run_timeout`` and ``memory_mbytes``.

It then polls the run, aborts through the API if live usage passes the cap, and
reconciles the REAL cost from the run object into the ledger.

Raw datasets are written OUTSIDE git. Only a 20-item sample is written into
``samples/`` by ``--sample-out``.

Run (no spend):
    python scripts/pilot_run.py --actor owlabee/ecommerce-scraper \
        --store realcosmetics.lk --bucket smoke --max-items 25
Run (spends):
    python scripts/pilot_run.py ... --confirm-spend
"""

from __future__ import annotations

import argparse
import json
import os
import re
import sys
import time
import urllib.error
import urllib.request
from datetime import datetime, timezone
from decimal import Decimal
from pathlib import Path
from urllib.parse import urlparse

sys.path.insert(0, str(Path(__file__).resolve().parent))

from ledger import ActorPrice, BudgetRefused, Ledger, precise  # noqa: E402

AUDIT_ROOT = Path(__file__).resolve().parent.parent
RAW_ROOT = Path(r"E:\product-intel-phase0-raw")
BACKEND = AUDIT_ROOT.parents[2] / "cosmetics-video-qc" / "backend"
API = "https://api.apify.com/v2"

# Hard ceiling on one run's wall clock and memory. Both are set on every run so a
# stalled actor cannot bill compute indefinitely.
RUN_TIMEOUT_SEC = 900
RUN_MEMORY_MB = 1024
POLL_INTERVAL_SEC = 5

# Per-actor input shape. Every entry maps a target URL onto the actor's own inputs.
#
# Run 16b restricts paid work to topapi. Its templates take a full URL rather than a
# bare domain because two of the six planned runs are COLLECTION URLs (a brand landing
# page), and the checkout-URL shape must reach the actor unchanged.
INPUT_TEMPLATES = {
    "topapi/ecommerce-product-scraper": {
        "item_cap_field": "maxProductResults",
        "crawl_input": "startUrls",
        # startUrls: the exact page to crawl. storeUrls stays EMPTY on purpose: the
        # readme says "Empty = the stores of your Start URLs", and filling it would
        # turn a collection test into a whole-store keyword search.
        "build": lambda target_url, max_items: {
            "startUrls": [{"url": target_url}],
            "scrapeProductDetails": True,
            "includeVariants": True,
            "includeDescription": False,
            # Keep the crawl on the start domain unless the store itself links out.
            "urlIncludePatterns": [f"{urlparse(target_url).netloc}/*"],
            **({"maxProductResults": int(max_items)} if max_items else {}),
        },
    },
}


def token() -> str:
    from dotenv import load_dotenv

    load_dotenv(BACKEND / ".env")
    value = (os.getenv("APIFY_API_TOKEN_PRODUCT_INTEL_1") or "").strip()
    if not value:
        raise SystemExit("APIFY_API_TOKEN_PRODUCT_INTEL_1 is not set in backend/.env")
    return value


def normalise_target(raw: str) -> str:
    """Accept a bare domain or a full URL and return the URL to crawl.

    Both shapes are used in the run plan: ``cosmetics.lk`` for a store and
    ``https://cosmetics.lk/collections/cosrx-in-sri-lanka`` for a collection test.
    A bare domain gets a trailing slash; an explicit URL is kept byte-for-byte so a
    collection path is never rewritten into a store root.
    """
    text = str(raw or "").strip()
    if not text:
        raise SystemExit("empty target")
    if text.startswith(("http://", "https://")):
        return text
    return f"https://{text.rstrip('/')}/"


def is_bare_root(url: str) -> bool:
    """True when this URL is a store ROOT rather than a listing.

    Run 1 started on ``https://cosmetics.lk/`` and the actor treated the home page as a
    single product page, delivering 1 row and charging for it. A root URL therefore
    cannot produce a catalogue, so it is rejected before any spend.
    """
    parsed = urlparse(url)
    return parsed.path in ("", "/")


def require_listing_url(url: str, *, allow_root: bool = False) -> None:
    """Refuse a run whose start URL cannot yield a product list."""
    if allow_root or not is_bare_root(url):
        return
    raise SystemExit(
        f"REFUSED before spending: {url} is a store ROOT, not a listing.\n"
        "Run 1 proved the actor reads a home page as a single product page and returns "
        "one row. Use a listing URL instead, e.g.\n"
        "  Shopify      https://<domain>/collections/<handle>\n"
        "  WooCommerce  https://<domain>/product-category/<slug>/\n"
        "Pass --allow-root only if a single-product probe is genuinely what you want."
    )


def redact(text: str, secret: str) -> str:
    return str(text).replace(secret, "[redacted]") if secret else str(text)


def _api(method: str, path: str, secret: str, body: dict | None = None) -> dict | None:
    data = json.dumps(body).encode() if body is not None else None
    request = urllib.request.Request(
        f"{API}{path}",
        data=data,
        method=method,
        headers={
            "Authorization": f"Bearer {secret}",
            "Content-Type": "application/json",
            "Accept": "application/json",
        },
    )
    try:
        with urllib.request.urlopen(request, timeout=60) as response:
            payload = response.read().decode("utf-8", "replace")
            return json.loads(payload) if payload.strip() else {}
    except urllib.error.HTTPError as exc:
        detail = ""
        try:
            detail = exc.read().decode("utf-8", "replace")[:400]
        except Exception:  # noqa: BLE001
            pass
        print(f"  API {method} {path} -> HTTP {exc.code}: {redact(detail, secret)}")
        return None
    except (urllib.error.URLError, TimeoutError, OSError, ValueError) as exc:
        print(f"  API {method} {path} -> {type(exc).__name__}")
        return None


def price_for(ledger: Ledger, actor: str) -> ActorPrice:
    table = (ledger.data.get("verified_prices") or {}).get("actors") or {}
    if actor not in table:
        raise SystemExit(f"No verified price recorded for {actor}; verify it before spending")
    return ActorPrice.from_dict({"actor": actor, **table[actor]})


def start_run(
    actor: str, run_input: dict, secret: str, *, max_items: int | None,
    max_total_charge_usd: Decimal,
) -> dict | None:
    """Start the run with every cap the API supports set explicitly."""
    slug = actor.replace("/", "~", 1)
    body = {
        "maxItems": int(max_items) if max_items else None,
        "maxTotalChargeUsd": float(max_total_charge_usd),
        "runTimeoutSecs": RUN_TIMEOUT_SEC,
        "memoryMbytes": RUN_MEMORY_MB,
    }
    # maxTotalChargeUsd and maxItems are run-level options; a null is omitted so the
    # actor's own default applies where we deliberately left it uncapped by items.
    body = {key: value for key, value in body.items() if value is not None}
    payload = _api("POST", f"/acts/{slug}/runs?{_query(body)}", secret, body=run_input)
    if payload is None:
        return None
    return payload.get("data") or {}


def _query(params: dict) -> str:
    return "&".join(f"{key}={urllib.request.quote(str(value))}" for key, value in params.items())


def run_detail(run_id: str, secret: str) -> dict | None:
    payload = _api("GET", f"/actor-runs/{run_id}", secret)
    return (payload or {}).get("data") if payload else None


def actual_cost(detail: dict) -> tuple[Decimal | None, dict]:
    """(cost from the run object, raw evidence) — never an invented number."""
    evidence: dict = {}
    usage = detail.get("usageTotalUsd")
    counts = detail.get("chargedEventCounts") or {}
    pricing = ((detail.get("pricingInfo") or {}).get("pricingPerEvent") or {}).get(
        "actorChargeEvents"
    ) or {}
    evidence["usageTotalUsd"] = usage
    evidence["chargedEventCounts"] = counts
    if not isinstance(pricing, dict):
        pricing = {}

    event_total = Decimal("0")
    event_found = False
    for name, count in counts.items():
        event = pricing.get(name) or {}
        price = event.get("eventPriceUsd")
        if price is None:
            tiers = event.get("eventTieredPricingUsd") or {}
            if isinstance(tiers, dict):
                free = tiers.get("FREE") or {}
                price = free.get("tieredEventPriceUsd")
        try:
            event_total += Decimal(str(count)) * Decimal(str(price))
            event_found = True
        except (TypeError, ValueError):
            continue
    evidence["event_cost_usd"] = str(precise(event_total)) if event_found else None

    candidates = []
    if usage is not None:
        try:
            candidates.append(Decimal(str(usage)))
        except (TypeError, ValueError):
            pass
    if event_found:
        candidates.append(event_total)
    if not candidates:
        return None, evidence
    # 6 dp, not cents: topapi charges $0.00045 per product, and rounding that to $0.00
    # would make a real run look free and leave the cap check drifting.
    return precise(max(candidates)), evidence


def poll_run(run_id: str, secret: str, cap: Decimal) -> tuple[dict | None, bool]:
    """Poll until the run finishes; abort through the API if usage passes the cap."""
    started = time.monotonic()
    aborted = False
    while True:
        detail = run_detail(run_id, secret)
        if detail is None:
            return None, aborted
        status = str(detail.get("status") or "").upper()
        live = detail.get("usageTotalUsd")
        if live is not None:
            try:
                if Decimal(str(live)) > cap:
                    print(f"  live usage ${live} passed the ${cap} cap: aborting the run")
                    _api("POST", f"/actor-runs/{run_id}/abort", secret)
                    aborted = True
            except (TypeError, ValueError, ArithmeticError):
                pass
        if status in ("SUCCEEDED", "FAILED", "ABORTED", "TIMED-OUT"):
            return detail, aborted
        if time.monotonic() - started > RUN_TIMEOUT_SEC + 60:
            print("  local poll deadline reached: aborting the run")
            _api("POST", f"/actor-runs/{run_id}/abort", secret)
            aborted = True
            return run_detail(run_id, secret), aborted
        time.sleep(POLL_INTERVAL_SEC)


def _row_price(row: dict):
    offers = row.get("offers")
    if isinstance(offers, dict):
        return offers.get("price")
    if isinstance(offers, list) and offers and isinstance(offers[0], dict):
        return offers[0].get("price")
    for key in ("price", "salePrice", "regularPrice"):
        if row.get(key) not in (None, ""):
            return row.get(key)
    return None


def _row_availability(row: dict):
    offers = row.get("offers")
    if isinstance(offers, dict):
        return offers.get("availability")
    if isinstance(offers, list) and offers and isinstance(offers[0], dict):
        return offers[0].get("availability")
    return row.get("availability")


def _row_brand(row: dict):
    brand = row.get("brand")
    if isinstance(brand, dict):
        return brand.get("name")
    return brand


def analyse_items(items: list[dict], target_url: str, *, expect: int | None = None) -> dict:
    """The Step C questions, answered from the rows actually returned.

    These are the things the manual apify run failed on and the pilot must check for
    topapi: off-domain rows, variant-URL duplicates, and whether the fields the product
    depends on (availability, gtin, sku, compare-at, variants) are filled at all.
    """
    target_host = urlparse(target_url).netloc.lower().removeprefix("www.")
    off_domain = []
    variant_rows = 0
    distinct_products = set()
    availability_filled = gtin_filled = sku_filled = compare_at_filled = 0
    variant_lists = 0
    brands = {}

    for row in items:
        url = str(row.get("url") or "")
        host = urlparse(url).netloc.lower().removeprefix("www.") if url else ""
        if host and host != target_host:
            off_domain.append(url)
        if re.search(r"[?&]variant=", url, re.I):
            variant_rows += 1
        if url:
            parsed = urlparse(url)
            distinct_products.add(f"{parsed.scheme}://{parsed.netloc}{parsed.path}")

        if _row_availability(row) not in (None, ""):
            availability_filled += 1
        if row.get("gtin") not in (None, ""):
            gtin_filled += 1
        sku = row.get("sku")
        if isinstance(sku, list):
            if any(v for v in sku):
                sku_filled += 1
        elif sku not in (None, ""):
            sku_filled += 1
        if row.get("compareAtPrice") not in (None, "") or row.get("originalPrice") not in (None, ""):
            compare_at_filled += 1
        if isinstance(row.get("variants"), list) and row["variants"]:
            variant_lists += 1
        brand = _row_brand(row)
        if brand:
            brands[str(brand)] = brands.get(str(brand), 0) + 1

    return {
        "target_host": target_host,
        "rows": len(items),
        "distinct_products": len(distinct_products),
        "variant_duplicate_rows": variant_rows,
        "off_domain_rows": len(off_domain),
        "off_domain_examples": off_domain[:5],
        "availability_filled": availability_filled,
        "gtin_filled": gtin_filled,
        "sku_filled": sku_filled,
        "compare_at_filled": compare_at_filled,
        "rows_with_variant_list": variant_lists,
        "distinct_brands": len(brands),
        "expected": expect,
        "count_matches_expect": (len(items) == expect) if expect is not None else None,
    }


def fetch_dataset(dataset_id: str, secret: str) -> list[dict]:
    items: list[dict] = []
    offset = 0
    limit = 1000
    while True:
        payload = _api("GET", f"/datasets/{dataset_id}/items?offset={offset}&limit={limit}&clean=false", secret)
        if not isinstance(payload, list) or not payload:
            break
        items.extend(payload)
        if len(payload) < limit:
            break
        offset += limit
    return items


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Ledger-gated Phase 0 pilot runner")
    parser.add_argument("--actor", required=True)
    parser.add_argument(
        "--store", required=True,
        help="a bare domain (cosmetics.lk) or a full URL for a collection test",
    )
    parser.add_argument(
        "--mode", default="store", choices=["store", "compare", "collection"],
        help="store = crawl the page; compare = mirror the manual apify run; "
             "collection = brand-URL test with an expected item count",
    )
    parser.add_argument("--expect", type=int, default=None,
                        help="expected item count, for a collection test")
    parser.add_argument("--allow-root", action="store_true",
                        help="permit a store ROOT start URL (Run 1 proved it yields 1 row)")
    parser.add_argument("--bucket", required=True, choices=["step_c", "reserve"])
    parser.add_argument("--max-items", type=int, default=None,
                        help="item cap; omit ONLY when the charge cap alone bounds the run")
    parser.add_argument("--max-charge-usd", default=None,
                        help="maxTotalChargeUsd for this run; defaults to the bucket allocation")
    parser.add_argument("--label", default="", help="short label recorded in the ledger")
    parser.add_argument("--confirm-spend", action="store_true",
                        help="actually start a paid run (default: dry run, calls nothing)")
    parser.add_argument("--sample-out", default=None,
                        help="write a 20-item sample JSON here (git-safe)")
    parser.add_argument("--sample-size", type=int, default=20)
    args = parser.parse_args(argv)

    if args.actor not in INPUT_TEMPLATES:
        raise SystemExit(f"No input template for {args.actor}")

    ledger = Ledger.load()
    price = price_for(ledger, args.actor)

    allocation = ledger.allocated_for(args.actor, args.bucket)
    charge_cap = (
        Decimal(str(args.max_charge_usd)) if args.max_charge_usd else allocation
    )
    template = INPUT_TEMPLATES[args.actor]
    target_url = normalise_target(args.store)
    # Refuse a root URL before spending: Run 1 proved it yields a single row.
    require_listing_url(target_url, allow_root=args.allow_root)
    run_input = template["build"](target_url, args.max_items)

    mode_note = {
        "compare": "COMPARE MODE: mirrors the manual apify run on the same URL and cap, "
                   "so the two datasets are directly comparable",
        "collection": "COLLECTION TEST MODE: crawls one brand/collection URL to check the "
                      "item count against the expected count and whether pagination works",
        "store": "STORE MODE: crawls the given page",
    }.get(args.mode, args.mode)

    print("Phase 0 pilot run plan (topapi only, Run 16b)")
    print("=" * 72)
    print(f"mode             : {mode_note}")
    print(f"actor            : {args.actor}")
    print(f"target           : {args.store}")
    print(f"start url        : {target_url}")
    print(f"bucket           : {args.bucket} (allocation ${allocation})")
    print(f"item cap         : {args.max_items if args.max_items else 'none (charge cap only)'}")
    print(f"charge cap       : ${charge_cap}")
    print(f"run timeout      : {RUN_TIMEOUT_SEC}s, memory {RUN_MEMORY_MB}MB")
    print(f"price per item   : ${price.price_per_item_usd} ({price.primary_event})")
    print(f"start fee        : ${price.start_fee_usd}")
    if args.expect is not None:
        print(f"expected items   : {args.expect}")
    print(f"input            : {json.dumps(run_input, ensure_ascii=False)}")

    try:
        plan = ledger.check(
            actor=args.actor,
            bucket=args.bucket,
            price=price,
            max_items=args.max_items,
            max_total_charge_usd=charge_cap,
        )
    except BudgetRefused as exc:
        print()
        print(f"LEDGER REFUSED: {exc}")
        print(json.dumps(exc.details, indent=2))
        return 2

    print()
    print(f"worst case       : ${plan['worst_case_usd']}")
    print(f"spent so far     : ${plan['total_spent_usd']}")
    print(f"reserved so far  : ${plan['total_reserved_usd']}")
    print(f"effective cap    : ${plan['effective_cap_usd']}")
    print()

    if not args.confirm_spend:
        print("DRY RUN: nothing was called and nothing was spent.")
        print("Re-run with --confirm-spend to execute this plan.")
        return 0

    secret = token()
    run_key = f"{args.store}-{args.bucket}-{datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%S')}"
    entry = {
        "run_key": run_key,
        "source": "scripted",
        "label": args.label,
        "mode": args.mode,
        "actor": args.actor,
        "store": args.store,
        "target_url": target_url,
        "expected_items": args.expect,
        "bucket": args.bucket,
        "planned_at": datetime.now(timezone.utc).isoformat(),
        "input": run_input,
        "max_items": args.max_items,
        "max_total_charge_usd": str(charge_cap),
        "run_timeout_sec": RUN_TIMEOUT_SEC,
        "memory_mbytes": RUN_MEMORY_MB,
        "worst_case_usd": plan["worst_case_usd"],
        "actual_usd": None,
        "status": "planned",
    }
    # The reservation is written BEFORE the API call, so a crash mid-run still holds
    # the money against the cap instead of silently freeing it.
    ledger.add_plan(entry)
    ledger.save()

    print(f"starting run (run_key={run_key})")
    started_at = time.monotonic()
    run = start_run(
        args.actor, run_input, secret,
        max_items=args.max_items, max_total_charge_usd=charge_cap,
    )
    if not run:
        entry["status"] = "start-failed"
        ledger.save()
        print("the run could not be started; the ledger entry is closed as start-failed")
        return 1

    run_id = str(run.get("id") or "")
    dataset_id = str(run.get("defaultDatasetId") or "")
    entry["run_id"] = run_id
    entry["dataset_id"] = dataset_id
    entry["status"] = "running"
    ledger.save()
    print(f"  run id      : {run_id}")
    print(f"  dataset id  : {dataset_id}")

    detail, aborted = poll_run(run_id, secret, charge_cap)
    elapsed = round(time.monotonic() - started_at, 1)
    if detail is None:
        entry["status"] = "poll-failed"
        ledger.save()
        return 1

    cost, evidence = actual_cost(detail)
    items = fetch_dataset(dataset_id, secret) if dataset_id else []
    status = str(detail.get("status") or "").upper()
    print()
    print(f"  status      : {status}")
    print(f"  runtime     : {elapsed}s")
    print(f"  items       : {len(items)}")
    print(f"  actual cost : ${cost if cost is not None else 'not reported'}")

    # Mode-specific checks, computed on the rows actually returned.
    diagnostics = analyse_items(items, target_url, expect=args.expect)
    if diagnostics.get("off_domain_rows"):
        print(f"  OFF-DOMAIN  : {diagnostics['off_domain_rows']} row(s) outside "
              f"{diagnostics['target_host']} -- the crawl left the start domain")
    if diagnostics.get("variant_duplicate_rows"):
        print(f"  variant dupes: {diagnostics['variant_duplicate_rows']} ?variant= row(s) "
              f"({diagnostics['distinct_products']} distinct products)")
    if args.expect is not None:
        verdict = "MATCH" if len(items) == args.expect else "MISMATCH"
        print(f"  count check : got {len(items)}, expected {args.expect} -> {verdict}")
    print(f"  availability: {diagnostics['availability_filled']}/{len(items)} rows filled")
    print(f"  gtin        : {diagnostics['gtin_filled']}/{len(items)} rows filled")
    print(f"  sku         : {diagnostics['sku_filled']}/{len(items)} rows filled")

    raw_dir = RAW_ROOT / args.store.replace("https://", "").replace("/", "_") / args.actor.replace("/", "_")
    raw_dir.mkdir(parents=True, exist_ok=True)
    (raw_dir / f"{run_id}.json").write_text(
        json.dumps({
            "run_id": run_id,
            "dataset_id": dataset_id,
            "status": status,
            "elapsed_sec": elapsed,
            "mode": args.mode,
            "target_url": target_url,
            "input": run_input,
            "detail": detail,
            "cost_evidence": evidence,
            "diagnostics": diagnostics,
            "items": items,
        }, indent=2, ensure_ascii=False),
        encoding="utf-8",
    )
    print(f"  raw dataset : {raw_dir / f'{run_id}.json'} (outside git)")

    if args.sample_out:
        sample_path = Path(args.sample_out)
        sample_path.parent.mkdir(parents=True, exist_ok=True)
        sample_path.write_text(
            json.dumps({
                "actor": args.actor,
                "store": args.store,
                "mode": args.mode,
                "run_id": run_id,
                "status": status,
                "item_count": len(items),
                "actual_cost_usd": str(cost) if cost is not None else None,
                "diagnostics": diagnostics,
                "items": items[: args.sample_size],
            }, indent=2, ensure_ascii=False),
            encoding="utf-8",
        )
        print(f"  sample      : {sample_path} ({min(len(items), args.sample_size)} items)")

    # Reconcile: the REAL cost replaces the reservation.
    try:
        reconciled = ledger.reconcile(
            run_key,
            actual_usd=cost if cost is not None else "0",
            run_id=run_id,
            items=len(items),
            status="reconciled" if status == "SUCCEEDED" else f"reconciled-{status.lower()}",
        )
        if cost is None:
            reconciled["cost_not_reported"] = True
        reconciled["aborted_by_cap"] = aborted
        reconciled["cost_evidence"] = evidence
        reconciled["diagnostics"] = diagnostics
        reconciled["dataset_id"] = dataset_id
        ledger.save()
        print(f"  ledger      : reconciled, gap {reconciled['estimate_gap_usd']}")
        if reconciled["underestimated"]:
            print("  WARNING     : the run cost MORE than the worst case")
    except BudgetRefused as exc:
        print(f"  LEDGER ERROR: {exc}")

    return 0 if status == "SUCCEEDED" else 1


if __name__ == "__main__":
    sys.exit(main())
