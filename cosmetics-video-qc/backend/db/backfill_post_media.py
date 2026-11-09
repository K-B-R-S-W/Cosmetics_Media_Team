"""P7 STEP 1 — fill the new post-media columns on existing rows.

Dry-run by default. It re-scans only the latest N posts per active competitor+platform
and uses the same fill-empty merge as a normal scan, so no non-empty value is ever
overwritten. A conservative price table gives the estimate before any actor runs.

    python -m db.backfill_post_media                 # estimate only
    python -m db.backfill_post_media --apply         # run under the spend cap
    python -m db.backfill_post_media --apply --limit 2 --cap-usd 0.35
"""

from __future__ import annotations

import argparse
from collections import defaultdict

from competitors.ingest_competitor import _active_targets, ingest_competitor

PRICE_PER_POST_USD = {
    "instagram": 0.0023,
    "tiktok": 0.0037,
    "facebook": 0.0050,
    "youtube": 0.0024,
}
ACTOR_START_USD = 0.001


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


def main() -> int:
    parser = argparse.ArgumentParser(description="Backfill post thumbnails/media on existing rows.")
    parser.add_argument("--apply", action="store_true", help="run the limited re-scan (default: estimate only)")
    parser.add_argument("--limit", type=int, default=3, help="latest posts per competitor+platform (default 3)")
    parser.add_argument("--platform", default="all", choices=["all", "instagram", "tiktok", "facebook", "youtube"])
    parser.add_argument("--cap-usd", type=float, default=0.60, help="stop before the estimate would exceed this cap")
    args = parser.parse_args()

    targets = _targets(args.platform)
    by_platform = estimate(targets, args.limit)
    total = sum(row["usd"] for row in by_platform.values())
    print("P7 post-media backfill estimate")
    print(f"  limit={args.limit} posts per target, cap=${args.cap_usd:.2f}, estimated=${total:.3f}")
    for platform, row in sorted(by_platform.items()):
        print(f"  {platform:10s} targets={row['targets']:2d} posts={row['posts']:3d} est=${row['usd']:.3f}")
    if total > args.cap_usd:
        if not args.apply:
            print(f"STOP: estimate ${total:.3f} exceeds the ${args.cap_usd:.2f} cap; nothing was run.")
            return 2
        print(f"WARNING: estimate ${total:.3f} exceeds the ${args.cap_usd:.2f} cap; the apply loop will stop at the cap.")
    if not args.apply:
        print("Dry run only. Add --apply to re-scan these latest posts.")
        return 0

    spent = 0.0
    results = []
    for target in targets:
        platform = target["platform"]
        estimate_one = args.limit * PRICE_PER_POST_USD.get(platform, 0.005) + ACTOR_START_USD
        if spent + estimate_one > args.cap_usd:
            print(f"STOP: next target would take the estimate to ${spent + estimate_one:.3f} (cap ${args.cap_usd:.2f}).")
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
        except Exception as exc:
            spent += estimate_one
            results.append((target.get("name"), platform, 0, f"{type(exc).__name__}: {exc}"))
            print(f"  {target.get('name')} {platform}: ERROR {type(exc).__name__}")
    print(f"Applied {len(results)} targets; estimated spend ${spent:.3f} (cap ${args.cap_usd:.2f}).")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
