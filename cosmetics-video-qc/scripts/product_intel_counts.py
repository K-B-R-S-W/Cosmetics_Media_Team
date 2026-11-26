"""Read-only Product Intel counts for the CHECKPOINT 9 report.

Prints counts before/after each step: matches by confidence and reason, pending
queue composition by reason and score bucket, snapshots by trust mode, epoch,
and tracked-URL counts per custom store. It writes nothing.

Usage:
    python scripts/product_intel_counts.py
"""

from __future__ import annotations

import json
import os
import sys
from pathlib import Path

BACKEND = Path(__file__).resolve().parents[1] / "backend"
sys.path.insert(0, str(BACKEND))

from dotenv import load_dotenv  # noqa: E402
import psycopg2  # noqa: E402

load_dotenv(BACKEND / ".env")

CUSTOM_STORES = ("watsans.lk", "beautyharbour.lk", "hibeauty.lk")


def _conn():
    dsn = os.getenv("SUPABASE_DB_URL") or os.getenv("DATABASE_URL")
    if not dsn:
        raise SystemExit("no SUPABASE_DB_URL / DATABASE_URL in backend/.env")
    conn = psycopg2.connect(dsn)
    conn.autocommit = True
    return conn


def _dicts(cur, query: str, params=None) -> list[dict]:
    cur.execute(query, params)
    columns = [column[0] for column in cur.description]
    return [dict(zip(columns, row)) for row in cur.fetchall()]


def collect(cur) -> dict:
    data: dict = {}
    data["matches_total"] = _dicts(
        cur, "select count(*)::int as n from public.product_intel_matches"
    )[0]["n"]
    data["matches_by_state"] = {
        row["state"]: row["n"]
        for row in _dicts(
            cur,
            "select state, count(*)::int as n from public.product_intel_matches "
            "group by state order by state",
        )
    }
    data["matches_by_confidence"] = {
        f"{row['state']}/{row['confidence']}": row["n"]
        for row in _dicts(
            cur,
            "select state, confidence, count(*)::int as n from public.product_intel_matches "
            "group by state, confidence order by state, confidence",
        )
    }
    data["pending_by_reason"] = {
        row["reason"]: row["n"]
        for row in _dicts(
            cur,
            "select reason, count(*)::int as n from public.product_intel_matches "
            "where state = 'pending' group by reason order by n desc",
        )
    }
    data["pending_by_bucket"] = {
        row["bucket"]: row["n"]
        for row in _dicts(
            cur,
            """
            select case
                     when (evidence->'name'->>'score') is null then 'unknown'
                     when (evidence->'name'->>'score')::numeric >= 0.86 then 'gte_0.86'
                     when (evidence->'name'->>'score')::numeric >= 0.75 then '0.75_0.86'
                     when (evidence->'name'->>'score')::numeric >= 0.55 then '0.55_0.75'
                     when (evidence->'name'->>'score')::numeric >= 0.40 then '0.40_0.55'
                     else 'lt_0.40'
                   end as bucket,
                   count(*)::int as n
            from public.product_intel_matches
            where state = 'pending'
            group by bucket order by bucket
            """,
        )
    }
    try:
        data["system_decisions"] = _dicts(
            cur,
            "select coalesce(system_rule, '(none)') as rule, decision, count(*)::int as n "
            "from public.product_intel_review_decisions "
            "where reviewer_kind = 'system' group by system_rule, decision order by system_rule, decision",
        )
    except Exception:  # noqa: BLE001 - 044 may not be applied yet
        cur.connection.rollback()
        data["system_decisions"] = "columns not present yet (migration 044 not applied)"
    data["decisions_total"] = _dicts(
        cur, "select count(*)::int as n from public.product_intel_review_decisions"
    )[0]["n"]
    data["snapshots"] = _dicts(
        cur,
        "select kind, trust_mode, data_version from public.product_intel_snapshots "
        "order by kind, trust_mode",
    )
    data["price_snapshots"] = _dicts(
        cur,
        "select trust_mode, data_version from public.product_intel_price_snapshots "
        "order by trust_mode",
    )
    epoch = _dicts(
        cur,
        "select epoch, reason, bumped_at from public.product_intel_data_epoch where id = 1",
    )
    data["data_epoch"] = epoch[0] if epoch else None
    data["tracked_urls"] = {
        row["domain"]: row["n"]
        for row in _dicts(
            cur,
            """
            select s.domain, count(distinct o.source_url)::int as n
            from public.product_intel_stores s
            join public.product_intel_matches m on m.store_id = s.id
            join public.product_intel_offers o on o.id = m.offer_id
            where m.state = 'accepted'
              and m.confidence in ('barcode_verified', 'confirmed')
              and o.source_url is not null
              and s.domain = any(%s)
            group by s.domain order by s.domain
            """,
            (list(CUSTOM_STORES),),
        )
    }
    data["tracked_urls_pending_included"] = {
        row["domain"]: row["n"]
        for row in _dicts(
            cur,
            """
            select s.domain, count(distinct o.source_url)::int as n
            from public.product_intel_stores s
            join public.product_intel_matches m on m.store_id = s.id
            join public.product_intel_offers o on o.id = m.offer_id
            where (m.state = 'accepted' and m.confidence in ('barcode_verified', 'confirmed'))
               or (m.state = 'pending' and m.confidence in
                     ('name_strong', 'manufacturer_code', 'barcode_verified'))
              and o.source_url is not null
              and s.domain = any(%s)
            group by s.domain order by s.domain
            """,
            (list(CUSTOM_STORES),),
        )
    }
    data["stores_with_verified"] = _dicts(
        cur,
        """
        select s.domain, count(*)::int as n
        from public.product_intel_matches m
        join public.product_intel_stores s on s.id = m.store_id
        where m.state = 'accepted' and m.confidence in ('barcode_verified', 'confirmed')
        group by s.domain order by n desc
        """,
    )
    return data


def main() -> int:
    conn = _conn()
    try:
        cur = conn.cursor()
        print(json.dumps(collect(cur), indent=2, default=str))
        return 0
    finally:
        conn.close()


if __name__ == "__main__":
    raise SystemExit(main())
