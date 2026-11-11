"""Post metric history: one snapshot per post per capture.

`_merge_existing_post` fills only EMPTY columns, so a post's counters were frozen at its
first capture (a post that went from 100 to 1,000,000 likes still showed 100). This module
records what each run ACTUALLY reported, so growth can be shown later:

    * every run writes one `post_metric_snapshots` row per post, holding exactly that run's
      numbers and NULL for anything the platform omitted (never 0);
    * `competitor_posts` keeps the NEWEST reported value for the feed, but a positive
      stored count is never replaced by a missing or zero value.

Pure database work, no scraping and no scheduler: it runs inside the ingest path and
inside the manual refresh.
"""

from __future__ import annotations

import logging
import uuid
from datetime import datetime, timezone
from typing import Iterable

logger = logging.getLogger(__name__)

COUNTER_FIELDS = ("views", "likes", "comments", "shares", "saves")
SNAPSHOT_TABLE = "post_metric_snapshots"


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def clean_count(value) -> int | None:
    """A public count, or None. Negative and non-numeric values are unknown, not 0."""
    if value is None or isinstance(value, bool):
        return None
    try:
        number = int(value)
    except (TypeError, ValueError):
        return None
    return number if number >= 0 else None


def reported_counts(post: dict) -> dict:
    """Exactly what THIS run reported: a missing key stays None."""
    return {field: clean_count(post.get(field)) for field in COUNTER_FIELDS}


def counter_patch(existing: dict | None, post: dict) -> dict:
    """The live counter columns for a post, following the "never go backwards" rule.

    * a new post takes every reported value;
    * an existing post takes the newest value when the platform reported one, EXCEPT that
      a positive stored count is never replaced by a zero or a missing value (platforms
      hide or reset counts; that is not growth going backwards);
    * a stored 0/NULL is filled by any reported value, including 0.
    """
    reported = reported_counts(post)
    if not existing:
        return {field: value for field, value in reported.items() if value is not None}
    patch: dict = {}
    for field, value in reported.items():
        if value is None:
            continue
        stored = clean_count(existing.get(field))
        if stored is not None and stored > 0 and value == 0:
            continue
        if stored != value:
            patch[field] = value
    return patch


def _uuid_or_none(value) -> str | None:
    """P26: scraper_run_id is a UUID column; a worker id is not a run id."""
    if not value:
        return None
    try:
        from uuid import UUID
        return str(UUID(str(value)))
    except (TypeError, ValueError):
        return None


def snapshot_row(
    post: dict,
    *,
    post_id: str,
    source: str,
    run_id: str | None = None,
    followers: int | None = None,
    captured_at: str | None = None,
) -> dict:
    """One snapshot row for a post, from this run's payload."""
    counts = reported_counts(post)
    return {
        "post_id": str(post_id),
        "platform": post.get("platform"),
        "competitor_name": post.get("competitor_name"),
        "captured_at": captured_at or _now(),
        "source": source,
        **counts,
        "followers_at_capture": clean_count(followers),
        "scraper_run_id": _uuid_or_none(run_id),
    }


def append_post_snapshots(
    db,
    posts: Iterable[dict],
    *,
    ids_by_url: dict[str, str],
    source: str = "scan",
    run_id: str | None = None,
    followers_by_name: dict[str, int] | None = None,
    source_actor: str | None = None,
    precision: dict[str, dict] | None = None,
    raw: dict[str, dict] | None = None,
    followers: dict[str, int | None] | None = None,
) -> int:
    """Write one snapshot per post. Never raises: history must not break a capture.

    ``ids_by_url`` maps a post URL to its stored `competitor_posts.id`, so the caller can
    pass the same payload it just upserted. A post without an id is skipped and counted
    in the log, not silently linked to the wrong row.
    """
    rows = []
    skipped = 0
    followers = followers_by_name or {}
    for post in posts:
        url = str(post.get("post_url") or "").strip()
        post_id = ids_by_url.get(url) or post.get("id")
        if not post_id:
            skipped += 1
            continue
        row = snapshot_row(
            post,
            post_id=str(post_id),
            source=source,
            run_id=run_id,
            followers=(followers or {}).get(url) if followers is not None else followers_by_name.get(str(post.get("competitor_name") or "")),
        )
        # P15: which actor produced it, how exact each number is, and a small extra dict.
        if source_actor:
            row["source_actor"] = source_actor
        if precision and precision.get(url):
            row["precision"] = precision[url]
        if raw and raw.get(url):
            row["raw"] = raw[url]
        rows.append(row)
    if rows:
        # P18: the unique index is PARTIAL (WHERE scraper_run_id IS NOT NULL), so an
        # upsert with on_conflict always fails with 42P10 before the fallback. Plain
        # insert is the only portable write; a duplicate is expected and skipped, and a
        # row-by-row retry keeps one duplicate from dropping the whole batch.
        try:
            db.table(SNAPSHOT_TABLE).insert(rows).execute()
            return len(rows)
        except Exception as exc:
            if not _is_unique_violation(exc):
                logger.exception("Post metric snapshot write failed", extra={"rows": len(rows)})
                return 0
        written = 0
        for row in rows:
            try:
                db.table(SNAPSHOT_TABLE).insert(row).execute()
                written += 1
            except Exception as row_exc:
                if _is_unique_violation(row_exc):
                    continue
                logger.exception("Post metric snapshot row write failed", extra={"post_id": row.get("post_id")})
        if skipped:
            logger.warning("Post metric snapshots skipped rows without a post id", extra={"skipped": skipped})
        return written
    if skipped:
        logger.warning("Post metric snapshots skipped rows without a post id", extra={"skipped": skipped})
    return len(rows)


def _is_unique_violation(exc: Exception) -> bool:
    """Postgres 23505 (duplicate key) means this run's snapshot already exists."""
    code = getattr(exc, "code", None) or getattr(exc, "pgcode", None)
    if str(code) == "23505":
        return True
    text = str(exc).lower()
    return "23505" in text or "duplicate key" in text or "already exists" in text


def write_baseline(db, *, captured_at: str | None = None) -> dict:
    """One 'baseline' snapshot per existing post, from its CURRENT stored counts.

    Manual only (`python -m db.backfill_post_metric_baseline`). It is labelled clearly and
    skips posts that already have a baseline, so re-running it is safe.
    """
    rows: list[dict] = []
    start = 0
    page = 1000
    while True:
        batch = (
            db.table("competitor_posts")
            .select("id,platform,competitor_name,views,likes,comments,shares,saves")
            .order("id")
            .range(start, start + page - 1)
            .execute()
            .data
            or []
        )
        rows.extend(batch)
        if len(batch) < page:
            break
        start += page

    existing: set[str] = set()
    start = 0
    while True:
        batch = (
            db.table(SNAPSHOT_TABLE)
            .select("post_id")
            .eq("source", "baseline")
            .order("post_id")
            .range(start, start + page - 1)
            .execute()
            .data
            or []
        )
        existing.update(str(row["post_id"]) for row in batch if row.get("post_id"))
        if len(batch) < page:
            break
        start += page

    stamp = captured_at or _now()
    written = 0
    for row in rows:
        if str(row["id"]) in existing:
            continue
        payload = {field: row.get(field) for field in COUNTER_FIELDS}
        payload.update({
            "id": row["id"],
            "platform": row.get("platform"),
            "competitor_name": row.get("competitor_name"),
            "post_url": row["id"],
        })
        snapshot = snapshot_row(payload, post_id=str(row["id"]), source="baseline", captured_at=stamp)
        # P15: the old Facebook scraper only returned ROUNDED plays ("9.3K"), so a baseline
        # Facebook view count is compact_rounded and growth must not start from it silently.
        if str(row.get("platform") or "").lower() == "facebook":
            snapshot["precision"] = {"views": "compact_rounded"}
        db.table(SNAPSHOT_TABLE).insert(snapshot).execute()
        written += 1
    return {"posts": len(rows), "written": written, "already": len(existing), "captured_at": stamp}


def new_run_id() -> str:
    return str(uuid.uuid4())
