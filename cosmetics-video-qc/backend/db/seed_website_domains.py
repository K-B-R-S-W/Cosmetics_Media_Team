"""Seed ``website_domain`` for the 16 tracked competitors (P5 STEP 1).

    python -m db.seed_website_domains            # dry run (prints what it would fill)
    python -m db.seed_website_domains --apply    # write through the normal save path

Idempotent and additive: a brand that already has a website_domain is SKIPPED and
reported, and no platform link (profile_url) is ever touched.
"""

from __future__ import annotations

import argparse
import json
import sys

from db.client import get_db
from db.manage_competitors import collect_competitors, save_competitors
from db.seed import other_company_owner

# The confirmed list (P5 STEP 1). Spa Ceylon and watsan.lk carry their alternates too.
SEEDS = {
    "angel beauty": {"website_domain": "angelsbeauty.lk"},
    "beautyharbour.lk": {"website_domain": "beautyharbour.lk"},
    "Blushme": {"website_domain": "blushme.lk"},
    "essential.lk": {"website_domain": "essentials.lk"},
    "Glow Skin": {"website_domain": "glowskinlk.com"},
    "hibeauty.lk": {"website_domain": "hibeauty.lk"},
    "Janet": {"website_domain": "janet.lk"},
    "Kiki beauty": {"website_domain": "kikibeauty.lk"},
    "libertystore.lk": {"website_domain": "libertystore.lk"},
    "luxessebeauty.lk": {"website_domain": "luxessebeauty.lk"},
    "Nautral Cosmeitcs": {"website_domain": "naturalcosmeticslk.com"},
    "orion xo": {"website_domain": "orionxoxo.lk"},
    "Real Cosmetics": {"website_domain": "realcosmetics.lk"},
    "runrabbit": {"website_domain": "runrabbit.lk"},
    # UNCONFIRMED: the TikTok account is @spaceylonofficial, the site is lk.spaceylon.com.
    "Spa Ceylon": {"website_domain": "lk.spaceylon.com", "alternate_domains": ["spaceylon.com"]},
    # UNCONFIRMED: the TikTok account is @watsans.com, so both hosts are kept.
    "watsan.lk": {"website_domain": "watsans.lk", "alternate_domains": ["watsans.com"]},
}


def plan(current: list[dict]) -> tuple[list[dict], list[dict], list[str]]:
    """Which brands get a website, which are skipped, and which seeds have no brand."""
    entries: list[dict] = []
    filled: list[dict] = []
    skipped: list[dict] = []
    by_name = {str(row.get("name") or ""): row for row in current}
    for name, seed in SEEDS.items():
        row = by_name.get(name)
        if row is None:
            continue
        if str(row.get("website_domain") or "").strip():
            skipped.append({"name": name, "website_domain": row.get("website_domain")})
            continue
        entry = {**row, **seed}
        entries.append(entry)
        filled.append({"name": name, **seed})
    missing = [name for name in SEEDS if name not in by_name]
    return entries, filled, missing


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(prog="python -m db.seed_website_domains")
    parser.add_argument("--apply", action="store_true", help="Write the seeds (default: dry run)")
    args = parser.parse_args(argv)

    db = get_db()
    owner = other_company_owner(db)
    if owner:
        print(f"Refusing: these websites belong to Cosmetics' competitors and this is '{owner}'.")
        return 1
    current = collect_competitors(include_id=False)
    entries, filled, missing = plan(current)

    print(f"brands tracked: {len(current)} | seeds: {len(SEEDS)}")
    for item in filled:
        alternates = item.get("alternate_domains") or []
        extra = f" (+ alternates {', '.join(alternates)})" if alternates else ""
        print(f"  WOULD SET {item['name']}: {item['website_domain']}{extra}")
    for item in missing:
        print(f"  NO BRAND ROW for seed: {item} (skipped)")
    print(f"already had a website (skipped): {len([s for s in SEEDS if s not in {f['name'] for f in filled} and s not in missing])}")
    for row in current:
        if row.get("name") in SEEDS and row.get("website_domain") and row["name"] not in {f["name"] for f in filled}:
            print(f"  SKIP {row['name']}: already {row['website_domain']}")

    if args.apply and entries:
        result = save_competitors(entries)
        print("saved:", json.dumps(result))
    elif not args.apply:
        print("dry run: nothing was written (re-run with --apply)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
