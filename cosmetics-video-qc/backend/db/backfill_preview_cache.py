"""Backfill the cached poster image of already-captured ads (P4.2 STEP 2c).

Meta CDN links expire, so previews captured before the cache existed will break. This
command walks the most recently seen ads that still have a live poster URL and no
``metrics.preview_cache_key``, downloads the poster once (image only, <= 400 KB) and
stores it in the existing bucket, writing ``metrics.preview_cache_key`` /
``metrics.preview_cache_url``.

* ids never change: the row is updated by its primary key and nothing else is touched;
* idempotent: a second run finds nothing to do;
* ``--dry-run`` (default) only prints what would be cached.

Usage:
  python -m db.backfill_preview_cache                 # dry run, 50 rows
  python -m db.backfill_preview_cache --apply
  python -m db.backfill_preview_cache --apply --limit 200
"""

from __future__ import annotations

import argparse
import logging

from competitors.preview_cache import cache_preview_image, preview_image_url
from db.client import get_db

logger = logging.getLogger("db.backfill_preview_cache")

SELECT_COLUMNS = "id,competitor_name,platform,ad_archive_id,metrics,raw_json,last_seen_at"


def candidates(rows: list[dict]) -> list[dict]:
    """Rows that have a live poster URL and no cached copy yet."""
    out = []
    for row in rows:
        metrics = row.get("metrics") if isinstance(row.get("metrics"), dict) else {}
        if metrics.get("preview_cache_key"):
            continue
        if not preview_image_url(row):
            continue
        out.append(row)
    return out


def backfill(db, *, limit: int = 50, apply: bool = False, cache=cache_preview_image) -> dict:
    rows = (
        db.table("competitor_ads")
        .select(SELECT_COLUMNS)
        .order("last_seen_at", desc=True)
        .limit(limit)
        .execute()
        .data
        or []
    )
    todo = candidates(rows)
    cached = 0
    failed = 0
    for row in todo:
        if not apply:
            print(f"would cache {row.get('competitor_name')} / {row.get('ad_archive_id')}")
            continue
        additions = cache(row)
        if not additions:
            failed += 1
            print(f"skipped {row.get('competitor_name')} / {row.get('ad_archive_id')} (no poster or storage off)")
            continue
        metrics = dict(row.get("metrics") or {})
        metrics.update(additions)
        db.table("competitor_ads").update({"metrics": metrics}).eq("id", row["id"]).execute()
        cached += 1
        print(f"cached {row.get('competitor_name')} / {row.get('ad_archive_id')}")
    return {
        "scanned": len(rows),
        "candidates": len(todo),
        "cached": cached,
        "failed": failed,
        "applied": apply,
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="python -m db.backfill_preview_cache")
    parser.add_argument("--limit", type=int, default=50, help="how many recent ad rows to scan")
    parser.add_argument("--apply", action="store_true", help="write the cache keys (default is a dry run)")
    args = parser.parse_args(argv)

    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(name)s: %(message)s")
    result = backfill(get_db(), limit=args.limit, apply=args.apply)
    print(
        f"scanned {result['scanned']} ad row(s): {result['candidates']} candidate(s), "
        f"{result['cached']} cached, {result['failed']} skipped "
        f"({'applied' if result['applied'] else 'dry run'})"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
