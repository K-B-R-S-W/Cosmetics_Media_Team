"""Product Intel scan creation, scope resolution and stop handling.

This module never touches public.scraper_runs and never imports worker.runner.
Product Intel work lives in product_intel_scan_jobs and is claimed only by the
separate Product Intel worker.
"""

from __future__ import annotations

import os
import uuid
from datetime import datetime, timezone
from typing import Any, Iterable

from product_intel import repository as repo
from product_intel.matching import accepts_match
from product_intel.scans import SCOPE_BRAND, SCOPE_FULL, SCOPE_TRACKED, normalise_scope

MODES = ("full_catalogue", "tracked")
DEFAULT_SOFT_DEADLINE = 3600
WATSANS_FULL_SOFT = 9000
WATSANS_BRAND_SOFT = 4200
HARD_MARGIN = 600
# A partial full scan is continued, not restarted, for this long. Past it the
# stored offers are too old to keep, so the next scan reads everything again.
RESUME_WINDOW_HOURS = 24
# After this many resumes in a row the store still is not complete (for example
# a few pages that never load), so the next scan starts fresh instead.
RESUME_MAX_IN_A_ROW = 3


def _env_int(name: str, default: int) -> int:
    value = os.getenv(name)
    if value is None or not str(value).strip():
        return default
    try:
        return int(float(value))
    except ValueError:
        return default


def store_deadlines(store: dict[str, Any], mode: str, scope: str) -> tuple[int, int]:
    base = _env_int("PRODUCT_INTEL_SCAN_SOFT_DEADLINE_SEC", DEFAULT_SOFT_DEADLINE)
    domain = str(store.get("domain") or "")
    if domain == "watsans.lk":
        if mode == "tracked":
            base = min(base, 3000)
        elif scope == SCOPE_BRAND:
            base = max(base, WATSANS_BRAND_SOFT)
        elif scope == SCOPE_FULL:
            base = max(base, WATSANS_FULL_SOFT)
    if mode == "tracked":
        base = min(base, _env_int("PRODUCT_INTEL_TRACKED_SOFT_DEADLINE_SEC", 2400))
    hard = base + _env_int("PRODUCT_INTEL_SCAN_HARD_MARGIN_SEC", HARD_MARGIN)
    return base, hard


def scope_for_store(store: dict[str, Any], requested_scope: str | None) -> str:
    scope = normalise_scope(requested_scope)
    if scope == SCOPE_TRACKED:
        return SCOPE_TRACKED
    if scope == SCOPE_BRAND and bool(store.get("brand_scope_available")):
        return SCOPE_BRAND
    return SCOPE_FULL


def _parse_time(value: Any) -> datetime | None:
    if not value:
        return None
    try:
        parsed = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
    except ValueError:
        return None
    return parsed if parsed.tzinfo else parsed.replace(tzinfo=timezone.utc)


def should_resume(store: dict[str, Any], *, db: Any = None, now: datetime | None = None) -> bool:
    """True when this store's last full scan stopped part-way and is still fresh.

    Only stores read page by page (custom routes) can continue where they
    stopped; the worker then reads just the pages that were never read and
    merges them with the offers already saved.
    """
    if not str(store.get("extraction_route") or "").startswith("custom"):
        return False
    now = now or datetime.now(timezone.utc)
    finished = [
        row
        for row in repo.list_store_scans_for_store(str(store["id"]), db=db)
        if row.get("finished_at")
        and str(row.get("scope") or "") == SCOPE_FULL
        and str(row.get("status") or "") in ("complete", "partial")
    ]
    finished.sort(key=lambda row: _parse_time(row.get("finished_at")) or now, reverse=True)
    if not finished or str(finished[0].get("status")) != "partial":
        return False
    last = _parse_time(finished[0].get("finished_at"))
    if last is None or (now - last).total_seconds() > RESUME_WINDOW_HOURS * 3600:
        return False
    in_a_row = 0
    for row in finished:
        if str(row.get("status")) != "partial":
            break
        in_a_row += 1
    return in_a_row <= RESUME_MAX_IN_A_ROW


def enqueue_scan(
    store_ids: Iterable[str],
    *,
    mode: str = "full_catalogue",
    scope: str = SCOPE_FULL,
    triggered_by: str | None = None,
    db: Any = None,
) -> dict[str, Any]:
    mode = str(mode or "full_catalogue").lower()
    if mode not in MODES:
        raise ValueError(f"unknown scan mode: {mode}")
    scope = normalise_scope(scope)
    wanted = {str(value) for value in store_ids if value}
    stores = [row for row in repo.list_stores(db=db) if str(row.get("id")) in wanted]
    if not stores:
        raise ValueError("no enabled stores selected")

    scan_id = str(uuid.uuid4())
    parent = {
        "id": scan_id,
        "mode": mode,
        "scope": scope,
        "status": "queued",
        "requested_store_ids": [str(row["id"]) for row in stores],
        "triggered_by": triggered_by,
        "apify_enabled": False,
        "apify_cap_usd": 0,
    }
    store_rows = []
    job_rows = []
    now = datetime.now(timezone.utc).isoformat()
    for store in stores:
        effective_scope = scope_for_store(store, scope)
        soft, hard = store_deadlines(store, mode, effective_scope)
        store_row = {
            "id": str(uuid.uuid4()),
            "scan_id": scan_id,
            "store_id": str(store["id"]),
            "status": "queued",
            "scope": effective_scope,
            "created_at": now,
        }
        job = {
            "id": str(uuid.uuid4()),
            "scan_id": scan_id,
            "store_id": str(store["id"]),
            "mode": mode,
            "scope": effective_scope,
            "status": "queued",
            "soft_deadline_sec": soft,
            "hard_deadline_sec": hard,
            "details": {
                "store_domain": store.get("domain"),
                "extraction_route": store.get("extraction_route"),
            },
        }
        if (
            mode == "full_catalogue"
            and effective_scope == SCOPE_FULL
            and should_resume(store, db=db)
        ):
            job["details"]["repair"] = True
        store_rows.append(store_row)
        job_rows.append((store_row, job))

    saved = repo.create_scan(parent, store_rows, db=db)
    inserted = 0
    for store_row, job in job_rows:
        created = repo.create_scan_job(job, db=db)
        if created is None:
            repo.update_store_scan(
                scan_id,
                store_row["store_id"],
                {
                    "status": "not_checked",
                    "note": "Scan already running for this store",
                    "finished_at": now,
                },
                db=db,
            )
        else:
            inserted += 1
    if inserted == 0:
        repo.finalize_scan(scan_id, db=db)
        # Every store was already scanning, so this enqueue marked them
        # not_checked and finalised the parent: a visible state change with no
        # worker involved, so the epoch must move.
        repo.bump_data_epoch(f"enqueue_blocked:{scan_id}", db=db)
    return {
        "scan": repo.get_scan(scan_id, db=db) or saved,
        "stores": repo.list_scan_store_rows(scan_id, db=db),
        "jobs_created": inserted,
    }


def enqueue_repair_scan(
    store_id: str,
    *,
    triggered_by: str | None = None,
    db: Any = None,
) -> dict[str, Any]:
    """Fetch-missing-pages job for one store whose latest scan is Partial.

    It is a normal full-catalogue scan identity (the mode CHECK constraint is
    untouched); ``details.repair`` tells the worker to read only the unread
    sitemap URLs and merge them with the stored offers.
    """
    result = enqueue_scan(
        [store_id],
        mode="full_catalogue",
        scope="full_catalogue",
        triggered_by=triggered_by,
        db=db,
    )
    scan_id = str(result["scan"]["id"])
    for job in repo.list_scan_jobs(scan_id, db=db):
        details = dict(job.get("details") or {})
        details["repair"] = True
        repo._data(  # noqa: SLF001 - one Product Intel queue row
            repo._client(db)
            .table(repo.JOBS)
            .update({"details": details})
            .eq("id", str(job["id"]))
            .execute()
        )
    return result


def stop_scan(scan_id: str, user_id: str | None, *, db: Any = None) -> dict[str, Any] | None:
    parent = repo.request_scan_stop(scan_id, user_id, db=db)
    if parent is None:
        return None
    now = datetime.now(timezone.utc).isoformat()
    for job in repo.list_scan_jobs(scan_id, db=db):
        if str(job.get("status") or "") != "queued":
            continue
        repo.close_scan_job(
            str(job.get("id")),
            "stopped",
            error_class="stopped",
            error_message="Stopped before the worker claimed this store",
            db=db,
        )
        repo.update_store_scan(
            scan_id,
            str(job.get("store_id")),
            {
                "status": "partial",
                "note": "Stopped before the worker claimed this store",
                "finished_at": now,
            },
            db=db,
        )
    final_scan = repo.finalize_scan(scan_id, db=db) or repo.get_scan(scan_id, db=db)
    # A stop rewrites store rows with no worker finishing the scan.
    repo.bump_data_epoch(f"stop:{scan_id}", db=db)
    return final_scan


def tracked_urls_for_store(store_id: str, *, db: Any = None) -> list[str]:
    """URLs for tracked mode: every own record with a verified match.

    Verified means barcode-verified or confirmed (by a rule or a person). A
    name-only pending row never adds a URL, so tracked mode follows exactly the
    data the rest of Product Intel shows.
    """
    offers = {
        str(row.get("id")): row for row in repo.list_offers_for_store(store_id, db=db)
    }
    urls = []
    for match in repo.list_matches_for_store(store_id, db=db):
        if not accepts_match(match):
            continue
        offer = offers.get(str(match.get("offer_id") or ""))
        if offer and offer.get("source_url"):
            urls.append(str(offer["source_url"]))
    return list(dict.fromkeys(urls))
