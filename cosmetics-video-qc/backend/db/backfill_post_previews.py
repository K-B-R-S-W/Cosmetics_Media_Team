"""Re-cache post thumbnails from their stored live URLs (P-IMG, no Apify).

The old whole-bucket lifecycle rule deleted every ``competitor-posts/previews`` object
after 14 days while the row kept its ``preview_cache_key``. This command finds rows that
still have an http(s) ``thumbnail_url``, checks whether the cached object exists, and
re-downloads only the missing ones. Ids, captions and counters are never changed; the
only columns written are the three cache columns.

It never calls Apify and never runs a scan. ``--apply`` does spend CDN/bucket traffic but
no paid credit. A row whose live URL has also expired is reported as skipped and needs a
real re-scan (``backfill_post_media --apply``).

Usage:
  python -m db.backfill_post_previews                    # dry run, 200 newest rows
  python -m db.backfill_post_previews --limit 500
  python -m db.backfill_post_previews --apply --limit 500
  python -m db.backfill_post_previews --apply --platform tiktok
"""

from __future__ import annotations

import argparse
import logging
from concurrent.futures import ThreadPoolExecutor

from competitors.preview_cache import (
    cache_post_thumbnail,
    cached_object_exists,
    is_http,
    is_video_url,
)

logger = logging.getLogger("db.backfill_post_previews")

DEFAULT_LIMIT = 200
SELECT_COLUMNS = (
    "id,platform,competitor_name,post_url,thumbnail_url,preview_cache_key,"
    "preview_cache_url,thumbnail_cache_status,posted_at,post_date"
)


def _query(db, limit: int, platform: str | None):
    """Page through PostgREST's 1000-row response cap up to ``limit`` rows."""
    rows: list[dict] = []
    start = 0
    while len(rows) < limit:
        take = min(1000, limit - len(rows))
        builder = (
            db.table("competitor_posts")
            .select(SELECT_COLUMNS)
            .order("posted_at", desc=True, nullsfirst=False)
            .range(start, start + take - 1)
        )
        if platform and platform != "all":
            builder = builder.eq("platform", platform)
        page = builder.execute().data or []
        rows.extend(page)
        if len(page) < take:
            break
        start += take
    return rows


def candidates(rows: list[dict]) -> list[dict]:
    """Rows with a live (http, non-video) thumbnail URL worth re-caching."""
    out = []
    for row in rows:
        url = row.get("thumbnail_url")
        if not is_http(url) or is_video_url(url):
            continue
        out.append(row)
    return out


def backfill(
    db,
    *,
    limit: int = DEFAULT_LIMIT,
    platform: str | None = None,
    apply: bool = False,
    cache=cache_post_thumbnail,
    object_exists=cached_object_exists,
) -> dict:
    rows = _query(db, limit, platform)
    todo = candidates(rows)
    with_key = sum(1 for row in todo if row.get("preview_cache_key"))
    print("P-IMG post-preview re-cache (no Apify)")
    print(
        f"  scanned {len(rows)} row(s); {len(todo)} have a live thumbnail URL "
        f"({with_key} with a cache key, {len(todo) - with_key} without)"
    )

    keyed = [(row, row["preview_cache_key"]) for row in todo if row.get("preview_cache_key")]
    states: dict[str, bool | None] = {}
    if keyed:
        # Keep the pool under urllib3's default 10 connections to avoid noisy warnings.
        with ThreadPoolExecutor(max_workers=min(8, len(keyed))) as pool:
            for (row, _key), exists in zip(
                keyed, pool.map(lambda pair: object_exists(pair[1]), keyed)
            ):
                states[row["id"]] = exists

    cached = 0
    skipped = 0
    failed = 0
    for row in todo:
        key = row.get("preview_cache_key")
        if key and states.get(row["id"]) is True:
            skipped += 1
            continue
        label = f"{row.get('competitor_name')} / {row.get('platform')} / {row.get('id')}"
        if not apply:
            print(f"would re-cache {label}")
            continue
        additions = cache(row)
        if not additions.get("preview_cache_key"):
            failed += 1
            if additions.get("thumbnail_cache_status") == "failed":
                retry_patch = {"thumbnail_cache_status": "failed"}
                if additions.get("thumbnail_retry_at"):
                    retry_patch["thumbnail_retry_at"] = additions["thumbnail_retry_at"]
                db.table("competitor_posts").update(retry_patch).eq("id", row["id"]).execute()
            print(f"skipped {label} (live URL expired or storage unavailable)")
            continue
        patch = {
            "preview_cache_key": additions["preview_cache_key"],
            "preview_cache_url": additions.get("preview_cache_url"),
            "thumbnail_cache_status": additions.get("thumbnail_cache_status") or "cached",
        }
        if additions.get("thumbnail_retry_at"):
            patch["thumbnail_retry_at"] = additions["thumbnail_retry_at"]
        db.table("competitor_posts").update(patch).eq("id", row["id"]).execute()
        cached += 1
        print(f"cached {label}")

    result = {
        "scanned": len(rows),
        "live_rows": len(todo),
        "candidates": len(todo) - skipped,
        "cached": cached,
        "skipped": skipped,
        "failed": failed,
        "applied": apply,
    }
    print(
        f"scanned {result['scanned']} row(s): {result['live_rows']} with a live URL, "
        f"{result['candidates']} need work, {result['cached']} cached, "
        f"{result['skipped']} already present, {result['failed']} failed "
        f"({'applied' if apply else 'dry run'})"
    )
    return result


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="python -m db.backfill_post_previews")
    parser.add_argument("--limit", type=int, default=DEFAULT_LIMIT, help="how many recent post rows to scan")
    parser.add_argument(
        "--platform",
        default="all",
        choices=["all", "instagram", "tiktok", "facebook", "youtube"],
        help="only this platform",
    )
    parser.add_argument("--apply", action="store_true", help="download and store the missing previews")
    args = parser.parse_args(argv)

    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(name)s: %(message)s")
    # httpx INFO logs the full signed CDN URL; keep tokens out of the terminal/log.
    logging.getLogger("httpx").setLevel(logging.WARNING)
    logging.getLogger("httpcore").setLevel(logging.WARNING)
    from db.client import get_db

    result = backfill(get_db(), limit=args.limit, platform=args.platform, apply=args.apply)
    return 0 if result else 1


if __name__ == "__main__":
    raise SystemExit(main())
