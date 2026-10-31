from db.client import get_db

SEED_COMPETITORS = [
    {"name": "Spa Ceylon", "instagram_handle": "spaceylon", "tiktok_handle": "spaceylon"},
    {"name": "Janet", "instagram_handle": "janetsl", "tiktok_handle": "janetsl"},
    {"name": "essential.lk", "instagram_handle": "essential.lk", "tiktok_handle": None},
    {"name": "beautyharbour.lk", "instagram_handle": "beautyharbour.lk", "tiktok_handle": None},
    {"name": "hibeauty.lk", "instagram_handle": "hibeauty.lk", "tiktok_handle": None},
    {"name": "angel beauty", "instagram_handle": None, "tiktok_handle": None},
    {"name": "libertystore.lk", "instagram_handle": None, "tiktok_handle": None},
    {"name": "watsan.lk", "instagram_handle": None, "tiktok_handle": None},
    {"name": "orion xo", "instagram_handle": None, "tiktok_handle": None},
    {"name": "runrabbit", "instagram_handle": None, "tiktok_handle": None},
    {"name": "Blushme", "instagram_handle": None, "tiktok_handle": None},
    {"name": "Real Cosmetics", "instagram_handle": None, "tiktok_handle": None},
    {"name": "Glow Skin", "instagram_handle": None, "tiktok_handle": None},
    {"name": "Nautral Cosmetics", "instagram_handle": None, "tiktok_handle": None},
    {"name": "Kiki beauty", "instagram_handle": None, "tiktok_handle": None},
    {"name": "luxessebeauty.lk", "instagram_handle": None, "tiktok_handle": None},
    {"name": "simplyglow", "instagram_handle": None, "tiktok_handle": None},
    {"name": "Dreams of Ceylonese", "instagram_handle": None, "tiktok_handle": None},
]

def seed_competitors(db_client=None, force: bool = False) -> int:
    db = db_client or get_db()
    existing = db.table("competitors").select("id", count="exact").execute()
    if not force and existing.count and existing.count > 0:
        return 0

    records = []
    for c in SEED_COMPETITORS:
        name = c["name"]
        ig = c.get("instagram_handle")
        tt = c.get("tiktok_handle")
        if ig:
            records.append({"name": name, "platform": "instagram", "handle": ig, "is_active": True})
        if tt:
            records.append({"name": name, "platform": "tiktok", "handle": tt, "is_active": True})

    if records:
        db.table("competitors").upsert(records, on_conflict="platform,handle").execute()
    return len(records)
