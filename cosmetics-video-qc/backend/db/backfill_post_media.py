"""P7 STEP 1 / P9 STEP 3b — fill the post-media columns on existing rows.

P9 adds a gap-driven mode: instead of "the latest N posts of every account", it looks at
what is actually MISSING (no thumbnail, no caption), newest posts first, restricted by
``--since-days`` (default 120) and a HARD ``--budget-usd`` cap (default 1.50). It is a dry
run by default and prints the cost estimate per platform and per target BEFORE anything
runs. The fill-empty merge is unchanged, so no non-empty value is ever overwritten.

    python -m db.backfill_post_media                       # estimate only (gap mode)
    python -m db.backfill_post_media --apply               # run under the 1.50 cap
    python -m db.backfill_post_media --platform tiktok --since-days 60 --apply
    python -m db.backfill_post_media --legacy --apply      # the old "latest N" mode
"""

from __future__ import annotations

import argparse
from collections import defaultdict
from datetime import datetime, timedelta, timezone

from competitors.ingest_competitor import _active_targets, ingest_competitor

PRICE_PER_POST_USD = {
    "instagram": 0.0023,
    "tiktok": 0.0037,
    "facebook": 0.0050,
    "youtube": 0.0024,
}
ACTOR_START_USD = 0.001
DEFAULT_SINCE_DAYS = 120
DEFAULT_BUDGET_USD = 1.50
# How many newest posts one account is asked for; the gap mode stops as soon as the
# missing posts are inside this window.
SCAN_WINDOW = 25


def _targets(platform: str | None):
    targets = _active_targets()
    if platform and platform != "all":
        targets = [target for target in targets if target["platform"] == platform]
    return targets


def estimate(targets, limit: int) -> dict:
    by_platform = defaultdict(lambda: {"targets": 0, "posts": 0, "usd": 0.0})
    for target in targets:
        platform = target["platform"]
        row = by_platform[platform]
        row["targets"] += 1
        row["posts"] += limit
        row["usd"] += limit * PRICE_PER_POST_USD.get(platform, 0.005) + ACTOR_START_USD
    return by_platform


# ------------------------------------------------------------------ P9 gap mode ---

def missing_posts(since_days: int = DEFAULT_SINCE_DAYS, platform: str | None = None, now=None) -> dict:
    """Count the posts that still need a thumbnail or a caption, newest first.

    A post counts once even when both are missing. ``posted_at`` is preferred, then
    ``post_date``; a row with no date at all is counted but reported separately because
    it cannot be placed inside or outside the window.
    """
    from db.client import get_db

    cutoff = (now or datetime.now(timezone.utc)) - timedelta(days=since_days)
    db = get_db()
    rows: list[dict] = []
    start = 0
    page = 1000
    while True:
        query = (
            db.table("competitor_posts")
            .select("id,competitor_name,platform,media_type,thumbnail_url,preview_cache_key,preview_cache_url,caption,posted_at,post_date,thumbnail_cache_status")
            .order("id")
            .range(start, start + page - 1)
        )
        if platform and platform != "all":
            query = query.eq("platform", platform)
        batch = query.execute().data or []
        rows.extend(batch)
        if len(batch) < page:
            break
        start += page

    by_platform = defaultdict(lambda: {"missing": 0, "no_thumbnail": 0, "no_caption": 0, "outside_window": 0, "undated": 0, "targets": set()})
    for row in rows:
        needs_thumb = (
            (not row.get("thumbnail_url") and not row.get("preview_cache_key"))
            # P-IMG: a failed cache download can only be repaired by a scan that sees the
            # post again, even when the row still carries an old live URL.
            or row.get("thumbnail_cache_status") == "failed"
        )
        needs_caption = not (row.get("caption") or "").strip()
        if not needs_thumb and not needs_caption:
            continue
        stamp = row.get("posted_at") or row.get("post_date")
        bucket = by_platform[str(row.get("platform") or "").lower()]
        if not stamp:
            bucket["undated"] += 1
            continue
        try:
            when = datetime.fromisoformat(str(stamp).replace("Z", "+00:00"))
            if when.tzinfo is None:
                when = when.replace(tzinfo=timezone.utc)
        except ValueError:
            bucket["undated"] += 1
            continue
        if when < cutoff:
            bucket["outside_window"] += 1
            continue
        bucket["missing"] += 1
        bucket["no_thumbnail"] += 1 if needs_thumb else 0
        bucket["no_caption"] += 1 if needs_caption else 0
        bucket["targets"].add(str(row.get("competitor_name") or ""))
    return {platform: {**value, "targets": sorted(value["targets"])} for platform, value in by_platform.items()}


def gap_estimate(platforms: dict, limit: int = SCAN_WINDOW) -> dict:
    """Cost estimate for the gap mode: one actor start per account + a per-post price.

    A re-scan reads the newest posts of an account, so an account with missing posts costs
    up to ``limit`` posts even when only one is missing; the estimate uses the smaller of
    (the missing count, ``limit``) to stay honest.
    """
    by_platform = {}
    for platform, row in platforms.items():
        accounts = max(1, len(row["targets"])) if row["missing"] else 0
        posts = min(row["missing"], accounts * limit)
        per_post = PRICE_PER_POST_USD.get(platform, 0.005)
        by_platform[platform] = {
            "posts_missing": row["missing"],
            "targets": row["targets"],
            "scan_posts": posts,
            "usd": posts * per_post + accounts * ACTOR_START_USD,
        }
    return by_platform


def main() -> int:
    parser = argparse.ArgumentParser(description="Backfill post thumbnails/media on existing rows.")
    parser.add_argument("--apply", action="store_true", help="run the re-scan (default: estimate only)")
    parser.add_argument("--limit", type=int, default=SCAN_WINDOW, help=f"newest posts per account to read (default {SCAN_WINDOW})")
    parser.add_argument("--platform", default="all", choices=["all", "instagram", "tiktok", "facebook", "youtube"])
    parser.add_argument("--since-days", type=int, default=DEFAULT_SINCE_DAYS,
                        help=f"only posts from the last N days (default {DEFAULT_SINCE_DAYS})")
    parser.add_argument("--budget-usd", "--cap-usd", dest="budget_usd", type=float, default=DEFAULT_BUDGET_USD,
                        help=f"hard spend cap in USD (default {DEFAULT_BUDGET_USD:.2f})")
    parser.add_argument("--legacy", action="store_true", help="use the old 'latest N posts of every account' mode")
    args = parser.parse_args()

    if args.legacy:
        return _legacy_main(args)

    gaps = missing_posts(args.since_days, args.platform)
    estimate_rows = gap_estimate(gaps, args.limit)
    total = sum(row["usd"] for row in estimate_rows.values())
    print("P9 post-media backfill estimate (gap mode)")
    print(f"  since {args.since_days} days, limit {args.limit} posts per account, hard cap ${args.budget_usd:.2f}, estimated ${total:.3f}")
    for platform, row in sorted(estimate_rows.items()):
        print(
            f"  {platform:10s} missing={row['posts_missing']:4d} accounts={len(row['targets']):2d} "
            f"scan_posts={row['scan_posts']:4d} est=${row['usd']:.3f}"
        )
        for name in row["targets"][:40]:
            print(f"      - {name}")
    outside = sum(row["outside_window"] for row in gaps.values())
    undated = sum(row["undated"] for row in gaps.values())
    if outside or undated:
        print(f"  outside the window: {outside} post(s) keep the placeholder; undated: {undated}")
    if not args.apply:
        print("Dry run only. Add --apply to re-scan these posts.")
        return 0
    if total > args.budget_usd:
        print(f"WARNING: estimate ${total:.3f} exceeds the ${args.budget_usd:.2f} cap; the loop stops at the cap.")

    targets = _targets(args.platform)
    by_platform_targets = {platform: set(row["targets"]) for platform, row in estimate_rows.items()}
    spent = 0.0
    fixed = defaultdict(int)
    attempted = 0
    for target in targets:
        platform = target["platform"]
        wanted = by_platform_targets.get(platform) or set()
        if target.get("name") not in wanted:
            continue
        estimate_one = args.limit * PRICE_PER_POST_USD.get(platform, 0.005) + ACTOR_START_USD
        if spent + estimate_one > args.budget_usd:
            print(f"STOP: next account would take the spend to ${spent + estimate_one:.3f} (cap ${args.budget_usd:.2f}).")
            break
        attempted += 1
        try:
            result = ingest_competitor(
                platform,
                target["handle"],
                args.limit,
                force=True,
                competitor_name=target.get("name") or target["handle"],
            )
            spent += estimate_one
            fixed[platform] += 1
            print(f"  {target.get('name')} {platform}: added={result.get('added', 0)} error={result.get('error')}")
        except Exception as exc:  # noqa: BLE001 - one account must not stop the rest
            spent += estimate_one
            print(f"  {target.get('name')} {platform}: ERROR {type(exc).__name__}")
    print(f"Applied {attempted} accounts; estimated spend ${spent:.3f} (cap ${args.budget_usd:.2f}).")
    remaining = missing_posts(args.since_days, args.platform)
    for platform, row in sorted(remaining.items()):
        print(f"  still missing after the run: {platform} {row['missing']} (thumbnail {row['no_thumbnail']}, caption {row['no_caption']})")
    return 0


def _legacy_main(args) -> int:
    """The P7 mode: the latest N posts of every account, estimate first."""
    targets = _targets(args.platform)
    by_platform = estimate(targets, args.limit)
    total = sum(row["usd"] for row in by_platform.values())
    print("P7 post-media backfill estimate (legacy mode)")
    print(f"  limit={args.limit} posts per target, cap=${args.budget_usd:.2f}, estimated=${total:.3f}")
    for platform, row in sorted(by_platform.items()):
        print(f"  {platform:10s} targets={row['targets']:2d} posts={row['posts']:3d} est=${row['usd']:.3f}")
    if not args.apply:
        if total > args.budget_usd:
            print(f"STOP: estimate ${total:.3f} exceeds the ${args.budget_usd:.2f} cap; nothing was run.")
            return 2
        print("Dry run only. Add --apply to re-scan these latest posts.")
        return 0
    if total > args.budget_usd:
        print(f"WARNING: estimate ${total:.3f} exceeds the ${args.budget_usd:.2f} cap; the loop stops at the cap.")
    spent = 0.0
    results = []
    for target in targets:
        platform = target["platform"]
        estimate_one = args.limit * PRICE_PER_POST_USD.get(platform, 0.005) + ACTOR_START_USD
        if spent + estimate_one > args.budget_usd:
            print(f"STOP: next target would take the estimate to ${spent + estimate_one:.3f} (cap ${args.budget_usd:.2f}).")
            break
        try:
            result = ingest_competitor(
                platform,
                target["handle"],
                args.limit,
                force=True,
                competitor_name=target.get("name") or target["handle"],
            )
            spent += estimate_one
            results.append((target.get("name"), platform, result.get("added", 0), result.get("error")))
            print(f"  {target.get('name')} {platform}: added={result.get('added', 0)} error={result.get('error')}")
        except Exception as exc:  # noqa: BLE001 - one target must not stop the rest
            spent += estimate_one
            results.append((target.get("name"), platform, 0, f"{type(exc).__name__}: {exc}"))
            print(f"  {target.get('name')} {platform}: ERROR {type(exc).__name__}")
    print(f"Applied {len(results)} targets; estimated spend ${spent:.3f} (cap ${args.budget_usd:.2f}).")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
