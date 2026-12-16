import os
from typing import Optional
from config.env_numbers import env_float, env_int
from db.client import get_db

DELAY_MIN_SEC = env_float("SCRAPER_DELAY_MIN_SEC", 10.0, minimum=0.0)
DELAY_MAX_SEC = env_float("SCRAPER_DELAY_MAX_SEC", 30.0, minimum=0.0)

SCHEDULE_HOUR = env_int("SCRAPER_SCHEDULE_HOUR", 2, minimum=0)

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


# ------------------------------------------------------------------------------
# P4.4 — own-account tracking is OFF (user decision). The scrapers never touch
# the brand's own accounts; the tables and columns stay where they are.
# ------------------------------------------------------------------------------

OWN_ACCOUNT_TABLES = ("own_accounts", "own_account_config")


def _clean_own_handle(value) -> str:
    """``https://www.instagram.com/@Cosmetics.lk/`` -> ``cosmetics.lk``."""
    text = str(value or "").strip().rstrip("/").lower()
    if not text:
        return ""
    if "/" in text:
        text = text.split("/")[-1]
    return text.lstrip("@")


def _brand_own_label() -> str:
    """The brand's own label, reused from the (now unused) own-account scraper."""
    try:
        from scrapers.own_account import own_account_label

        return _clean_own_handle(own_account_label())
    except Exception:
        return ""


def own_account_handles() -> dict[str, set[str]]:
    """platform -> the brand's own handles, read once for a whole run."""
    handles: dict[str, set[str]] = {}
    label = _brand_own_label()
    try:
        db = get_db()
        for table in OWN_ACCOUNT_TABLES:
            try:
                rows = db.table(table).select("platform, handle").execute().data or []
            except Exception:
                continue
            for row in rows:
                platform = str(row.get("platform") or "").strip().lower()
                handle = _clean_own_handle(row.get("handle"))
                if platform and handle:
                    handles.setdefault(platform, set()).add(handle)
    except Exception:
        pass
    if label:
        for platform in ("instagram", "tiktok", "facebook", "youtube"):
            handles.setdefault(platform, set()).add(label)
    return handles


def is_own_account(platform: str, handle: str, own: Optional[dict[str, set[str]]] = None) -> bool:
    """True when this platform/handle is one of the brand's own accounts."""
    clean = _clean_own_handle(handle)
    if not clean:
        return False
    table = own_account_handles() if own is None else own
    return clean in table.get(str(platform or "").strip().lower(), set())

