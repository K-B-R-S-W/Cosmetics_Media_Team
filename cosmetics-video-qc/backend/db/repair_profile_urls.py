"""Move a domain that was saved into ``profile_url`` back where it belongs (P5 STEP 1).

Dry-run by default:

    python -m db.repair_profile_urls           # print what it WOULD change
    python -m db.repair_profile_urls --apply   # do it

The settings export before P5 put website domains in ``profile_url``. If such a file was
ever imported, the affected row's ``profile_url`` is no longer a link of its platform, and
``ad_capture`` would hand a domain to the Meta ad library as a page URL. This repairs it:

  * a domain-looking ``profile_url`` moves into ``website_domain`` (only when that is empty);
  * ``profile_url`` (and ``handle`` when it held the same value) is restored from the row's
    own platform link, and only when that value really is a URL of that platform;
  * a row it cannot restore is reported and left COMPLETELY untouched.

Idempotent: a repaired row no longer matches, so a second run changes nothing.
"""

from __future__ import annotations

import argparse
import json
import re
import sys

from competitors.domains import normalize_domain
from db.client import get_db

PLATFORM_HOST_PATTERNS = {
    "instagram": r"(^|\.)instagram\.com$",
    "tiktok": r"(^|\.)tiktok\.com$",
    "facebook": r"(^|\.)facebook\.com$",
}


def host_of(value) -> str:
    text = str(value or "").strip().lower()
    if not text:
        return ""
    text = re.sub(r"^[a-z][a-z0-9+.-]*://", "", text)
    return text.split("/", 1)[0].split("?", 1)[0].rstrip(".")


def is_platform_link(platform: str, value) -> bool:
    """True only when the value is an http(s) URL on that platform's own host."""
    text = str(value or "").strip()
    pattern = PLATFORM_HOST_PATTERNS.get(str(platform or "").lower())
    if not pattern or not re.match(r"^https?://", text, re.I):
        return False
    return bool(re.search(pattern, host_of(text)))


def plan_row(row: dict) -> dict | None:
    """The change this row needs, or None when it needs nothing (pure, testable)."""
    platform = str(row.get("platform") or "").lower()
    profile_url = str(row.get("profile_url") or "").strip()
    if not profile_url or is_platform_link(platform, profile_url):
        return None
    domain = normalize_domain(profile_url)
    if not domain:
        # Not a domain either (a bare handle, a stray value): not this repair's business.
        return None
    handle = str(row.get("handle") or "").strip()
    restored = handle if is_platform_link(platform, handle) else ""
    change = {
        "id": row.get("id"),
        "name": row.get("name"),
        "platform": platform,
        "website_domain": domain,
        "profile_url_before": profile_url,
        "profile_url_after": restored or None,
        "handle_before": handle,
        "handle_after": restored if (restored and handle and handle != restored) else None,
        "restorable": bool(restored),
    }
    if row.get("website_domain"):
        # Never overwrite a website that is already set.
        change["website_domain"] = None
    return change


def repair(rows: list[dict], *, apply: bool, db=None) -> dict:
    changes = []
    skipped = []
    for row in rows:
        change = plan_row(row)
        if not change:
            continue
        if not change["restorable"]:
            skipped.append(change)
            continue
        changes.append(change)

    print(f"rows scanned: {len(rows)} | changes: {len(changes)} | cannot restore: {len(skipped)}")
    for change in changes:
        fields = []
        if change["website_domain"]:
            fields.append(f"website_domain={change['website_domain']}")
        fields.append(f"profile_url={change['profile_url_after']}")
        if change["handle_after"]:
            fields.append(f"handle={change['handle_after']}")
        print(f"  WOULD SET {change['name']} [{change['platform']}]: " + ", ".join(fields))
    for change in skipped:
        print(
            f"  SKIP {change['name']} [{change['platform']}]: profile_url is the domain "
            f"{change['website_domain']} and no {change['platform']} link is stored on the row "
            f"- left untouched, fix it in Settings"
        )

    if apply and changes:
        if db is None:
            db = get_db()
        for change in changes:
            update = {"profile_url": change["profile_url_after"]}
            if change["handle_after"]:
                update["handle"] = change["handle_after"]
            if change["website_domain"]:
                update["website_domain"] = change["website_domain"]
            db.table("competitors").update(update).eq("id", change["id"]).execute()
        print(f"applied {len(changes)} change(s)")
    elif not apply:
        print("dry run: nothing was written (re-run with --apply)")

    return {"changes": changes, "skipped": skipped, "applied": bool(apply and changes)}


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(prog="python -m db.repair_profile_urls")
    parser.add_argument("--apply", action="store_true", help="Write the changes (default: dry run)")
    args = parser.parse_args(argv)
    db = get_db()
    rows = db.table("competitors").select("*").execute().data or []
    result = repair(rows, apply=args.apply, db=db)
    print(json.dumps({"changed": len(result["changes"]), "skipped": len(result["skipped"]),
                      "applied": result["applied"]}))
    return 0


if __name__ == "__main__":
    sys.exit(main())
