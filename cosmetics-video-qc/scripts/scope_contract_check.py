"""P31 read-only contract: own + competitors = all, and own is exactly Cosmetics.lk."""
import os
import sys
from collections import Counter

BACKEND = os.path.join(os.path.dirname(__file__), "..", "backend")
sys.path.insert(0, BACKEND)
from dotenv import load_dotenv  # noqa: E402
load_dotenv(os.path.join(BACKEND, ".env"))
from db.init_db import _connect, _direct_dsn  # noqa: E402


def main() -> int:
    conn = _connect(_direct_dsn())
    cur = conn.cursor()
    cur.execute("select name from public.competitors where is_own = true")
    own = {str(row[0]).strip().lower() for row in cur.fetchall()}
    cur.execute("select competitor_name, platform from public.competitor_posts")
    rows = cur.fetchall()
    ours = [r for r in rows if str(r[0]).strip().lower() in own]
    others = [r for r in rows if str(r[0]).strip().lower() not in own]
    print("own_names", sorted(own))
    print("own", len(ours), "competitors", len(others), "all", len(rows), "sum_ok", len(ours) + len(others) == len(rows))
    print("own_by_platform", Counter(r[1] for r in ours))
    print("competitors_by_platform", Counter(r[1] for r in others))
    print("own_names_in_posts", sorted({r[0] for r in ours}))
    print("own_leak_in_competitors", sorted({r[0] for r in others if str(r[0]).strip().lower() in own}))
    conn.close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
