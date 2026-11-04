"""Manage the ``competitors`` table from the command line (P4.1 + P4.4).

Supabase is the single source of truth. Every write here is UPSERT-ONLY: the
old ``--save`` deleted every row that was missing from the payload, so a stale
file removed accounts that had been added in the UI. Removal is explicit.

Usage:
  python -m db.manage_competitors --list
  python -m db.manage_competitors --export competitors.json
  python -m db.manage_competitors --import competitors.json
  python -m db.manage_competitors --save          # same JSON, read from stdin
"""

import argparse
import json
import re
import sys
from pathlib import Path

from db.client import get_db

FACEBOOK_SETTINGS_KEY = "facebook_urls"

# P4.1 STEP 2: a link must belong to the platform whose field it is saved in.
PLATFORM_HOSTS = {
    "instagram": "instagram.com",
    "tiktok": "tiktok.com",
    "facebook": "facebook.com",
}
PLATFORM_FIELDS = {
    "instagram": "instagram_handle",
    "tiktok": "tiktok_handle",
    "facebook": "facebook_url",
}


def _check_platform_link(platform: str, raw) -> None:
    """Raise ValueError when the link belongs to another platform."""
    cleaned = str(raw or "").strip()
    if not cleaned:
        return
    lowered = cleaned.lower()
    for other, host in PLATFORM_HOSTS.items():
        if other != platform and host in lowered:
            raise ValueError(
                f"a {other} link cannot be saved in the {platform} field: {cleaned}"
            )


def _normalize_handle(raw):
    """``https://instagram.com/@shop/`` -> ``shop`` (the existing rule)."""
    if not raw:
        return ""
    cleaned = str(raw).strip().rstrip("/")
    match = re.search(r"(?:instagram\.com|tiktok\.com)/@?([^/?]+)", cleaned, re.I)
    if match:
        return match.group(1).lstrip("@")
    if re.search(r"facebook\.com/", cleaned, re.I):
        return cleaned.rstrip("/").split("/")[-1].lstrip("@")
    return cleaned.lstrip("@")


def _platform_url(platform, raw):
    """The canonical handle the UI stores, so both writers hit the same row."""
    cleaned = str(raw or "").strip().rstrip("/")
    if not cleaned:
        return ""
    if platform == "facebook":
        if cleaned.lower().startswith(("http://", "https://")):
            return cleaned
        if re.match(r"^(www\.)?facebook\.com/", cleaned, re.I):
            return f"https://{cleaned}"
        return f"https://facebook.com/{_normalize_handle(cleaned)}"
    handle = _normalize_handle(cleaned)
    if not handle:
        return ""
    if platform == "instagram":
        return f"https://www.instagram.com/{handle}"
    if platform == "tiktok":
        return f"https://www.tiktok.com/@{handle}"
    return handle


def build_records(competitors):
    """Turn the UI export shape into upsert rows (no deletes, ever)."""
    records = []
    active_ig = []
    active_tt = []
    active_fb = []
    facebook_urls = {}
    saved = 0

    for entry in competitors or []:
        if not isinstance(entry, dict):
            continue
        name = str(entry.get("name") or "").strip()
        if not name:
            continue
        saved += 1
        is_active = bool(entry.get("active", 1))

        for platform, field in PLATFORM_FIELDS.items():
            _check_platform_link(platform, entry.get(field))

        instagram = _platform_url("instagram", entry.get("instagram_handle"))
        tiktok = _platform_url("tiktok", entry.get("tiktok_handle"))
        facebook = _platform_url("facebook", entry.get("facebook_url"))

        if instagram:
            records.append({
                "name": name, "platform": "instagram", "handle": instagram,
                "profile_url": instagram, "is_active": is_active,
            })
            if is_active:
                active_ig.append(instagram)
        if tiktok:
            records.append({
                "name": name, "platform": "tiktok", "handle": tiktok,
                "profile_url": tiktok, "is_active": is_active,
            })
            if is_active:
                active_tt.append(tiktok)
        if facebook:
            records.append({
                "name": name, "platform": "facebook", "handle": facebook,
                "profile_url": facebook, "is_active": is_active,
            })
            facebook_urls[name] = facebook
            if is_active:
                active_fb.append(facebook)

    return {
        "records": records,
        "saved": saved,
        "active_ig": active_ig,
        "active_tt": active_tt,
        "active_fb": active_fb,
        "facebook_urls": facebook_urls,
    }


def collect_competitors(include_id=True):
    """Group the rows by brand; this is the JSON shape the UI exports."""
    db = get_db()
    rows = db.table("competitors").select("*").order("name").execute().data or []

    brands = {}
    for row in rows:
        name = row.get("name")
        if not name:
            continue
        if name not in brands:
            brand = {
                "name": name,
                "instagram_handle": "",
                "tiktok_handle": "",
                # P4.1 STEP 2: the facebook link comes from the facebook row only.
                "facebook_url": row.get("facebook_url") or "",
                "active": 1 if row.get("is_active", True) else 0,
            }
            if include_id:
                brand = {"id": row.get("id"), **brand}
            brands[name] = brand
        platform = row.get("platform")
        link = row.get("profile_url") or row.get("handle") or ""
        if platform == "instagram":
            brands[name]["instagram_handle"] = link
        elif platform == "tiktok":
            brands[name]["tiktok_handle"] = link
        elif platform == "facebook":
            brands[name]["facebook_handle"] = link
            brands[name]["facebook_url"] = link
        if not row.get("is_active", True):
            brands[name]["active"] = 0

    return list(brands.values())


def list_competitors():
    print(json.dumps(collect_competitors(include_id=True)))


def export_competitors(path):
    """Write the same JSON the Settings page exports (no ids)."""
    rows = collect_competitors(include_id=False)
    for row in rows:
        row.pop("facebook_handle", None)
    destination = Path(path)
    destination.write_text(json.dumps(rows, indent=2, ensure_ascii=False), encoding="utf-8")
    print(json.dumps({"success": True, "exported": len(rows), "file": str(destination)}))
    return rows


def save_competitors(payload):
    """Upsert the posted rows and nothing else."""
    built = build_records(payload)
    db = get_db()

    if built["records"]:
        db.table("competitors").upsert(built["records"], on_conflict="platform,handle").execute()

    if built["facebook_urls"]:
        # profile_url already carries the link on the facebook row; the old settings
        # key stays readable for anything that has not been migrated yet.
        try:
            db.table("settings").upsert(
                {"key": FACEBOOK_SETTINGS_KEY, "value": built["facebook_urls"]},
                on_conflict="key",
            ).execute()
        except Exception:
            pass

    return {
        "success": True,
        "saved": built["saved"],
        "upserted": len(built["records"]),
        "ig": ",".join(built["active_ig"]),
        "tt": ",".join(built["active_tt"]),
        "fb": ",".join(built["active_fb"]),
    }


def import_competitors(path):
    data = json.loads(Path(path).read_text(encoding="utf-8"))
    if not isinstance(data, list):
        raise SystemExit("error: the import file must contain a JSON array")
    result = save_competitors(data)
    result["file"] = str(path)
    print(json.dumps(result))
    return result


def main(argv=None):
    parser = argparse.ArgumentParser(prog="python -m db.manage_competitors")
    group = parser.add_mutually_exclusive_group(required=True)
    group.add_argument("--list", action="store_true", help="Print the competitors as JSON")
    group.add_argument("--export", metavar="FILE", help="Write the UI JSON export to FILE")
    group.add_argument(
        "--import", dest="import_file", metavar="FILE", help="Upsert the rows in FILE (no deletes)"
    )
    group.add_argument(
        "--save", action="store_true", help="Upsert the JSON array read from stdin (no deletes)"
    )
    args = parser.parse_args(argv)

    if args.list:
        list_competitors()
    elif args.export:
        export_competitors(args.export)
    elif args.import_file:
        import_competitors(args.import_file)
    else:
        save_competitors(json.loads(sys.stdin.read()))


if __name__ == "__main__":
    main()

