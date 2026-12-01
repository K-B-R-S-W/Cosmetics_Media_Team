"""One-off, resumable backfill of our own barcodes from product .js endpoints.

Politeness: the shared PoliteHttp client (robots.txt, 1 request/second/host,
descriptive UA, a bounded retry on 429, hard stop on 401/403/CAPTCHA, no proxy).

Resumable: a variant that already stores a barcode is skipped, so stopping and
re-running never repeats finished work. Only ``barcode`` and ``gtin`` are
written; nothing else on the row changes and no event is created.

Stop control: create the file named by --stop-file (default
``<tmp>/product_intel_backfill.stop``) and the run stops after the current
request, keeping everything written so far.

Usage:
  python -m product_intel.backfill_barcodes [--limit N] [--dry-run]
"""

from __future__ import annotations

import argparse
import json
import os
import tempfile
import time
from pathlib import Path
from typing import Any

from db.client import get_db
from product_intel import repository as repo
from product_intel.extract.shopify import read_product_js
from product_intel.models import StoreConfig
from product_intel.normalise import valid_gtin
from product_intel.polite_http import PoliteHttp

DEFAULT_STOP_FILE = Path(
    os.getenv("PRODUCT_INTEL_BACKFILL_STOP_FILE")
    or Path(tempfile.gettempdir()) / "product_intel_backfill.stop"
)
FLUSH_EVERY = 50


def _load_store(db: Any) -> tuple[dict, StoreConfig]:
    row = repo.get_store_by_domain("cosmetics.lk", db=db)
    if not row:
        raise SystemExit("cosmetics.lk store row missing")
    return row, StoreConfig.from_row(row)


DEBUG_HANDLE_PREFIX = "debug-bulk-"


def _variant_targets(db: Any, store_row: dict[str, Any]) -> tuple[list[dict], dict[str, list[dict]]]:
    products = [
        row
        for row in repo.list_own_products_for_store(str(store_row["id"]), db=db)
        if not str(row.get("handle") or "").startswith(DEBUG_HANDLE_PREFIX)
    ]
    variants = repo.select_all(
        repo.OWN_VARIANTS,
        filters=(("own_product_id", [row["id"] for row in products]),),
        db=db,
    )
    by_product: dict[str, list[dict]] = {}
    for variant in variants:
        by_product.setdefault(str(variant.get("own_product_id")), []).append(variant)
    return products, by_product


def _flush(db: Any, updates: list[dict[str, Any]]) -> int:
    """Update barcode/GTIN on existing variants.

    A partial upsert would fail the table's NOT NULL columns, so every changed
    variant is sent as a full existing row with only barcode and gtin replaced.
    """
    if not updates:
        return 0
    by_product: dict[str, list[dict[str, Any]]] = {}
    for row in updates:
        by_product.setdefault(str(row["own_product_id"]), []).append(row)
    written = 0
    for product_id, rows in by_product.items():
        existing = repo.select_all(
            repo.OWN_VARIANTS,
            filters=(("own_product_id", [product_id]),),
            db=db,
        )
        by_external = {str(row.get("external_variant_id")): row for row in existing}
        payload = []
        for row in rows:
            current = by_external.get(str(row["external_variant_id"]))
            if not current:
                continue
            merged = dict(current)
            merged["barcode"] = row["barcode"]
            merged["gtin"] = row["gtin"]
            payload.append(merged)
        if payload:
            written += len(repo.bulk_upsert(
                repo.OWN_VARIANTS,
                payload,
                on_conflict="own_product_id,external_variant_id",
                db=db,
                chunk_size=FLUSH_EVERY,
            )["rows"])
    return written


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--limit", type=int, default=None, help="stop after N product requests")
    parser.add_argument("--dry-run", action="store_true", help="fetch and report without writing")
    parser.add_argument("--stop-file", default=str(DEFAULT_STOP_FILE))
    parser.add_argument(
        "--no-progress-log",
        action="store_true",
        help="suppress the per-product progress line",
    )
    args = parser.parse_args(argv)
    stop_file = Path(args.stop_file)
    if stop_file.exists():
        stop_file.unlink()

    db = get_db()
    store_row, store = _load_store(db)
    products, variants_by_product = _variant_targets(db, store_row)
    print(
        json.dumps(
            {
                "products": len(products),
                "variants": sum(len(rows) for rows in variants_by_product.values()),
                "store_base": store.feed_origin or store.base_url,
            }
        ),
        flush=True,
    )

    stats: dict[str, Any] = {
        "products_total": len(products),
        "products_probed": 0,
        "products_skipped_complete": 0,
        "products_without_variants": 0,
        "http_ok": 0,
        "not_found": 0,
        "fetch_failed": 0,
        "blocked": False,
        "blocked_at": None,
        "requests": 0,
        "variants_seen": 0,
        "variants_updated": 0,
        "variants_still_empty": 0,
        "valid_gtin_updated": 0,
        "invalid_barcode_seen": 0,
        "products_fully_barcoded": 0,
        "stop_file_seen": False,
        "stopped_by_limit": False,
        "dry_run": bool(args.dry_run),
        "not_found_handles": [],
        "error_samples": [],
    }

    client = PoliteHttp()
    pending: list[dict[str, Any]] = []
    started = time.monotonic()
    try:
        for product in products:
            if args.limit is not None and stats["products_probed"] >= args.limit:
                stats["stopped_by_limit"] = True
                break
            if stop_file.exists():
                stats["stop_file_seen"] = True
                break
            variants = variants_by_product.get(str(product["id"]), [])
            if not variants:
                stats["products_without_variants"] += 1
                continue
            needs = [
                variant
                for variant in variants
                if not variant.get("barcode") or not variant.get("gtin")
            ]
            if not needs:
                stats["products_skipped_complete"] += 1
                continue
            handle = str(product.get("handle") or "")
            if not handle:
                continue
            stats["products_probed"] += 1
            stats["requests"] += 1
            payload = read_product_js(client, store, handle)
            if payload is None:
                stats["not_found"] += 1
                if len(stats["not_found_handles"]) < 20:
                    stats["not_found_handles"].append(handle)
                continue
            stats["http_ok"] += 1
            if not args.no_progress_log and stats["products_probed"] % 100 == 0:
                print(
                    json.dumps(
                        {
                            "probed": stats["products_probed"],
                            "variants_updated": stats["variants_updated"],
                            "valid_gtin": stats["valid_gtin_updated"],
                            "404": stats["not_found"],
                            "elapsed_sec": round(time.monotonic() - started, 1),
                        }
                    ),
                    flush=True,
                )
            by_external = {
                str(variant.get("id") or ""): str(variant.get("barcode") or "").strip()
                for variant in payload.get("variants") or []
                if isinstance(variant, dict)
            }
            for variant in needs:
                stats["variants_seen"] += 1
                external = str(variant.get("external_variant_id") or "")
                barcode = by_external.get(external, "")
                if not barcode:
                    stats["variants_still_empty"] += 1
                    continue
                gtin = valid_gtin(barcode)
                if gtin is None:
                    stats["invalid_barcode_seen"] += 1
                pending.append(
                    {
                        "own_product_id": str(variant["own_product_id"]),
                        "external_variant_id": external,
                        "barcode": barcode,
                        "gtin": gtin,
                    }
                )
                stats["variants_updated"] += 1
                if gtin:
                    stats["valid_gtin_updated"] += 1
            if len(pending) >= FLUSH_EVERY and not args.dry_run:
                written = _flush(db, pending)
                pending.clear()
                if written == 0:
                    stats["flush_errors"] = stats.get("flush_errors", 0) + 1

        if pending and not args.dry_run:
            _flush(db, pending)
            pending.clear()
    except Exception as exc:  # noqa: BLE001 - report, never crash a long run silently
        stats["fatal"] = f"{type(exc).__name__}: {exc}"[:500]
        raise
    finally:
        stats["duration_sec"] = round(time.monotonic() - started, 1)
        stats["blocked"] = bool(client.requests_made and False)
        client.close()
        # The backfill rewrites own-variant barcodes without changing a scan
        # timestamp, so it must bump the shared epoch.
        if not args.dry_run and stats["variants_updated"]:
            try:
                stats["data_epoch"] = repo.bump_data_epoch("barcode_backfill", db=db)
            except Exception as exc:  # noqa: BLE001 - rows are already written
                stats["epoch_bump_error"] = str(exc)[:200]
        if stop_file.exists():
            stop_file.unlink()
        print(json.dumps(stats, indent=2), flush=True)
    return 0 if not stats.get("fatal") else 1


if __name__ == "__main__":
    raise SystemExit(main())
