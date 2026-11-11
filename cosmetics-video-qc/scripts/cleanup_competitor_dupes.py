"""P21 STEP 3 - duplicate competitor cleanup (dry-run by default, never deletes).

What it does
  a) duplicate (brand, platform) rows: keeps the row with a real URL, a successful scan
     and the most posts, and sets ``is_active = false`` on the others (rows are kept).
  b) name variants in ``competitor_posts`` / ``competitor_account_snapshots`` that differ
     from a competitors brand name only by case or spacing: proposes normalising them to
     the brand spelling.
  c) ``--apply`` writes a JSON backup of every row it will change under
     ``cosmetics-video-qc/test-results/`` before the first update. It never deletes.

Usage:
    python scripts/cleanup_competitor_dupes.py            # dry run, prints the plan
    python scripts/cleanup_competitor_dupes.py --apply    # backup, then apply
"""
from __future__ import annotations

import argparse
import json
import sys
from datetime import datetime, timezone
from pathlib import Path

BACKEND = Path(__file__).resolve().parents[1] / "backend"
sys.path.insert(0, str(BACKEND))

from dotenv import load_dotenv  # noqa: E402

load_dotenv(BACKEND / ".env")

from db.client import get_db  # noqa: E402

BACKUP_DIR = Path(__file__).resolve().parents[1] / "test-results"
BARE_DOMAINS = {"https://www.youtube.com", "https://youtube.com", "https://www.youtube.com/"}


def norm(value) -> str:
    """Case- and whitespace-insensitive key used only for comparison."""
    return " ".join(str(value or "").split()).lower()


def _all(table: str, columns: str = "*") -> list[dict]:
    """Every row, paged past the 1000-row PostgREST cap."""
    db = get_db()
    rows: list[dict] = []
    start = 0
    while True:
        batch = db.table(table).select(columns).range(start, start + 999).execute().data or []
        rows.extend(batch)
        if len(batch) < 1000:
            return rows
        start += 1000


def _posts_count(platform: str, name: str) -> int:
    result = (
        get_db().table("competitor_posts")
        .select("id", count="exact")
        .eq("platform", platform)
        .eq("competitor_name", name)
        .execute()
    )
    return int(result.count or 0)


def _latest_successful_run(platform: str, candidates: list[str]) -> dict | None:
    rows = (
        get_db().table("scraper_runs")
        .select("source,status,finished_at,posts_added")
        .eq("platform", platform)
        .eq("run_type", "competitor")
        .in_("source", [c for c in candidates if c])
        .eq("status", "success")
        .order("finished_at", desc=True)
        .limit(1)
        .execute()
        .data
        or []
    )
    return rows[0] if rows else None


def plan_competitor_dupes(competitors: list[dict]) -> list[dict]:
    groups: dict[tuple[str, str], list[dict]] = {}
    for row in competitors:
        # Only ACTIVE rows form a duplicate group, so a second dry run after --apply
        # reports nothing and never re-deactivates a row.
        if row.get("is_active") is False:
            continue
        groups.setdefault((norm(row.get("name")), row.get("platform")), []).append(row)

    plan = []
    for (_, platform), rows in sorted(groups.items()):
        if len(rows) < 2:
            continue
        scored = []
        for row in rows:
            url = str(row.get("profile_url") or row.get("handle") or "").strip()
            real_url = url.lower().startswith("http") and url.lower() not in BARE_DOMAINS
            candidates = [url, str(row.get("handle") or ""), str(row.get("profile_url") or "")]
            run = _latest_successful_run(platform, candidates) or {}
            posts = _posts_count(platform, row.get("name"))
            score = (
                1 if real_url else 0,
                1 if run else 0,
                str(run.get("finished_at") or ""),
                posts,
            )
            scored.append({
                "row": row, "url": url, "real_url": real_url, "run": run or None,
                "posts": posts, "score": score,
            })
        keep = max(scored, key=lambda item: item["score"])
        plan.append({
            "brand": keep["row"].get("name"),
            "platform": platform,
            "keep": {
                "id": str(keep["row"].get("id")),
                "url": keep["url"],
                "real_url": keep["real_url"],
                "posts": keep["posts"],
                "scan": (keep["run"] or {}).get("finished_at"),
                "rule": "real URL > successful scan > newest scan > most posts",
            },
            "deactivate": [
                {
                    "id": str(item["row"].get("id")),
                    "url": item["url"],
                    "real_url": item["real_url"],
                    "posts": item["posts"],
                    "scan": (item["run"] or {}).get("finished_at"),
                    "is_active": item["row"].get("is_active"),
                    "row": item["row"],
                }
                for item in scored if item is not keep
            ],
        })
    return plan


def plan_name_variants(competitors: list[dict], table: str, column: str = "competitor_name") -> list[dict]:
    canonical: dict[str, str] = {}
    for row in competitors:
        key = norm(row.get("name"))
        if key and key not in canonical:
            canonical[key] = str(row.get("name"))
    variants: dict[str, list[str]] = {}
    for row in _all(table, f"id,{column}"):
        value = str(row.get(column) or "")
        key = norm(value)
        if key and key in canonical and value != canonical[key]:
            variants.setdefault(value, []).append(str(row.get("id")))
    return [
        {"table": table, "variant": variant, "canonical": canonical[norm(variant)],
         "rows": len(ids), "ids": ids}
        for variant, ids in sorted(variants.items())
    ]


def grouping_preview(variants: list[dict]) -> list[dict]:
    """The account/platform groups the leaderboard builds, before and after the rename."""
    if not variants:
        return []
    names = {norm(v["canonical"]) for v in variants}
    canonical_of = {}
    for variant in variants:
        for prefix in (norm(variant["canonical"]),):
            canonical_of[prefix] = variant["canonical"]
    brands: dict[str, dict[str, set]] = {}
    for row in _all("competitor_posts", "platform,competitor_name"):
        key = norm(row.get("competitor_name"))
        if key not in names:
            continue
        brand = canonical_of[key]
        entry = brands.setdefault(brand, {"before": set(), "after": set()})
        entry["before"].add(f"{row.get('platform')}:{row.get('competitor_name')}")
        entry["after"].add(f"{row.get('platform')}:{brand}")
    return [
        {
            "brand": brand,
            "before": sorted(entry["before"]),
            "after": sorted(entry["after"]),
        }
        for brand, entry in sorted(brands.items())
    ]


def main() -> int:
    parser = argparse.ArgumentParser(description="Duplicate competitor cleanup (never deletes).")
    parser.add_argument("--apply", action="store_true", help="write the changes (default: dry run)")
    args = parser.parse_args()

    competitors = _all("competitors")
    dupes = plan_competitor_dupes(competitors)
    post_variants = plan_name_variants(competitors, "competitor_posts")
    snapshot_variants = plan_name_variants(competitors, "competitor_account_snapshots")
    variants = post_variants + snapshot_variants

    print(json.dumps({
        "mode": "APPLY" if args.apply else "DRY-RUN",
        "competitor_duplicates": [
            {
                "brand": group["brand"],
                "platform": group["platform"],
                "keep": group["keep"],
                "deactivate": [
                    {k: v for k, v in item.items() if k != "row"}
                    for item in group["deactivate"]
                ],
            }
            for group in dupes
        ],
        "name_variants": [
            {k: v for k, v in item.items() if k != "ids"} for item in variants
        ],
        "grouping": grouping_preview(variants),
        "delete": "never (only is_active=false and name normalisation)",
    }, indent=1))

    if not args.apply:
        print("dry run: no backup written, no rows changed")
        return 0

    stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    BACKUP_DIR.mkdir(parents=True, exist_ok=True)
    backup_path = BACKUP_DIR / f"p21_dupe_cleanup_backup_{stamp}.json"
    backup = {
        "created_at": datetime.now(timezone.utc).isoformat(),
        "competitor_rows_to_deactivate": [
            {
                "id": item["id"],
                "name": item["row"].get("name"),
                "platform": item["row"].get("platform"),
                "handle": item["row"].get("handle"),
                "profile_url": item["row"].get("profile_url"),
                "is_active": item["row"].get("is_active"),
            }
            for group in dupes for item in group["deactivate"]
        ],
        "name_variants": [
            {"table": v["table"], "variant": v["variant"], "canonical": v["canonical"],
             "ids": v["ids"]}
            for v in variants
        ],
        "kept": [{"brand": g["brand"], "platform": g["platform"], **g["keep"]} for g in dupes],
    }
    backup_path.write_text(json.dumps(backup, indent=1), encoding="utf-8")
    print(f"backup={backup_path}")

    db = get_db()
    deactivated = 0
    for group in dupes:
        for item in group["deactivate"]:
            db.table("competitors").update({"is_active": False}).eq("id", item["id"]).execute()
            deactivated += 1
    renamed = 0
    for variant in variants:
        db.table(variant["table"]).update({"competitor_name": variant["canonical"]}).eq(
            "competitor_name", variant["variant"]
        ).execute()
        renamed += variant["rows"]
    print(f"applied: deactivated={deactivated} renamed_rows={renamed}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
