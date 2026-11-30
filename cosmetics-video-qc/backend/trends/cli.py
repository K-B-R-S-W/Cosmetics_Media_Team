"""Direct local entry points for Phase 1.

These call the job functions directly — no queue, no Fly wake, no scheduler. They
exist so a paid test can be run and its real cost recorded without inserting a
trends row into production ``scraper_runs`` (the deployed worker does not know
these run types and would execute them as competitor ingest).

    python -m trends.cli estimate
    python -m trends.cli scan --results-per-seed 2 --results-cap 16 --spend-cap 0.30
    python -m trends.cli save-video <video_id> <video_url>
    python -m trends.cli cleanup --dry-run
"""

from __future__ import annotations

import argparse
import json
import sys
from datetime import datetime, timezone

from trends import repository
from trends.apify_scan import build_plan
from trends.constants import (
    DEFAULT_COST_PER_RESULT_USD,
    DEFAULT_MIN_VIEWS,
    DEFAULT_RESULTS_CAP,
    DEFAULT_RESULTS_PER_SEED,
    DEFAULT_SPEND_CAP_USD,
    DEFAULT_WINDOW_DAYS,
    cost_per_result_usd,
)
from trends.worker import (
    TrendsError,
    cleanup_expired,
    replay_dataset_job,
    run_scan_job,
    save_video_job,
)


def _db():
    from db.client import get_db

    return get_db()


def _print(payload) -> None:
    print(json.dumps(payload, indent=2, default=str))


def cmd_estimate(args) -> int:
    db = _db()
    seeds = repository.load_active_seeds(db)
    plan = build_plan(
        [str(seed["term"]) for seed in seeds],
        results_per_seed=args.results_per_seed,
        results_cap=args.results_cap,
        spend_cap_usd=args.spend_cap,
        cost_per_result_usd=cost_per_result_usd(),
    )
    _print({
        "seeds": plan.seeds,
        "seed_count": len(plan.seeds),
        "results_per_seed": plan.results_per_seed,
        "results_cap": plan.results_cap,
        "requested_results": plan.requested_results,
        "cost_per_result_usd": plan.cost_per_result_usd,
        "estimated_cost_usd": plan.estimated_cost_usd,
        "spend_cap_usd": plan.spend_cap_usd,
        "within_budget": plan.within_budget(),
        "note": "estimate only; the run records Apify usage_total_usd",
    })
    return 0


def cmd_scan(args) -> int:
    db = _db()
    try:
        result = run_scan_job(
            db,
            results_per_seed=args.results_per_seed,
            results_cap=args.results_cap,
            spend_cap_usd=args.spend_cap,
            window_days=args.window_days,
            min_views=args.min_views,
            requester=args.requester,
        )
    except TrendsError as exc:
        print(f"refused: {exc}", file=sys.stderr)
        return 2
    _print(result)
    return 0


def cmd_save_video(args) -> int:
    db = _db()
    result = save_video_job(db, video_id=args.video_id, video_url=args.video_url)
    _print(result)
    return 0 if result.get("ok") else 1


def cmd_cleanup(args) -> int:
    db = _db()
    if args.dry_run:
        rows = repository.expired_videos(db, now=datetime.now(timezone.utc))
        _print({"dry_run": True, "expired": len(rows),
                "keys": [row.get("video_key") for row in rows]})
        return 0
    _print(cleanup_expired(db))
    return 0


def cmd_replay(args) -> int:
    """Persist an already-paid Apify dataset (no actor call, no spend).

    Recovery path for a run that succeeded at Apify but failed to persist locally.
    """
    import json as _json
    from pathlib import Path

    raw_items = _json.loads(Path(args.items_file).read_text(encoding="utf-8"))
    if not isinstance(raw_items, list):
        print("items file must contain a JSON array", file=sys.stderr)
        return 2
    db = _db()
    result = replay_dataset_job(
        db,
        raw_items,
        run_meta={"cost_usd": args.cost_usd},
        results_cap=args.results_cap,
        window_days=args.window_days,
        min_views=args.min_views,
        requester=args.requester,
    )
    _print(result)
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="python -m trends.cli")
    sub = parser.add_subparsers(dest="command", required=True)

    estimate = sub.add_parser("estimate")
    estimate.add_argument("--results-per-seed", type=int, default=DEFAULT_RESULTS_PER_SEED)
    estimate.add_argument("--results-cap", type=int, default=DEFAULT_RESULTS_CAP)
    estimate.add_argument("--spend-cap", type=float, default=DEFAULT_SPEND_CAP_USD)
    estimate.set_defaults(func=cmd_estimate)

    scan = sub.add_parser("scan")
    scan.add_argument("--results-per-seed", type=int, default=DEFAULT_RESULTS_PER_SEED)
    scan.add_argument("--results-cap", type=int, default=DEFAULT_RESULTS_CAP)
    scan.add_argument("--spend-cap", type=float, default=DEFAULT_SPEND_CAP_USD)
    scan.add_argument("--window-days", type=int, default=DEFAULT_WINDOW_DAYS)
    scan.add_argument("--min-views", type=int, default=DEFAULT_MIN_VIEWS)
    scan.add_argument("--requester", default="cli")
    scan.set_defaults(func=cmd_scan)

    save = sub.add_parser("save-video")
    save.add_argument("video_id")
    save.add_argument("video_url")
    save.set_defaults(func=cmd_save_video)

    cleanup = sub.add_parser("cleanup")
    cleanup.add_argument("--dry-run", action="store_true")
    cleanup.set_defaults(func=cmd_cleanup)

    replay = sub.add_parser("replay")
    replay.add_argument("items_file")
    replay.add_argument("--cost-usd", type=float, required=True)
    replay.add_argument("--results-cap", type=int, default=DEFAULT_RESULTS_CAP)
    replay.add_argument("--window-days", type=int, default=DEFAULT_WINDOW_DAYS)
    replay.add_argument("--min-views", type=int, default=DEFAULT_MIN_VIEWS)
    replay.add_argument("--requester", default="cli-replay")
    replay.set_defaults(func=cmd_replay)

    args = parser.parse_args(argv)
    return args.func(args)


if __name__ == "__main__":
    raise SystemExit(main())
