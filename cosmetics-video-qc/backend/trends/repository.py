"""All database access for Trends, in one module.

Only the three ``trend_*`` tables are ever named here. Every write is an upsert or
an update keyed by id; no row is deleted (expiry removes an S3 object, never a row).

The repository takes a Supabase client so tests can pass a small fake; it never
opens a connection itself.
"""

from __future__ import annotations

import logging
from datetime import datetime, timedelta
from typing import Any

from trends.constants import SCAN_SCOPE_KEY

logger = logging.getLogger("trends.repository")

SEEDS_TABLE = "trend_seeds"
RUNS_TABLE = "trend_runs"
ITEMS_TABLE = "trend_items"


def _now_iso() -> str:
    from datetime import timezone

    return datetime.now(timezone.utc).isoformat()


# ------------------------------------------------------------------ seeds ---
def load_active_seeds(db: Any) -> list[dict]:
    rows = (
        db.table(SEEDS_TABLE)
        .select("id,term,kind,is_active")
        .eq("is_active", True)
        .order("id")
        .execute()
        .data
        or []
    )
    return [row for row in rows if str(row.get("kind") or "search") == "search"]


def load_all_seeds(db: Any) -> list[dict]:
    return (
        db.table(SEEDS_TABLE)
        .select("id,term,kind,is_active")
        .order("id")
        .execute()
        .data
        or []
    )


def set_seed_active(db: Any, seed_id: int, active: bool) -> dict | None:
    rows = (
        db.table(SEEDS_TABLE)
        .update({"is_active": bool(active), "updated_at": _now_iso()})
        .eq("id", int(seed_id))
        .execute()
        .data
        or []
    )
    return rows[0] if rows else None


# ------------------------------------------------------------------- runs ---
def active_scan_run(db: Any, *, exclude_id: str | None = None) -> dict | None:
    """The queued/running scan, if any. One fixed scope key backs this check.

    ``exclude_id`` lets the worker ignore the row it is adopting: that row is
    *supposed* to be queued/running, and counting it would make every adopted
    scan refuse itself. The filter is applied here rather than in SQL so the
    small fake databases the tests use need no new query shape.
    """
    rows = (
        db.table(RUNS_TABLE)
        .select("id,status,created_at")
        .in_("status", ["queued", "running"])
        .limit(10)
        .execute()
        .data
        or []
    )
    for row in rows:
        if exclude_id and str(row.get("id")) == str(exclude_id):
            continue
        return row
    return None


def claim_queued_run(db: Any, run_id: str, *, now: datetime | None = None) -> dict | None:
    """Compare-and-set one queued scan to running. None means it was not queued."""
    from datetime import timezone

    moment = (now or datetime.now(timezone.utc)).isoformat()
    rows = (
        db.table(RUNS_TABLE)
        .update({"status": "running", "started_at": moment, "error_msg": None})
        .eq("id", str(run_id))
        .eq("status", "queued")
        .execute()
        .data
        or []
    )
    return rows[0] if rows else None


def cancel_run(
    db: Any,
    run_id: str,
    message: str | None = None,
    *,
    now: datetime | None = None,
) -> bool:
    """Close one scan as cancelled. Used when a scan cannot run after all."""
    from datetime import timezone

    moment = (now or datetime.now(timezone.utc)).isoformat()
    rows = (
        db.table(RUNS_TABLE)
        .update({
            "status": "cancelled",
            "finished_at": moment,
            "error_msg": (str(message)[:1000] if message else None),
        })
        .eq("id", str(run_id))
        .execute()
        .data
        or []
    )
    return bool(rows)


# A queued row this old with no live queue row is a lost enqueue, not work.
STALE_QUEUED_SCAN_SEC = 15 * 60


def _parse_datetime(value: Any) -> datetime | None:
    if not value:
        return None
    try:
        parsed = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
    except ValueError:
        return None
    if parsed.tzinfo is None:
        from datetime import timezone

        parsed = parsed.replace(tzinfo=timezone.utc)
    return parsed


def live_scan_job_ids(db: Any) -> set[str]:
    """trend_run ids that still have a queued/running trends_scan queue row."""
    rows = (
        db.table("scraper_runs")
        .select("id,run_type,status,details")
        .in_("run_type", ["trends_scan"])
        .in_("status", ["queued", "running"])
        .limit(200)
        .execute()
        .data
        or []
    )
    ids: set[str] = set()
    for row in rows:
        details = row.get("details")
        trend_run_id = details.get("trend_run_id") if isinstance(details, dict) else None
        if trend_run_id:
            ids.add(str(trend_run_id))
    return ids


def reap_stale_queued_runs(
    db: Any,
    *,
    now: datetime | None = None,
    max_age_sec: int = STALE_QUEUED_SCAN_SEC,
) -> int:
    """Cancel queued scans that no worker can ever pick up.

    STEP 3: a ``trend_runs`` row stuck in ``queued`` for more than 15 minutes
    with no queued/running ``scraper_runs`` row pointing at it is a lost enqueue
    (the queue insert failed, a wake never happened and the row was cancelled
    elsewhere, or the row was removed). It must not block the next scan for ever.
    A row that still has a live queue row is left alone: a worker may yet claim
    it, and the operator can Cancel it explicitly.
    """
    from datetime import timezone

    moment = now or datetime.now(timezone.utc)
    cutoff = moment - timedelta(seconds=max_age_sec)
    queued = (
        db.table(RUNS_TABLE)
        .select("id,status,created_at")
        .eq("status", "queued")
        .limit(100)
        .execute()
        .data
        or []
    )
    stale = []
    for row in queued:
        created = _parse_datetime(row.get("created_at"))
        if created is None or created > cutoff:
            continue
        stale.append(row)
    if not stale:
        return 0

    live = live_scan_job_ids(db)
    closed = 0
    for row in stale:
        run_id = str(row.get("id"))
        if run_id in live:
            continue
        if cancel_run(
            db,
            run_id,
            "Queued for over 15 minutes with no worker picked it up.",
            now=moment,
        ):
            closed += 1
    return closed


def scan_scope_key() -> str:
    return SCAN_SCOPE_KEY


def create_run(db: Any, run: dict) -> dict:
    rows = db.table(RUNS_TABLE).insert(run).execute().data or []
    return rows[0] if rows else {}


def update_run(db: Any, run_id: str, patch: dict) -> None:
    db.table(RUNS_TABLE).update(patch).eq("id", run_id).execute()


def get_run(db: Any, run_id: str) -> dict | None:
    rows = (
        db.table(RUNS_TABLE).select("*").eq("id", run_id).limit(1).execute().data or []
    )
    return rows[0] if rows else None


def list_runs(db: Any, limit: int = 20) -> list[dict]:
    return (
        db.table(RUNS_TABLE)
        .select("id,created_at,status,seeds,cost_usd,items_found,items_kept")
        .order("created_at", desc=True)
        .limit(int(limit))
        .execute()
        .data
        or []
    )


# ------------------------------------------------------------------ items ---
def existing_items_by_video_id(db: Any, video_ids: list[str]) -> dict[str, dict]:
    if not video_ids:
        return {}
    rows = (
        db.table(ITEMS_TABLE)
        .select("*")
        .in_("video_id", list(video_ids))
        .execute()
        .data
        or []
    )
    return {str(row.get("video_id")): row for row in rows}


def insert_item(db: Any, row: dict) -> dict:
    rows = db.table(ITEMS_TABLE).insert(row).execute().data or []
    return rows[0] if rows else {}


def update_item(db: Any, video_id: str, patch: dict) -> dict | None:
    payload = {**patch, "updated_at": _now_iso()}
    rows = (
        db.table(ITEMS_TABLE)
        .update(payload)
        .eq("video_id", video_id)
        .execute()
        .data
        or []
    )
    return rows[0] if rows else None


def list_items(db: Any, *, status: str | None = None, limit: int = 200) -> list[dict]:
    query = db.table(ITEMS_TABLE).select("*")
    if status:
        query = query.eq("status", status)
    return (
        query.order("last_seen_at", desc=True).limit(int(limit)).execute().data or []
    )


def expired_videos(db: Any, *, now: datetime) -> list[dict]:
    """Saved videos whose expiry has passed. Rows are read, never deleted."""
    return (
        db.table(ITEMS_TABLE)
        .select("id,video_id,video_key,video_status,expires_at")
        .eq("video_status", "saved")
        .lt("expires_at", now.isoformat())
        .limit(500)
        .execute()
        .data
        or []
    )


def seed_counts(db: Any) -> dict[str, dict]:
    """found/hidden/shortlisted per seed term, computed in one items read."""
    rows = (
        db.table(ITEMS_TABLE)
        .select("found_by,status")
        .limit(5000)
        .execute()
        .data
        or []
    )
    counts: dict[str, dict] = {}
    for row in rows:
        status = str(row.get("status") or "new")
        for seed in row.get("found_by") or []:
            term = str(seed)
            bucket = counts.setdefault(term, {"found": 0, "hidden": 0, "shortlisted": 0})
            bucket["found"] += 1
            if status == "hidden":
                bucket["hidden"] += 1
            elif status == "shortlisted":
                bucket["shortlisted"] += 1
    return counts


__all__ = [
    "ITEMS_TABLE",
    "RUNS_TABLE",
    "SEEDS_TABLE",
    "STALE_QUEUED_SCAN_SEC",
    "active_scan_run",
    "cancel_run",
    "claim_queued_run",
    "create_run",
    "existing_items_by_video_id",
    "expired_videos",
    "get_run",
    "insert_item",
    "list_items",
    "list_runs",
    "live_scan_job_ids",
    "load_active_seeds",
    "load_all_seeds",
    "reap_stale_queued_runs",
    "scan_scope_key",
    "seed_counts",
    "set_seed_active",
    "update_item",
    "update_run",
]
