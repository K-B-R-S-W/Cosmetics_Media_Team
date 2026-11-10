"""P13 — write ONE 'baseline' post metric snapshot per existing post.

Manual only, never scheduled:

    python -m db.backfill_post_metric_baseline --dry-run   # count only, writes nothing
    python -m db.backfill_post_metric_baseline             # write the baseline rows

Each row copies the post's CURRENT stored counts and is labelled ``source='baseline'`` with
``captured_at`` = now, so growth measured from here starts on a known date. Posts that
already have a baseline are skipped, so running it twice writes nothing new.
"""

from __future__ import annotations

import argparse
import json

from competitors.post_metrics import write_baseline


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Write a baseline metric snapshot per existing post.")
    parser.add_argument("--dry-run", action="store_true", help="count the posts and write nothing")
    args = parser.parse_args(argv)

    if args.dry_run:
        from db.client import get_db

        db = get_db()
        total = db.table("competitor_posts").select("id", count="exact", head=True).execute()
        print(json.dumps({"dry_run": True, "posts": getattr(total, "count", None)}, default=str))
        return 0

    result = write_baseline(__import__("db.client", fromlist=["get_db"]).get_db())
    print(json.dumps({"dry_run": False, **result}, default=str))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
