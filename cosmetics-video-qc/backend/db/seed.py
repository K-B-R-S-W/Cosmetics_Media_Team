import logging

from company_guard import KEY_RE, expected_company, read_database_company
from config.company_profile import ORIGINAL_COMPANY_PREFIX
from db.client import get_db

logger = logging.getLogger("db.seed")


def other_company_owner(db) -> str | None:
    """The other company this run or this database belongs to, or None.

    The seed lists in this package are Cosmetics' own competitors. Both the environment
    and the database are asked, so a wrong env file alone cannot put them elsewhere."""
    found = [expected_company()]
    try:
        found.append(read_database_company(db))
    except Exception:  # noqa: BLE001 - no settings table yet: only the env can answer
        pass
    for key in found:
        if isinstance(key, str) and KEY_RE.match(key) and not key.startswith(ORIGINAL_COMPANY_PREFIX):
            return key
    return None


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
    owner = other_company_owner(db)
    if owner:
        logger.warning("Not seeding competitors: these are Cosmetics' and this is '%s'.", owner)
        return 0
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
