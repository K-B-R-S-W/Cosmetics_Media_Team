"""Keep ``product_intel_stores`` in step with the competitors saved in Settings.

Every brand (own brands included) with a website domain gets one Product Intel store:

  * new domain  -> a store row, with the platform read by ``detect.detect_store``
                   (a site that cannot be read is added disabled, "Needs setup")
  * known domain -> only the switches follow Settings: ``is_enabled`` (brand active AND
                   its Product Intel switch on), ``counts_in_analysis`` (direct), ``is_own``

Never touched: a store's route, platform, brand/barcode/stock source, scope or notes
(they may have been tuned by hand), and stores with no matching competitor (the original
Cosmetics stores stay as they are). Nothing is ever deleted here; purging is the
competitor delete action.

Rows of one brand are combined most-restrictive-first, the same rule as
``competitors.scope``: one inactive row or one switched-off row disables the brand.
"""

from __future__ import annotations

import argparse
import logging
import re
from typing import Any, Callable

from competitors.domains import normalize_domain
from product_intel import repository as repo
from product_intel.detect import STATUS_OK, Detection, detect_store

logger = logging.getLogger(__name__)

PENDING_NOTE = "Pending: waiting for platform detection."
NEEDS_SETUP_PREFIX = "Needs setup"
GENERIC_ROUTE = "custom_generic"

Detector = Callable[[str], Detection]


def _flag(row: dict, key: str) -> bool:
    return row.get(key) is not False  # a missing/NULL value (pre-migration) means ON


def desired_brands(competitors: list[dict]) -> list[dict]:
    """One entry per brand that has a website: name, domain, own/enabled/direct."""
    brands: dict[str, dict] = {}
    for row in competitors or []:
        name = str(row.get("name") or "").strip()
        if not name:
            continue
        entry = brands.setdefault(
            name.lower(),
            {"name": name, "domain": None, "is_own": False, "active": False, "pi": True, "direct": True},
        )
        domain = normalize_domain(row.get("website_domain"))
        if domain and not entry["domain"]:
            entry["domain"] = domain
        entry["is_own"] = entry["is_own"] or row.get("is_own") is True
        entry["active"] = entry["active"] or _flag(row, "is_active")
        entry["pi"] = entry["pi"] and _flag(row, "show_product_intel")
        entry["direct"] = entry["direct"] and _flag(row, "is_direct")
    return [entry for entry in brands.values() if entry["domain"]]


def _needs_setup(store: dict) -> bool:
    """A generic custom store with no product prefix cannot be scanned yet."""
    from product_intel.extract.custom.registry import REGISTERED

    if str(store.get("domain") or "").lower() in REGISTERED:
        return False  # a shop with its own reader needs no URL prefix
    return str(store.get("extraction_route") or "") == GENERIC_ROUTE and not str(
        store.get("custom_product_prefix") or ""
    ).strip()


def plan(
    competitors: list[dict],
    stores: list[dict],
    detector: Detector | None,
    *,
    has_072: bool = True,
) -> dict[str, list[dict]]:
    """Pure planning step: {"insert": [...], "update": [(id, fields)...]} with no I/O."""
    by_domain = {str(row.get("domain") or "").lower(): row for row in stores}
    inserts: list[dict] = []
    updates: list[dict] = []
    for brand in desired_brands(competitors):
        domain = brand["domain"]
        wanted_enabled = bool(brand["active"] and brand["pi"])
        store = by_domain.get(domain)
        if store is None:
            detection = detector(domain) if detector else Detection(domain=domain, notes=PENDING_NOTE)
            fields = {
                "domain": domain,
                "display_name": brand["name"],
                "is_own": brand["is_own"],
                **detection.as_store_fields(),
                "notes": detection.notes,
                "is_enabled": wanted_enabled and detection.status == STATUS_OK,
            }
            if not fields.get("base_url"):
                fields["base_url"] = f"https://{domain}"
            if not has_072:
                fields.pop("custom_product_prefix", None)
            else:
                fields["counts_in_analysis"] = brand["direct"]
            inserts.append(fields)
            continue
        patch: dict[str, Any] = {}
        if detector and str(store.get("notes") or "") == PENDING_NOTE:
            # Added while no detection could run: read the site now.
            detection = detector(domain)
            patch.update(detection.as_store_fields())
            patch["notes"] = detection.notes
            if not has_072:
                patch.pop("custom_product_prefix", None)
            store = {**store, **patch}
        if brand["is_own"] and not store.get("is_own"):
            patch["is_own"] = True
        if has_072 and bool(store.get("counts_in_analysis") is not False) != brand["direct"]:
            patch["counts_in_analysis"] = brand["direct"]
        enabled = wanted_enabled and not _needs_setup(store) and not str(store.get("notes") or "") == PENDING_NOTE
        if bool(store.get("is_enabled")) != enabled:
            patch["is_enabled"] = enabled
        if patch:
            updates.append({"id": store["id"], "domain": domain, "fields": patch})
    return {"insert": inserts, "update": updates}


def _has_072(stores: list[dict]) -> bool:
    return not stores or "counts_in_analysis" in stores[0]


def sync(
    *,
    db: Any = None,
    detect: bool = True,
    detector: Detector | None = None,
    dry_run: bool = False,
    competitors: list[dict] | None = None,
) -> dict[str, Any]:
    """Apply ``plan`` to the database. Returns counts and the changed domains."""
    client = repo._client(db)  # noqa: SLF001 - same module family
    if competitors is None:
        competitors = repo._data(client.table("competitors").select("*").execute())  # noqa: SLF001
    stores = repo.list_stores(enabled_only=False, db=db)
    if detector is None and detect:
        from product_intel.polite_http import PoliteHttp

        http = PoliteHttp(min_interval_sec=1.0)
        detector = lambda domain: detect_store(http, domain)  # noqa: E731
    result = plan(competitors, stores, detector, has_072=_has_072(stores))
    if not dry_run:
        for fields in result["insert"]:
            repo._data(client.table(repo.STORES).insert(fields).execute())  # noqa: SLF001
        for item in result["update"]:
            repo._data(  # noqa: SLF001
                client.table(repo.STORES).update(item["fields"]).eq("id", item["id"]).execute()
            )
        if result["insert"] or result["update"]:
            # Switches and new stores change what every cached snapshot should show.
            try:
                repo.bump_data_epoch("store_sync", db=db)
            except Exception:  # noqa: BLE001 - best effort; the sync itself succeeded
                logger.warning("could not bump the Product Intel data epoch", exc_info=True)
    return {
        "inserted": [row["domain"] for row in result["insert"]],
        "updated": [item["domain"] for item in result["update"]],
        "dry_run": dry_run,
    }


def sync_quietly(*, db: Any = None, detect: bool = True) -> dict[str, Any] | None:
    """Best-effort wrapper for the worker: never raises into the job loop."""
    try:
        outcome = sync(db=db, detect=detect)
        if outcome["inserted"] or outcome["updated"]:
            logger.info("store sync: %s", outcome)
        return outcome
    except Exception:  # noqa: BLE001
        logger.warning("store sync failed", exc_info=True)
        return None


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Sync Product Intel stores from Settings competitors")
    parser.add_argument("--dry-run", action="store_true", help="show what would change, write nothing")
    parser.add_argument("--no-detect", action="store_true", help="add new stores as pending, no site probing")
    args = parser.parse_args(argv)
    logging.basicConfig(level=logging.INFO)
    outcome = sync(dry_run=args.dry_run, detect=not args.no_detect)
    print(re.sub(r"\s+", " ", str(outcome)))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
