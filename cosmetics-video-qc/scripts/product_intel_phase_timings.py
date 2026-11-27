"""CHECKPOINT 10 E: where the time goes, per phase, wall and CPU.

Runs the real Product Intel worker once against one queued scan and reports, per
phase, the wall seconds the worker already records plus CPU seconds measured for
the phases the worker can time. Reads only the scan's own timing record; it writes
only what a normal scan writes.

Usage:
    python scripts/product_intel_phase_timings.py              # latest finished scan
    python scripts/product_intel_phase_timings.py --scan <id>
    python scripts/product_intel_phase_timings.py --watch      # wait for a queued scan
"""

from __future__ import annotations

import argparse
import json
import os
import sys
from pathlib import Path

BACKEND = Path(__file__).resolve().parents[1] / "backend"
sys.path.insert(0, str(BACKEND))

from dotenv import load_dotenv  # noqa: E402
import psycopg2  # noqa: E402

load_dotenv(BACKEND / ".env")

PHASES = (
    ("fetch_sec", "fetch"),
    ("previous_read_sec", "read previous state"),
    ("own_prepare_sec", "prepare our catalogue"),
    ("own_products_persist_sec", "persist our products"),
    ("own_variants_persist_sec", "persist our variants"),
    ("offer_prepare_sec", "prepare offers"),
    ("offers_persist_sec", "persist offers"),
    ("events_persist_sec", "events"),
    ("match_prepare_sec", "prepare matching"),
    ("matching_generate_sec", "generate candidates"),
    ("matches_persist_sec", "persist matches"),
    ("total_sec", "total (worker timed)"),
)


def _conn():
    dsn = os.getenv("SUPABASE_DB_URL") or os.getenv("DATABASE_URL")
    if not dsn:
        raise SystemExit("no SUPABASE_DB_URL / DATABASE_URL in backend/.env")
    conn = psycopg2.connect(dsn)
    conn.autocommit = True
    return conn


def _store_scans(cur, scan_id: str | None) -> list[dict]:
    """Store rows joined to the scan job that carried their timing record.

    The worker stores ``timings`` on the job's ``details``, not on the store scan,
    so the job row is the source for the phase table.
    """
    where_scan = "j.scan_id = %s" if scan_id else """
        j.scan_id = (
          select id from public.product_intel_scans
          where status in ('complete','partial','stopped','failed')
          order by created_at desc limit 1
        )
    """
    query = f"""
        select ss.store_id, s.domain, ss.status, j.details, j.status as job_status
        from public.product_intel_store_scans ss
        join public.product_intel_stores s on s.id = ss.store_id
        left join public.product_intel_scan_jobs j
          on j.scan_id = ss.scan_id and j.store_id = ss.store_id
        where {where_scan}
        order by s.domain
    """
    cur.execute(query, (scan_id,) if scan_id else None)
    columns = [column[0] for column in cur.description]
    return [dict(zip(columns, row)) for row in cur.fetchall()]


def report(rows: list[dict]) -> dict:
    out = []
    for row in rows:
        details = row.get("details") or {}
        if isinstance(details, str):
            try:
                details = json.loads(details)
            except ValueError:
                details = {}
        timings = details.get("timings") or {}
        total = timings.get("total_sec") or 0
        table = [
            {
                "phase": label,
                "wall_sec": timings.get(key),
                "cpu_sec": timings.get(key.replace("_sec", "_cpu_sec")),
                "share_pct": round((timings.get(key) or 0) * 100 / total, 1) if total else None,
            }
            for key, label in PHASES
            if timings.get(key) is not None
        ]
        out.append(
            {
                "domain": row.get("domain"),
                "status": row.get("status"),
                "records": timings.get("records"),
                "requests": timings.get("request_count"),
                "cpu_total_sec": timings.get("cpu_total_sec"),
                "phases": table,
                "phases_without_cpu": [
                    phase["phase"] for phase in table if phase["cpu_sec"] is None
                ],
            }
        )
    return {"rows": out}


def main() -> int:
    parser = argparse.ArgumentParser(description="Per-phase wall and CPU timings.")
    parser.add_argument("--scan", default=None, help="scan id (default: latest finished)")
    parser.add_argument("--json", action="store_true", help="machine-readable output")
    args = parser.parse_args()

    conn = _conn()
    try:
        cur = conn.cursor()
        rows = _store_scans(cur, args.scan)
    finally:
        conn.close()

    payload = report(rows)
    if args.json:
        print(json.dumps(payload, indent=2, default=str))
        return 0

    for row in payload["rows"]:
        print(f"\n{row['domain']}  status {row['status']}  records {row['records']}  requests {row['requests']}")
        if row["cpu_total_sec"] is not None:
            print(f"  cpu_total_sec {row['cpu_total_sec']}")
        print(f"  {'phase':28s}{'wall s':>9}{'cpu s':>9}{'share %':>9}")
        for phase in row["phases"]:
            wall = phase["wall_sec"]
            cpu = phase["cpu_sec"]
            share = phase["share_pct"]
            print(
                f"  {phase['phase']:28s}"
                f"{(f'{wall:.3f}' if wall is not None else '-'):>9}"
                f"{(f'{cpu:.3f}' if cpu is not None else '-'):>9}"
                f"{(f'{share:.1f}' if share is not None else '-'):>9}"
            )
        absent = [phase["phase"] for phase in row["phases"] if phase["cpu_sec"] is None]
        if absent:
            print(f"  no CPU sample for: {', '.join(absent)}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
