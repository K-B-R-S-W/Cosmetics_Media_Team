"""All database access for Trends, in one module.

Only the three ``trend_*`` tables are ever named here. Every write is an upsert or
an update keyed by id; no row is deleted (expiry removes an S3 object, never a row).

The repository takes a Supabase client so tests can pass a small fake; it never
opens a connection itself.
"""

from __future__ import annotations

import logging
from datetime import datetime, timedelta, timezone
from typing import Any

from trends.constants import (
    DEFAULT_PLATFORM,
    SEED_KINDS_BY_PLATFORM,
    SCAN_HARD_TIMEOUT_SEC,
    SCAN_SCOPE_KEY,
    STALE_RUNNING_SCAN_GRACE_SEC,
)

logger = logging.getLogger("trends.repository")

SEEDS_TABLE = "trend_seeds"
RUNS_TABLE = "trend_runs"
ITEMS_TABLE = "trend_items"
CATEGORIES_TABLE = "trend_categories"
SNAPSHOTS_TABLE = "trend_item_snapshots"
MUSIC_TABLE = "trend_music"
SOUND_MATCHES_TABLE = "trend_sound_matches"

SEED_COLUMNS = "id,term,kind,is_active,platform,category,region"


def _now_iso() -> str:
    from datetime import timezone

    return datetime.now(timezone.utc).isoformat()


# ------------------------------------------------------------------ seeds ---
def load_active_seeds(db: Any, platform: str = DEFAULT_PLATFORM) -> list[dict]:
    """Active seeds of one platform, in id order.

    A platform's seeds are told apart by ``kind`` (see SEED_KINDS_BY_PLATFORM), so
    the TikTok scan keeps reading exactly the 'search' kind it always read.
    """
    kinds = SEED_KINDS_BY_PLATFORM.get(platform, ())
    rows = (
        db.table(SEEDS_TABLE)
        .select(SEED_COLUMNS)
        .eq("is_active", True)
        .order("id")
        .execute()
        .data
        or []
    )
    return [row for row in rows if str(row.get("kind") or "search") in kinds]


def load_all_seeds(db: Any) -> list[dict]:
    return (
        db.table(SEEDS_TABLE)
        .select(SEED_COLUMNS)
        .order("id")
        .execute()
        .data
        or []
    )


def load_categories(db: Any, *, active_only: bool = True) -> list[dict]:
    """The editable relevance categories. Best effort: [] when the table is missing,
    so a scan still runs (unscored) before migration 068 is applied."""
    try:
        query = db.table(CATEGORIES_TABLE).select("*").order("sort_order")
        if active_only:
            query = query.eq("is_active", True)
        return query.execute().data or []
    except Exception as exc:  # noqa: BLE001 - relevance is optional, a scan is not
        logger.warning("Categories not loaded: %s", type(exc).__name__)
        return []


def insert_snapshots(db: Any, rows: list[dict]) -> None:
    """One view-count snapshot per saved item. Best effort and never raises: a
    missing table or a failed write must not fail the scan that observes it."""
    payload = [
        {"video_id": str(row["video_id"]), "views": int(row.get("views") or 0)}
        for row in rows
        if row.get("video_id")
    ]
    if not payload:
        return
    try:
        db.table(SNAPSHOTS_TABLE).insert(payload).execute()
    except Exception as exc:  # noqa: BLE001 - telemetry only
        logger.warning("Snapshots not written: %s", type(exc).__name__)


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

# A running scan that outlived the worker's own HardDeadline (240 s) by this much
# cannot still be executing, even if its queue row was never closed.
RUNNING_SCAN_DEAD_AFTER_SEC = SCAN_HARD_TIMEOUT_SEC + STALE_RUNNING_SCAN_GRACE_SEC

RUN_STOPPED_MESSAGE = "Worker stopped before the scan finished"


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


def linked_scan_jobs(db: Any, *, limit: int = 500) -> dict[str, list[dict]]:
    """Every ``trends_scan`` queue row, grouped by the trend run it points at.

    All statuses are read, not only the live ones: a link that is already
    ``error``/``cancelled`` is proof that its worker is gone, and that proof is
    what lets the reaper close the run at once instead of waiting for age.
    Rows are newest first, so the window only drops scans old enough for the age
    rule to close anyway.
    """
    rows = (
        db.table("scraper_runs")
        .select("id,run_type,status,started_at,details")
        .eq("run_type", "trends_scan")
        .order("started_at", desc=True)
        .limit(int(limit))
        .execute()
        .data
        or []
    )
    linked: dict[str, list[dict]] = {}
    for row in rows:
        details = row.get("details")
        trend_run_id = details.get("trend_run_id") if isinstance(details, dict) else None
        if trend_run_id:
            linked.setdefault(str(trend_run_id), []).append({
                "id": str(row.get("id")),
                "status": str(row.get("status") or ""),
            })
    return linked


def fail_running_run(
    db: Any,
    run_id: str,
    message: str | None = None,
    *,
    now: datetime | None = None,
) -> bool:
    """Compare-and-set ONE running scan to failed. False means it was not running.

    The CAS is the whole guard: a scan that finished or was cancelled first is
    never overwritten by a reaper that read the row a moment earlier.
    """
    from datetime import timezone

    moment = (now or datetime.now(timezone.utc)).isoformat()
    rows = (
        db.table(RUNS_TABLE)
        .update({
            "status": "failed",
            "finished_at": moment,
            "error_msg": str(message or RUN_STOPPED_MESSAGE)[:1000],
        })
        .eq("id", str(run_id))
        .eq("status", "running")
        .execute()
        .data
        or []
    )
    return bool(rows)


def close_running_scan_job(
    db: Any,
    job_id: str,
    *,
    now: datetime | None = None,
    message: str | None = None,
) -> bool:
    """Compare-and-set a still-running Trends queue row to error.

    Only ever called for a run already past its hard deadline, so the row is a
    leftover. A ``queued`` row is deliberately not touched: the 15-minute queued
    rule owns that one.

    ``message`` lets the hard-deadline cleanup say WHAT ran out (e.g. "Scan timed out
    while saving"); the default stays the standing stopped-worker sentence.
    """
    from datetime import timezone

    moment = (now or datetime.now(timezone.utc)).isoformat()
    rows = (
        db.table("scraper_runs")
        .update({
            "status": "error",
            "error_msg": str(message or RUN_STOPPED_MESSAGE)[:1000],
            "finished_at": moment,
        })
        .eq("id", str(job_id))
        .eq("run_type", "trends_scan")
        .eq("status", "running")
        .execute()
        .data
        or []
    )
    return bool(rows)


def close_run_and_job(
    db: Any,
    run_id: str,
    job_id: str | None,
    message: str | None = None,
    *,
    now: datetime | None = None,
) -> dict:
    """Close ONE running scan AND its queue row, both by compare-and-set.

    This is the hard-deadline cleanup: it runs in the ~3 s before the process is
    killed, so the page learns immediately instead of waiting for the age-based
    reaper (deadline + 300 s). Both writes are guarded on ``status = 'running'``, so a
    scan that finished at the same moment is never overwritten.

    Returns what actually changed, for the log line.
    """
    moment = now
    run_closed = fail_running_run(db, run_id, message, now=moment)
    job_closed = close_running_scan_job(db, job_id, now=moment, message=message) if job_id else False
    return {"run_closed": run_closed, "job_closed": job_closed}


def reap_stale_running_runs(
    db: Any,
    *,
    now: datetime | None = None,
    max_age_sec: int = RUNNING_SCAN_DEAD_AFTER_SEC,
) -> int:
    """Fail running scans whose worker stopped, and close their dead queue row.

    A Trends job is hard-killed at ``SCAN_HARD_TIMEOUT_SEC`` (240 s), so a run
    that still reads ``running`` long after that cannot be executing:

    * a linked queue row that is ``queued``: left alone - the 15-minute queued
      rule owns it;
    * every linked queue row is closed (error/cancelled/success): the worker is
      gone, so the run is failed at once, whatever its age;
    * a linked queue row is still ``running``: failed only once the run is older
      than the deadline plus margin, and that queue row is closed with it. If the
      Machine is stopped, Find New Reels is what wakes the worker, so a
      stale-but-"live" link must not keep it disabled;
    * no linked queue row at all (a CLI run): closed by age only. It is never
      closed merely for having no link, because a live CLI scan has none either.

    Every close is a compare-and-set on ``status="running"``, so a scan that
    finishes at the same moment is never overwritten.
    """
    from datetime import timezone

    moment = now or datetime.now(timezone.utc)
    cutoff = moment - timedelta(seconds=max_age_sec)
    running = (
        db.table(RUNS_TABLE)
        .select("id,status,created_at,started_at")
        .eq("status", "running")
        .limit(100)
        .execute()
        .data
        or []
    )
    if not running:
        return 0

    linked = linked_scan_jobs(db)
    closed = 0
    for row in running:
        run_id = str(row.get("id"))
        links = linked.get(run_id) or []
        statuses = {link["status"] for link in links}
        if "queued" in statuses:
            continue
        started = _parse_datetime(row.get("started_at")) or _parse_datetime(row.get("created_at"))
        too_old = started is not None and started <= cutoff

        if "running" in statuses:
            if not too_old or not fail_running_run(db, run_id, now=moment):
                continue
            for link in links:
                if link["status"] == "running":
                    close_running_scan_job(db, link["id"], now=moment)
            closed += 1
            continue

        if links:
            # Every link is closed, so no worker can ever finish this run.
            if fail_running_run(db, run_id, now=moment):
                closed += 1
            continue

        # No link at all: a CLI scan. Age is the only evidence available.
        if too_old and fail_running_run(db, run_id, now=moment):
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
    "RUNNING_SCAN_DEAD_AFTER_SEC",
    "RUN_STOPPED_MESSAGE",
    "SCAN_HARD_TIMEOUT_SEC",
    "SEEDS_TABLE",
    "CATEGORIES_TABLE",
    "SNAPSHOTS_TABLE",
    "insert_snapshots",
    "load_categories",
    "STALE_QUEUED_SCAN_SEC",
    "active_scan_run",
    "cancel_run",
    "claim_queued_run",
    "close_run_and_job",
    "close_running_scan_job",
    "create_run",
    "existing_items_by_video_id",
    "expired_videos",
    "fail_running_run",
    "get_run",
    "insert_item",
    "linked_scan_jobs",
    "list_items",
    "list_runs",
    "live_scan_job_ids",
    "load_active_seeds",
    "load_all_seeds",
    "reap_stale_queued_runs",
    "reap_stale_running_runs",
    "scan_scope_key",
    "seed_counts",
    "set_seed_active",
    "update_item",
    "update_run",
]


# ------------------------------------------------------------------ music ---
def existing_music_by_video_id(db: Any, video_ids: list[str]) -> dict[str, dict]:
    if not video_ids:
        return {}
    rows = (
        db.table(MUSIC_TABLE).select("*").in_("video_id", list(video_ids)).execute().data or []
    )
    return {str(row.get("video_id")): row for row in rows}


def upsert_music(db: Any, rows: list[dict]) -> None:
    """Insert new songs and update seen ones. Callers merge first, so a shortlist is kept."""
    if not rows:
        return
    # A bulk upsert sends the union of every row's keys and fills the gaps with NULL, so
    # a row without `updated_at` (a new sound) broke the NOT NULL column. Give every row
    # the same keys: no database `id`, a fresh `updated_at`, and None for the rest.
    stamp = datetime.now(timezone.utc).isoformat()
    cleaned = [{k: v for k, v in row.items() if k != "id"} for row in rows]
    keys = {key for row in cleaned for key in row}
    uniform = [{**{key: None for key in keys}, **row, "updated_at": stamp} for row in cleaned]
    db.table(MUSIC_TABLE).upsert(uniform, on_conflict="video_id").execute()


def list_music(db: Any, *, status: str | None = None, limit: int = 500) -> list[dict]:
    query = db.table(MUSIC_TABLE).select("*")
    if status:
        query = query.eq("status", status)
    return query.order("last_seen_at", desc=True).limit(int(limit)).execute().data or []


def get_sound_matches(db: Any, keys: list[str]) -> dict[str, str | None]:
    """sound_key -> video_id (None = searched, nothing found) for sounds already looked up."""
    if not keys:
        return {}
    rows = (
        db.table(SOUND_MATCHES_TABLE)
        .select("sound_key,video_id")
        .in_("sound_key", list(keys))
        .execute()
        .data
        or []
    )
    return {str(row.get("sound_key")): row.get("video_id") for row in rows}


def save_sound_match(db: Any, key: str, video_id: str | None) -> None:
    db.table(SOUND_MATCHES_TABLE).upsert(
        {"sound_key": key, "video_id": video_id, "searched_at": _now_iso()},
        on_conflict="sound_key",
    ).execute()
