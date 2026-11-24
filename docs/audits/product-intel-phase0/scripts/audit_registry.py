"""Step B1 — read the competitor registry, read-only, and group it by website domain.

Phase 0 is a read-only audit: this script opens ONE connection with
``default_transaction_read_only=on`` and ``set_session(readonly=True)``, then runs
SELECTs only. It never inserts, updates, deletes or writes to Supabase.

What it answers for the Product Intel design:
  * which distinct normalised ``website_domain`` values are real scan targets;
  * how many ``competitors`` rows each domain owns (the table is keyed by
    platform + handle, so one brand owns several rows);
  * which rows are inactive, which carry ``alternate_domains``;
  * whether a ``cosmetics.lk`` row exists and whether it is flagged ``is_own``.

The domain normalisation is imported from the application itself
(``competitors.domains.normalize_domain``) rather than re-implemented, so the audit
measures the same rule Phase 1 would use.

Run:
    python scripts/audit_registry.py [--out data/registry_snapshot.json]

No token is read, printed or written.
"""

from __future__ import annotations

import argparse
import json
import os
import sys
from collections import defaultdict
from pathlib import Path

BACKEND = Path(__file__).resolve().parents[4] / "cosmetics-video-qc" / "backend"
sys.path.insert(0, str(BACKEND))

from dotenv import load_dotenv  # noqa: E402

from competitors.domains import normalize_domain, normalize_domains  # noqa: E402

OWN_HOST = "cosmetics.lk"


def connect_read_only():
    """A genuinely read-only psycopg2 connection, or a clear refusal."""
    import psycopg2

    load_dotenv(BACKEND / ".env")
    dsn = os.getenv("SUPABASE_DB_URL") or os.getenv("DATABASE_URL")
    if not dsn:
        raise SystemExit(
            "No read-only DB access: SUPABASE_DB_URL/DATABASE_URL are unset. "
            "Phase 0 does not guess; it records this as a finding."
        )
    conn = psycopg2.connect(
        dsn,
        connect_timeout=30,
        # Belt and braces: the option makes the server refuse writes even if a
        # future edit forgets set_session(), and set_session() refuses them locally.
        options="-c default_transaction_read_only=on",
    )
    conn.set_session(readonly=True, autocommit=False)
    return conn


def fetch_rows(conn) -> list[dict]:
    """Every competitor row, read-only. No write, no DDL, no temp table."""
    cur = conn.cursor()
    cur.execute(
        """
        SELECT id::text, name, platform, handle, profile_url,
               website_domain, alternate_domains, is_active, is_own
        FROM public.competitors
        ORDER BY name, platform
        """
    )
    columns = [description[0] for description in cur.description]
    return [dict(zip(columns, row, strict=True)) for row in cur.fetchall()]


def _column_presence(conn) -> dict[str, bool]:
    """Which optional columns this database actually has (schema drift check)."""
    cur = conn.cursor()
    cur.execute(
        """
        SELECT column_name
        FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'competitors'
        """
    )
    present = {row[0] for row in cur.fetchall()}
    return {name: name in present for name in ("is_own", "website_domain", "alternate_domains")}


def group_by_domain(rows: list[dict]) -> dict:
    """Group rows by normalised website domain and summarise the scan targets."""
    by_domain: dict[str, list[dict]] = defaultdict(list)
    no_domain: list[dict] = []
    rejected: list[dict] = []

    for row in rows:
        raw = row.get("website_domain")
        domain = normalize_domain(raw)
        if domain:
            by_domain[domain].append(row)
        elif raw:
            # A value that is present but not a usable domain (social link, junk).
            rejected.append({"name": row.get("name"), "raw": raw})
        else:
            no_domain.append(
                {"name": row.get("name"), "platform": row.get("platform")}
            )

    domains = []
    for domain in sorted(by_domain):
        brand_rows = by_domain[domain]
        brands = sorted({str(r.get("name") or "") for r in brand_rows})
        alternates: set[str] = set()
        for row in brand_rows:
            for alt in normalize_domains(row.get("alternate_domains")):
                if alt != domain:
                    alternates.add(alt)
        domains.append(
            {
                "domain": domain,
                "rows": len(brand_rows),
                "brands": brands,
                "platforms": sorted({str(r.get("platform") or "") for r in brand_rows}),
                "inactive_rows": sum(1 for r in brand_rows if not r.get("is_active", True)),
                "active_rows": sum(1 for r in brand_rows if r.get("is_active", True)),
                "alternate_domains": sorted(alternates),
                "has_is_own": any(bool(r.get("is_own")) for r in brand_rows),
            }
        )

    return {
        "domains": domains,
        "distinct_domain_count": len(domains),
        "rows_without_domain": no_domain,
        "rows_with_unusable_domain": rejected,
    }


def own_store_finding(rows: list[dict]) -> dict:
    """Is there a cosmetics.lk row, and is it flagged is_own?"""
    matches = []
    for row in rows:
        domain = normalize_domain(row.get("website_domain"))
        if domain == OWN_HOST:
            matches.append(
                {
                    "name": row.get("name"),
                    "platform": row.get("platform"),
                    "website_domain": row.get("website_domain"),
                    "is_active": row.get("is_active"),
                    "is_own": row.get("is_own"),
                }
            )
    return {
        "own_host": OWN_HOST,
        "row_count": len(matches),
        "rows": matches,
        "exists": bool(matches),
        "has_is_own_true": any(bool(m.get("is_own")) for m in matches),
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Step B1 registry audit (read-only)")
    parser.add_argument(
        "--out",
        default=str(Path(__file__).resolve().parent.parent / "data" / "registry_snapshot.json"),
        help="where to write the JSON snapshot (default: data/registry_snapshot.json)",
    )
    args = parser.parse_args(argv)

    conn = connect_read_only()
    try:
        columns = _column_presence(conn)
        rows = fetch_rows(conn)
    finally:
        conn.rollback()
        conn.close()

    grouped = group_by_domain(rows)
    own = own_store_finding(rows)

    snapshot = {
        "source": "public.competitors (read-only transaction)",
        "read_only": True,
        "columns_present": columns,
        "total_rows": len(rows),
        "distinct_brands": len({str(r.get("name") or "") for r in rows}),
        "distinct_domains": grouped["distinct_domain_count"],
        "own_store": own,
        "domains": grouped["domains"],
        "rows_without_domain": grouped["rows_without_domain"],
        "rows_with_unusable_domain": grouped["rows_with_unusable_domain"],
    }

    out_path = Path(args.out)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(snapshot, indent=2, ensure_ascii=False), encoding="utf-8")

    print(f"rows={snapshot['total_rows']} brands={snapshot['distinct_brands']} "
          f"distinct_domains={snapshot['distinct_domains']}")
    print(f"cosmetics.lk row exists={own['exists']} is_own={own['has_is_own_true']}")
    print(f"rows without a domain: {len(snapshot['rows_without_domain'])}")
    print(f"rows with an unusable domain: {len(snapshot['rows_with_unusable_domain'])}")
    print(f"wrote {out_path}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
