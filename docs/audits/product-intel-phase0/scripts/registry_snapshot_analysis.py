"""Step A2.1 — registry snapshot analysis, plus the read-only DB cross-check.

The brief supplies a UI export snapshot (`cosmetics-competitors-2026-11-24.json`) and
lists quirks to verify. The snapshot file was NOT present in the workspace for this run,
so this script:

  * uses the snapshot when it exists, and records every quirk it was asked to verify;
  * otherwise falls back to a READ-ONLY database read, which is the stronger source, and
    labels clearly which source produced which number.

The own-store claim (cosmetics.lk is in the registry with is_own) is checked against the
read-only role. No row is inserted or changed.

Run:
    python scripts/registry_snapshot_analysis.py [--snapshot PATH]
"""

from __future__ import annotations

import argparse
import json
import os
import sys
from collections import defaultdict
from datetime import datetime, timezone
from pathlib import Path

AUDIT_ROOT = Path(__file__).resolve().parent.parent
REPO_ROOT = AUDIT_ROOT.parents[2]
BACKEND = REPO_ROOT / "cosmetics-video-qc" / "backend"
sys.path.insert(0, str(BACKEND))

from dotenv import load_dotenv  # noqa: E402

from competitors.domains import (  # noqa: E402
    normalize_domain,
    normalize_domains,
)

OWN_HOST = "cosmetics.lk"
DEFAULT_SNAPSHOT_NAMES = (
    "cosmetics-competitors-2026-11-24.json",
    "competitors.json",
)


def find_snapshot(explicit: str | None) -> Path | None:
    if explicit:
        candidate = Path(explicit)
        return candidate if candidate.exists() else None
    for name in DEFAULT_SNAPSHOT_NAMES:
        for root in (REPO_ROOT, AUDIT_ROOT, Path.cwd()):
            candidate = root / name
            if candidate.exists():
                return candidate
    return None


def connect_read_only():
    import psycopg2

    load_dotenv(BACKEND / ".env")
    dsn = os.getenv("SUPABASE_DB_URL") or os.getenv("DATABASE_URL")
    if not dsn:
        return None
    conn = psycopg2.connect(
        dsn,
        connect_timeout=30,
        options="-c default_transaction_read_only=on",
    )
    conn.set_session(readonly=True, autocommit=False)
    return conn


def read_db() -> dict:
    """Rows straight from the table, read-only. Returns {} when no DB access exists."""
    conn = connect_read_only()
    if conn is None:
        return {}
    try:
        cur = conn.cursor()
        cur.execute(
            """
            SELECT id::text, name, platform, handle, website_domain,
                   alternate_domains, is_active, is_own
            FROM public.competitors
            ORDER BY name, platform
            """
        )
        columns = [description[0] for description in cur.description]
        rows = [dict(zip(columns, row, strict=True)) for row in cur.fetchall()]
    finally:
        conn.rollback()
        conn.close()
    return {"source": "public.competitors (read-only transaction)", "rows": rows}


def flatten_snapshot(payload) -> list[dict]:
    """Reduce any plausible export shape to (name, domain, platform, handle) rows."""
    rows: list[dict] = []

    def absorb(entry: dict, default_name: str | None = None):
        if not isinstance(entry, dict):
            return
        name = str(entry.get("name") or default_name or "").strip()
        domain = entry.get("website_domain") or entry.get("domain")
        alternates = entry.get("alternate_domains") or entry.get("alternates") or []
        platforms = entry.get("platforms") if isinstance(entry.get("platforms"), dict) else None
        if platforms:
            for platform, handle in platforms.items():
                if handle:
                    rows.append({
                        "name": name, "platform": platform, "handle": handle,
                        "website_domain": domain, "alternate_domains": alternates,
                        "is_active": entry.get("is_active", entry.get("active", True)),
                        "is_own": entry.get("is_own", False),
                    })
            if not any(platforms.values()):
                rows.append({
                    "name": name, "platform": None, "handle": None,
                    "website_domain": domain, "alternate_domains": alternates,
                    "is_active": entry.get("is_active", entry.get("active", True)),
                    "is_own": entry.get("is_own", False),
                })
            return
        rows.append({
            "name": name,
            "platform": entry.get("platform"),
            "handle": entry.get("handle") or entry.get("profile_url"),
            "website_domain": domain,
            "alternate_domains": alternates,
            "is_active": entry.get("is_active", entry.get("active", True)),
            "is_own": entry.get("is_own", False),
            "row_ids": entry.get("row_ids"),
            "_key": entry.get("_key"),
        })

    if isinstance(payload, list):
        for entry in payload:
            absorb(entry)
    elif isinstance(payload, dict):
        for key, value in payload.items():
            if isinstance(value, list):
                for entry in value:
                    absorb(entry, default_name=None if key.islower() else key)
            elif isinstance(value, dict):
                absorb(value, key)
    return rows


def group_domains(rows: list[dict]) -> dict:
    by_domain: dict[str, list[dict]] = defaultdict(list)
    no_domain = []
    for row in rows:
        domain = normalize_domain(row.get("website_domain"))
        if domain:
            by_domain[domain].append(row)
        else:
            no_domain.append({"name": row.get("name"), "raw": row.get("website_domain")})

    domains = []
    for domain in sorted(by_domain):
        brand_rows = by_domain[domain]
        alternates: set[str] = set()
        for row in brand_rows:
            for alt in normalize_domains(row.get("alternate_domains")):
                if alt != domain:
                    alternates.add(alt)
        domains.append({
            "domain": domain,
            "rows": len(brand_rows),
            "brands": sorted({str(r.get("name") or "") for r in brand_rows}),
            "alternate_domains": sorted(alternates),
            "inactive_rows": sum(1 for r in brand_rows if not r.get("is_active", True)),
            "has_is_own": any(bool(r.get("is_own")) for r in brand_rows),
        })
    return {"domains": domains, "rows_without_domain": no_domain}


def verify_quirks(rows: list[dict]) -> dict:
    """Each quirk the brief asked to verify, checked against the rows we actually have."""
    by_name = {str(row.get("name") or "").lower(): row for row in rows}

    name_domain_mismatch = []
    for row in rows:
        name = str(row.get("name") or "").strip().lower()
        domain = normalize_domain(row.get("website_domain"))
        if not name or not domain:
            continue
        # A brand name that looks like a domain but does not match its own domain.
        if ("." in name and name != domain
                and not name.startswith(domain) and domain not in name):
            name_domain_mismatch.append({"name": row.get("name"), "domain": domain})

    key_quirk = [
        {
            "name": row.get("name"),
            "_key": row.get("_key"),
            "row_ids": row.get("row_ids"),
            "key_in_row_ids": (
                row.get("_key") in (row.get("row_ids") or [])
                if row.get("_key") and row.get("row_ids") else None
            ),
        }
        for row in rows
        if row.get("_key") or row.get("row_ids")
    ]

    subdomains = sorted({
        normalize_domain(row.get("website_domain")) or ""
        for row in rows
        if (normalize_domain(row.get("website_domain")) or "").count(".") >= 2
    })

    return {
        "name_domain_mismatches": name_domain_mismatch,
        "key_not_in_row_ids": [
            entry for entry in key_quirk if entry.get("key_in_row_ids") is False
        ],
        "subdomain_targets": subdomains,
        "janet_present": "janet" in by_name,
        "spa_ceylon_present": "spa ceylon" in by_name,
    }


def own_store_check(rows: list[dict]) -> dict:
    matches = [
        row for row in rows
        if normalize_domain(row.get("website_domain")) == OWN_HOST
    ]
    return {
        "own_host": OWN_HOST,
        "present": bool(matches),
        "row_count": len(matches),
        "all_is_own": bool(matches) and all(bool(row.get("is_own")) for row in matches),
        "rows": [
            {
                "platform": row.get("platform"),
                "is_active": row.get("is_active"),
                "is_own": row.get("is_own"),
            }
            for row in matches
        ],
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Registry snapshot analysis")
    parser.add_argument("--snapshot", default=None, help="path to the UI export snapshot")
    parser.add_argument(
        "--out", default=str(AUDIT_ROOT / "data" / "registry_snapshot_analysis.json")
    )
    args = parser.parse_args(argv)

    snapshot_path = find_snapshot(args.snapshot)
    db = read_db()

    output: dict = {
        "read_at": datetime.now(timezone.utc).isoformat(),
        "notes": [],
        "snapshot": None,
        "database": None,
    }

    if snapshot_path is None:
        output["notes"].append(
            "The UI export snapshot (cosmetics-competitors-2026-11-24.json) was NOT "
            "present in the workspace, so the quirk checks that need it (row_ids vs "
            "_key) could not be run. The read-only database read is used instead and is "
            "the stronger source; the brief's '57 rows / 16 domains' is reported as an "
            "unverified snapshot figure."
        )
    else:
        payload = json.loads(snapshot_path.read_text(encoding="utf-8"))
        rows = flatten_snapshot(payload)
        grouped = group_domains(rows)
        output["snapshot"] = {
            "path": str(snapshot_path),
            "label": "UI export snapshot, NOT a live database read (excludes own brands)",
            "row_count": len(rows),
            "distinct_domains": len(grouped["domains"]),
            "domains": grouped["domains"],
            "quirks": verify_quirks(rows),
            "own_store": own_store_check(rows),
        }

    if db.get("rows"):
        rows = db["rows"]
        grouped = group_domains(rows)
        output["database"] = {
            "source": db["source"],
            "row_count": len(rows),
            "distinct_brands": len({str(row.get("name") or "") for row in rows}),
            "distinct_domains": len(grouped["domains"]),
            "domains": grouped["domains"],
            "rows_without_domain": grouped["rows_without_domain"],
            "quirks": verify_quirks(rows),
            "own_store": own_store_check(rows),
        }
    else:
        output["notes"].append(
            "No read-only database access was available (SUPABASE_DB_URL unset or "
            "unreachable). The own-store claim therefore rests on the brief's statement."
        )

    destination = Path(args.out)
    destination.parent.mkdir(parents=True, exist_ok=True)
    destination.write_text(json.dumps(output, indent=2, ensure_ascii=False, default=list), encoding="utf-8")

    for note in output["notes"]:
        print(f"NOTE: {note}\n")

    if output["snapshot"]:
        snap = output["snapshot"]
        print(f"snapshot : {snap['row_count']} rows, {snap['distinct_domains']} distinct domains")
        print(f"own store present: {snap['own_store']['present']} "
              f"all_is_own={snap['own_store']['all_is_own']}")
        quirks = snap["quirks"]
        print(f"  key not in row_ids : {len(quirks['key_not_in_row_ids'])}")
        print(f"  name/domain mismatch: {len(quirks['name_domain_mismatches'])}")
        print()

    if output["database"]:
        row = output["database"]
        print(f"database : {row['row_count']} rows, {row['distinct_brands']} brands, "
              f"{row['distinct_domains']} distinct domains")
        own = row["own_store"]
        print(f"  cosmetics.lk present={own['present']} rows={own['row_count']} "
              f"all_is_own={own['all_is_own']}")
        for entry in own["rows"]:
            print(f"    {entry}")
        quirks = row["quirks"]
        print(f"  name/domain mismatches: {len(quirks['name_domain_mismatches'])}")
        for entry in quirks["name_domain_mismatches"][:10]:
            print(f"    {entry['name']!r} vs {entry['domain']}")
        print(f"  subdomain targets     : {quirks['subdomain_targets']}")
    else:
        print("database : not available")

    print(f"\nwrote {destination}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
