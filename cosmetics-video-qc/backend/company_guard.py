"""Company isolation guard: one deployment may only ever talk to its own company's database.

Two companies share this code but never data. Every deployment sets ``COMPANY_KEY`` (for
example ``cosmetics`` or ``supplement-vault``). The database stores the key of the company
that owns it in ``settings`` (key ``company_key``). The app, the workers, the migration
runner and the scripts refuse to run when the two differ, so a wrong env file or a wrong
Supabase URL fails loudly instead of mixing two companies' data.

  * COMPANY_KEY unset            -> guard off (a deployment that has not adopted it yet)
  * database has no key, empty   -> the key is written (first run on a fresh database)
  * database has no key, has data-> refuse; run ``python -m db.company_init <key>`` once
  * keys differ                  -> refuse
"""

from __future__ import annotations

import logging
import os
import re
from typing import Any

logger = logging.getLogger("company_guard")

SETTINGS_KEY = "company_key"
KEY_RE = re.compile(r"^[a-z0-9][a-z0-9-]{1,40}$")


class CompanyMismatch(RuntimeError):
    """The deployment's COMPANY_KEY does not match the database it is connected to."""


def normalise_key(value: Any) -> str | None:
    text = str(value or "").strip().lower()
    return text or None


def expected_company(env: dict | None = None) -> str | None:
    key = normalise_key((env if env is not None else os.environ).get("COMPANY_KEY"))
    if key is not None and not KEY_RE.match(key):
        raise CompanyMismatch("COMPANY_KEY must be lowercase letters, digits and dashes (for example 'cosmetics').")
    return key


def read_database_company(db: Any) -> str | None:
    rows = db.table("settings").select("value").eq("key", SETTINGS_KEY).limit(1).execute().data or []
    if not rows:
        return None
    value = rows[0].get("value")
    if isinstance(value, dict):
        value = value.get("key")
    return normalise_key(value)


def database_is_empty(db: Any) -> bool:
    for table in ("competitors", "competitor_posts"):
        rows = db.table(table).select("*").limit(1).execute().data or []
        if rows:
            return False
    return True


def write_database_company(db: Any, key: str) -> None:
    db.table("settings").upsert(
        {"key": SETTINGS_KEY, "value": {"key": key}, "description": "Which company owns this database"},
        on_conflict="key",
    ).execute()


def check_company(db: Any, *, env: dict | None = None) -> str:
    """Return "disabled" | "ok" | "written". Raise CompanyMismatch when the run must stop."""
    expected = expected_company(env)
    if expected is None:
        return "disabled"
    found = read_database_company(db)
    if found == expected:
        return "ok"
    if found is not None:
        raise CompanyMismatch(
            f"This deployment is '{expected}' but its database belongs to '{found}'. "
            "Refusing to run: check the Supabase URL and keys in this environment."
        )
    if database_is_empty(db):
        write_database_company(db, expected)
        logger.info("Company key '%s' written to the new database.", expected)
        return "written"
    raise CompanyMismatch(
        f"This deployment is '{expected}' but its database has data and no company key. "
        f"If it really is '{expected}', run once: python -m db.company_init {expected} --apply"
    )


def check_company_sql(conn: Any, *, env: dict | None = None) -> str:
    """The same rule for the migration runner (a psycopg connection, no REST client).

    A database without the ``settings`` table is brand new: nothing to compare yet."""
    expected = expected_company(env)
    if expected is None:
        return "disabled"
    with conn.cursor() as cur:
        cur.execute("SELECT to_regclass('public.settings') IS NOT NULL")
        if not cur.fetchone()[0]:
            return "new"
        cur.execute("SELECT value FROM public.settings WHERE key = %s", (SETTINGS_KEY,))
        row = cur.fetchone()
    value = row[0] if row else None
    if isinstance(value, dict):
        value = value.get("key")
    found = normalise_key(value)
    if found == expected:
        return "ok"
    if found is not None:
        raise CompanyMismatch(f"Migration target belongs to '{found}', this environment is '{expected}'. Refusing.")
    return "unlabelled"


def enforce(db: Any = None, *, env: dict | None = None) -> str:
    """Startup hook for workers and scripts. An unreachable database never blocks startup
    (that would turn an outage into a second one); a definite mismatch always does."""
    try:
        if expected_company(env) is None:
            return "disabled"
        if db is None:
            from db.client import get_db

            db = get_db()
    except CompanyMismatch:
        raise
    except Exception:  # noqa: BLE001
        logger.warning("company guard could not reach the database; continuing", exc_info=True)
        return "unchecked"
    try:
        return check_company(db, env=env)
    except CompanyMismatch:
        raise
    except Exception:  # noqa: BLE001
        logger.warning("company guard could not read the database; continuing", exc_info=True)
        return "unchecked"
