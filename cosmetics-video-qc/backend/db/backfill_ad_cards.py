"""Backfill the stored Meta ad rows from their own raw_json (P4.1 A2, no Apify call).

A1 stored the complete actor item but read the wrong key names, so ``start_date``,
``end_date``, ``ad_text``, ``cta_text``, ``ad_format`` and ``publisher_platforms``
are NULL/defaulted and the Ad Intelligence cards say "No ad text captured",
"Captured Recent" and "Format: Image". This re-normalises each stored item with the
fixed normaliser and updates the row and its snapshots in place.

* ids never change: the row is updated by its primary key and the recomputed
  ``ad_archive_id`` must equal the stored one, otherwise the row is skipped;
* idempotent: a second run finds nothing to change;
* ``--dry-run`` (default) prints the before/after counts only.

Usage:
  python -m db.backfill_ad_cards                 # dry run
  python -m db.backfill_ad_cards --apply
"""

from __future__ import annotations

import argparse
import json
import logging
from typing import Any

from competitors.apify_client import _normalize_meta_ad
from db.client import get_db

logger = logging.getLogger("db.backfill_ad_cards")

CARD_COLUMNS = (
    "ad_text",
    "ad_format",
    "cta_text",
    "publisher_platforms",
    "start_date",
    "end_date",
    "is_active",
    "reach_estimate",
    "spend_range",
    "creative_urls",
    "ad_detail_url",
    "metrics",
)


def _filled(value: Any) -> bool:
    return value not in (None, "", [], {})


def counts(rows: list[dict]) -> dict:
    """How many rows have each card field filled (the before/after numbers)."""
    return {
        "rows": len(rows),
        "start_date": sum(1 for row in rows if _filled(row.get("start_date"))),
        "ad_text": sum(1 for row in rows if _filled(row.get("ad_text"))),
        "publisher_platforms": sum(1 for row in rows if _filled(row.get("publisher_platforms"))),
        "cta_text": sum(1 for row in rows if _filled(row.get("cta_text"))),
        "ad_format": sum(1 for row in rows if _filled(row.get("ad_format"))),
    }


def plan_row(row: dict) -> dict | None:
    """The column values the fixed normaliser derives from the stored raw_json."""
    raw = row.get("raw_json")
    if not isinstance(raw, dict) or not raw:
        return None
    normalized = _normalize_meta_ad(
        raw,
        str(row.get("competitor_name") or ""),
        country=row.get("country_captured"),
    )
    if str(normalized.get("ad_archive_id") or "") != str(row.get("ad_archive_id") or ""):
        logger.warning(
            "Skipping ad %s: the recomputed id does not match (ids never change)",
            row.get("ad_archive_id"),
        )
        return None
    update = {column: normalized.get(column) for column in CARD_COLUMNS}
    update["raw_json"] = raw
    return update


def _changed(row: dict, update: dict) -> dict:
    return {
        column: value
        for column, value in update.items()
        if row.get(column) != value
    }


def backfill(*, apply: bool = False, db=None) -> dict:
    db = db or get_db()
    rows = (
        db.table("competitor_ads")
        .select("id,competitor_name,platform,ad_archive_id,country_captured,raw_json," + ",".join(CARD_COLUMNS))
        .eq("platform", "meta")
        .execute()
        .data
        or []
    )
    before = counts(rows)
    planned = []
    for row in rows:
        update = plan_row(row)
        if not update:
            continue
        delta = _changed(row, update)
        if delta:
            planned.append((row, delta))

    print(f"[BACKFILL] meta ads={before['rows']}")
    print(f"[BACKFILL] before: {json.dumps(before, sort_keys=True)}")

    snapshots = 0
    if apply:
        for row, delta in planned:
            db.table("competitor_ads").update(delta).eq("id", row["id"]).execute()
            if "metrics" in delta:
                db.table("competitor_ad_snapshots").update(
                    {"metrics": delta["metrics"]}
                ).eq("ad_id", row["id"]).execute()
                snapshots += 1
        rows = (
            db.table("competitor_ads")
            .select("id,ad_text,ad_format,cta_text,publisher_platforms,start_date,end_date,is_active")
            .eq("platform", "meta")
            .execute()
            .data
            or []
        )
    after_rows = []
    deltas_by_id = {row["id"]: delta for row, delta in planned}
    for row in rows:
        after_rows.append({**row, **deltas_by_id.get(row["id"], {})})
    after = counts(after_rows)
    print(f"[BACKFILL] {'after' if apply else 'after (planned)'}: {json.dumps(after, sort_keys=True)}")
    print(f"[BACKFILL] rows to update={len(planned)} snapshots refreshed={snapshots} apply={apply}")
    return {"before": before, "after": after, "updated": len(planned), "snapshots": snapshots}


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(prog="python -m db.backfill_ad_cards")
    parser.add_argument("--apply", action="store_true", help="write the update (default is a dry run)")
    args = parser.parse_args(argv)
    result = backfill(apply=args.apply)
    return 0 if result else 1


if __name__ == "__main__":
    raise SystemExit(main())
