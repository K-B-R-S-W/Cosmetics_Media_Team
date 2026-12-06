from __future__ import annotations

import argparse
import sys
from pathlib import Path

BACKEND_DIR = Path(__file__).resolve().parents[1]
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))


def _cmd_list(db) -> int:
    rows = (
        db.table("presenter_people")
        .select("id, video_count, last_seen_at")
        .order("last_seen_at", desc=True)
        .execute()
        .data
        or []
    )
    if not rows:
        print("No presenter people recorded.")
        return 0
    print(f"{'ID':<38} {'VIDEOS':>6}  {'LAST_SEEN'}")
    for row in rows:
        print(
            f"{str(row.get('id') or ''):<38} "
            f"{int(row.get('video_count') or 0):>6}  "
            f"{str(row.get('last_seen_at') or '')}"
        )
    return 0


def _cmd_delete(db, person_id: str, *, dry_run: bool) -> int:
    people = (
        db.table("presenter_people")
        .select("id, video_count, last_seen_at")
        .eq("id", person_id)
        .execute()
        .data
        or []
    )
    if not people:
        print(f"Person not found: {person_id}", file=sys.stderr)
        return 1
    apps = (
        db.table("presenter_appearances")
        .select("id, video_id")
        .eq("person_id", person_id)
        .execute()
        .data
        or []
    )
    if dry_run:
        print(
            f"[DRY RUN] Would delete person {person_id} "
            f"(video_count={people[0].get('video_count')}, appearances={len(apps)})."
        )
        return 0
    db.table("presenter_appearances").delete().eq("person_id", person_id).execute()
    db.table("presenter_people").delete().eq("id", person_id).execute()
    print(f"Deleted person {person_id} and {len(apps)} appearance(s).")
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Admin CLI for presenter face records.")
    sub = parser.add_subparsers(dest="command", required=True)
    sub.add_parser("list", help="List stored presenter people (id, video_count, last_seen).")
    del_p = sub.add_parser("delete", help="Hard delete a presenter person and all appearances.")
    del_p.add_argument("person_id", help="UUID of the presenter person to delete.")
    del_p.add_argument("--dry-run", action="store_true", help="Show what would be deleted without modifying the DB.")
    args = parser.parse_args(argv)

    from db.client import get_db

    db = get_db()
    if args.command == "list":
        return _cmd_list(db)
    if args.command == "delete":
        return _cmd_delete(db, args.person_id, dry_run=args.dry_run)
    return 2


if __name__ == "__main__":
    raise SystemExit(main())
