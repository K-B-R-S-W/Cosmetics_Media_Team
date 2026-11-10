"""P13 — re-fetch ONLY the watchlist and record fresh metric snapshots.

The organic feed keeps a post's counters frozen, so growth needs a second reading. This
module re-reads the posts that matter (the latest few per competitor per platform plus the
pinned ones), writes a ``manual_refresh`` snapshot for each and updates the live counters.

It follows the Check progress pattern so the page can poll it the same way: the frontend
queues a row in ``competitor_check_runs`` with ``kind='post_refresh'``, launches
``python -m competitors.refresh_posts --run-id <uuid>``, and the runner claims the row.

Nothing runs on a timer, and nothing here is called by the scheduler. On Vercel the route
returns the existing "needs the backend" message because there is no worker to launch.

Caps, all read from env on every run:
    POST_REFRESH_MAX_ITEMS   posts re-read at most (default 30)
    POST_REFRESH_MAX_USD     hard spend cap in USD (default 0.25)
    POST_REFRESH_TIMEOUT_SEC Apify actor timeout in seconds (default 120)
"""

from __future__ import annotations

import argparse
import json
import logging
import os
import uuid
from datetime import datetime, timezone

logger = logging.getLogger(__name__)

RUN_TABLE = "competitor_check_runs"
KIND = "post_refresh"
DEFAULT_MAX_ITEMS = 30
DEFAULT_MAX_USD = 0.25
DEFAULT_TIMEOUT_SEC = 120
LATEST_PER_PLATFORM = 3
# Conservative per-item price used for the cap (Apify post actors are well under this).
USD_PER_POST = 0.005


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def _env_int(name: str, default: int) -> int:
    try:
        value = int(str(os.getenv(name, "")).strip())
    except (TypeError, ValueError):
        return default
    return value if value > 0 else default


def _env_float(name: str, default: float) -> float:
    try:
        value = float(str(os.getenv(name, "")).strip())
    except (TypeError, ValueError):
        return default
    return value if value > 0 else default


def refresh_caps() -> dict:
    """The limits for this run, read fresh from env so a change needs no redeploy."""
    return {
        "max_items": _env_int("POST_REFRESH_MAX_ITEMS", DEFAULT_MAX_ITEMS),
        "max_usd": _env_float("POST_REFRESH_MAX_USD", DEFAULT_MAX_USD),
        "timeout_sec": _env_int("POST_REFRESH_TIMEOUT_SEC", DEFAULT_TIMEOUT_SEC),
    }


def start_refresh_run(db, *, requested_by: str | None = None) -> dict:
    """Queue one post-refresh row in the SAME run table the check uses."""
    run_id = str(uuid.uuid4())
    db.table(RUN_TABLE).insert({
        "id": run_id,
        "status": "queued",
        "kind": KIND,
        "requested_by": requested_by or "unknown",
        "competitor_ids": [],
        "per_competitor_results": [],
    }).execute()
    return {"run_id": run_id, "status": "queued", "kind": KIND}


def claim_run(db, run_id: str) -> bool:
    """queued -> running, guarded so only one worker does the work."""
    db.table(RUN_TABLE).update({
        "status": "running",
        "started_at": _now(),
    }).eq("id", run_id).eq("status", "queued").execute()
    rows = db.table(RUN_TABLE).select("status,kind").eq("id", run_id).limit(1).execute().data or []
    return bool(rows) and rows[0].get("status") == "running" and rows[0].get("kind") == KIND


def _watchlist_targets(db, *, max_items: int) -> list[dict]:
    """Watchlist rows joined to their post, newest first, pinned first, capped.

    Without a watchlist the target is the latest ``LATEST_PER_PLATFORM`` posts per
    (competitor, platform), which is the default the spec asks for.
    """
    pinned = (
        db.table("post_watchlist")
        .select("post_id,added_at,preferred")
        .order("added_at", ascending=False)
        .limit(max_items)
        .execute()
        .data
        or []
    )
    posts = db.table("competitor_posts").select(
        "id,platform,competitor_name,post_url,post_date,posted_at,likes,comments,shares,views,saves"
    ).order("posted_at", ascending=False).limit(max_items * 20).execute().data or []

    by_id = {str(post["id"]): post for post in posts}
    targets: list[dict] = []
    seen: set[str] = set()
    for row in sorted(pinned, key=lambda item: not item.get("preferred")):
        post = by_id.get(str(row["post_id"]))
        if post and str(post["id"]) not in seen:
            targets.append(post)
            seen.add(str(post["id"]))

    per_group: dict[tuple[str, str], int] = {}
    for post in posts:
        if len(targets) >= max_items:
            break
        key = (str(post.get("competitor_name") or ""), str(post.get("platform") or ""))
        used = per_group.get(key, 0)
        if used >= LATEST_PER_PLATFORM:
            continue
        if str(post["id"]) in seen:
            continue
        per_group[key] = used + 1
        targets.append(post)
        seen.add(str(post["id"]))
    return targets[:max_items]


def estimate_cost(targets: list[dict], max_usd: float) -> dict:
    """Enough for the cap: how many posts fit under the USD budget."""
    per_post = USD_PER_POST
    affordable = int(max_usd / per_post) if per_post > 0 else len(targets)
    return {
        "targets": len(targets),
        "usd_per_post": per_post,
        "max_usd": max_usd,
        "affordable": affordable,
        "planned": min(len(targets), affordable),
        "estimated_usd": round(min(len(targets), affordable) * per_post, 4),
    }


def _refetch(posts: list[dict], *, timeout_sec: int) -> dict[str, dict]:
    """Re-read the posts through the existing per-account fetch, never more than the cap.

    One fetch per (competitor, platform) asks for the newest N posts of that account; only
    rows matching a target URL are kept, so the numbers written are the platform's own.
    """
    from competitors.apify_client import fetch_competitor_posts

    groups: dict[tuple[str, str], list[dict]] = {}
    for post in posts:
        groups.setdefault((str(post.get("competitor_name") or ""), str(post.get("platform") or "")), []).append(post)

    fresh: dict[str, dict] = {}
    for (competitor_name, platform), targets in groups.items():
        wanted = {str(post.get("post_url")) for post in targets}
        account = ""
        for post in targets:
            url = str(post.get("post_url") or "")
            if url:
                account = url
                break
        try:
            fetched = fetch_competitor_posts(
                platform,
                account,
                LATEST_PER_PLATFORM * 2,
                competitor_name=competitor_name,
                timeout_sec=timeout_sec,
            )
        except Exception as exc:  # noqa: BLE001 - one account must not stop the rest
            logger.warning("Post refresh fetch failed for %s: %s", competitor_name, type(exc).__name__)
            continue
        for row in fetched or []:
            if str(row.get("post_url")) in wanted:
                fresh[str(row["post_url"])] = row
    return fresh


def run_refresh(db, run_id: str, *, refetch=None) -> dict:
    """Claim the run, re-read the watchlist, snapshot + update counters, finish the row."""
    if not claim_run(db, run_id):
        return {"claimed": False, "run_id": run_id}
    caps = refresh_caps()
    try:
        targets = _watchlist_targets(db, max_items=caps["max_items"])
        plan = estimate_cost(targets, caps["max_usd"])
        targets = targets[: plan["planned"]]
        fetch = refetch or _refetch
        fresh = fetch(targets, timeout_sec=caps["timeout_sec"]) if targets else {}

        from competitors.post_metrics import append_post_snapshots, counter_patch

        refreshed = []
        spent_posts = 0
        for post in targets:
            row = fresh.get(str(post.get("post_url")))
            if not row:
                continue
            spent_posts += 1
            patch = counter_patch(post, row)
            if patch:
                db.table("competitor_posts").update(patch).eq("id", str(post["id"])).execute()
            refreshed.append({**row, "post_url": str(post.get("post_url"))})

        written = append_post_snapshots(
            db,
            refreshed,
            ids_by_url={str(post.get("post_url")): str(post["id"]) for post in targets},
            source="manual_refresh",
            run_id=run_id,
        )
        result = {
            "claimed": True,
            "run_id": run_id,
            "targets": len(targets),
            "refreshed": len(refreshed),
            "snapshots": written,
            "estimated_usd": round(spent_posts * USD_PER_POST, 4),
            "caps": caps,
        }
        db.table(RUN_TABLE).update({
            "status": "completed",
            "finished_at": _now(),
            "cost_usd": result["estimated_usd"],
            "per_competitor_results": [result],
        }).eq("id", run_id).execute()
        return result
    except Exception as exc:  # noqa: BLE001 - always leave a readable status
        try:
            db.table(RUN_TABLE).update({
                "status": "failed",
                "finished_at": _now(),
                "error_message": f"{type(exc).__name__}: {exc}",
            }).eq("id", run_id).execute()
        except Exception:
            logger.exception("Failed to record the refresh failure", extra={"run_id": run_id})
        raise


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Re-fetch the post watchlist and record metric snapshots.")
    parser.add_argument("--run-id", default="", help="claim and run one queued post_refresh row")
    parser.add_argument("--plan", action="store_true", help="print the caps and targets; call nothing")
    args = parser.parse_args(argv)

    from db.client import get_db

    db = get_db()
    if args.plan:
        caps = refresh_caps()
        targets = _watchlist_targets(db, max_items=caps["max_items"])
        print(json.dumps({"caps": caps, **estimate_cost(targets, caps["max_usd"])}, indent=2))
        return 0
    if not args.run_id:
        queued = start_refresh_run(db, requested_by="cli")
        print(json.dumps(queued))
        return 0
    print(json.dumps(run_refresh(db, args.run_id), default=str))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
