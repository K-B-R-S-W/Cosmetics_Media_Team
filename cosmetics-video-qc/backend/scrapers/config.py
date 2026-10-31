import os
from typing import Optional
from db.client import get_db

DELAY_MIN_SEC = float(os.getenv("SCRAPER_DELAY_MIN_SEC", "10"))
DELAY_MAX_SEC = float(os.getenv("SCRAPER_DELAY_MAX_SEC", "30"))

SCHEDULE_HOUR = int(os.getenv("SCRAPER_SCHEDULE_HOUR", "2"))

INSTAGRAM_USERNAME = os.getenv("INSTAGRAM_USERNAME", "")
INSTAGRAM_PASSWORD = os.getenv("INSTAGRAM_PASSWORD", "")
_default_ig_session = os.path.join(os.path.dirname(os.path.dirname(__file__)), "data", "ig_session")
INSTAGRAM_SESSION_FILE = os.getenv("INSTAGRAM_SESSION_FILE", _default_ig_session)

YOUTUBE_API_KEY = os.getenv("YOUTUBE_API_KEY", "")

def get_own_account_handle(platform: str) -> Optional[str]:
    try:
        db = get_db()
        res = db.table("own_accounts").select("handle").eq("platform", platform).eq("is_active", True).limit(1).execute()
        if res.data and res.data[0].get("handle"):
            return res.data[0]["handle"]

        try:
            cfg = db.table("own_account_config").select("handle").eq("platform", platform).limit(1).execute()
            if cfg.data and cfg.data[0].get("handle"):
                return cfg.data[0]["handle"]
        except Exception:
            pass

        return None
    except Exception:
        return None
