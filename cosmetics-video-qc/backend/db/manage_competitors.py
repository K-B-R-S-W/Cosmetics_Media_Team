import sys
import json
import re
import argparse
from db.client import get_db

def _normalize_handle(raw):
    if not raw:
        return ""
    cleaned = raw.strip().rstrip("/")
    m = re.search(r"(?:instagram\.com|tiktok\.com)/@?([^/?]+)", cleaned, re.I)
    if m:
        return m.group(1).lstrip("@")
    return cleaned.lstrip("@")

def list_competitors():
    db = get_db()
    rows = db.table("competitors").select("*").order("name").execute().data or []
    
    brands = {}
    for r in rows:
        name = r["name"]
        if name not in brands:
            brands[name] = {
                "id": r["id"],
                "name": name,
                "instagram_handle": "",
                "tiktok_handle": "",
                "active": 1 if r.get("is_active", True) else 0,
            }
        if r.get("platform") == "instagram":
            brands[name]["instagram_handle"] = r.get("handle") or ""
        elif r.get("platform") == "tiktok":
            brands[name]["tiktok_handle"] = r.get("handle") or ""
        if not r.get("is_active", True):
            brands[name]["active"] = 0

    output = list(brands.values())
    print(json.dumps(output))

def save_competitors():
    data = json.loads(sys.stdin.read())
    db = get_db()

    existing_rows = db.table("competitors").select("id, name, platform, handle").execute().data or []
    existing_handles = {(r["platform"], r["handle"]): r["id"] for r in existing_rows}

    active_ig = []
    active_tt = []
    upsert_records = []
    keep_handles = set()

    for c in data:
        name = (c.get("name") or "").strip()
        if not name:
            continue
        is_active = bool(c.get("active", 1))
        ig = _normalize_handle(c.get("instagram_handle"))
        tt = _normalize_handle(c.get("tiktok_handle"))

        if ig:
            upsert_records.append({
                "name": name,
                "platform": "instagram",
                "handle": ig,
                "is_active": is_active,
            })
            keep_handles.add(("instagram", ig))
            if is_active:
                active_ig.append(ig)

        if tt:
            upsert_records.append({
                "name": name,
                "platform": "tiktok",
                "handle": tt,
                "is_active": is_active,
            })
            keep_handles.add(("tiktok", tt))
            if is_active:
                active_tt.append(tt)

    if upsert_records:
        db.table("competitors").upsert(upsert_records, on_conflict="platform,handle").execute()

    for (platform, handle), row_id in existing_handles.items():
        if (platform, handle) not in keep_handles:
            db.table("competitors").delete().eq("id", row_id).execute()

    ig_str = ",".join(active_ig)
    tt_str = ",".join(active_tt)

    print(json.dumps({"success": True, "saved": len(data), "ig": ig_str, "tt": tt_str}))

if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    group = parser.add_mutually_exclusive_group(required=True)
    group.add_argument("--list", action="store_true")
    group.add_argument("--save", action="store_true")
    args = parser.parse_args()

    if args.list:
        list_competitors()
    else:
        save_competitors()
