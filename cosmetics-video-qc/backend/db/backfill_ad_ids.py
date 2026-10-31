"""Plan/apply competitor-scoped ad identity updates. Dry-run by default."""
from __future__ import annotations

import argparse
import logging
from collections import defaultdict
from dataclasses import dataclass, field

from competitors.ad_fingerprint import FINGERPRINT_VERSION, derive_ad_archive_id, normalize_text
from db.client import get_db

logger = logging.getLogger("db.backfill_ad_ids")


@dataclass(frozen=True)
class Mapping:
    row_id: str
    competitor_name: str
    platform: str
    old_identity: str | None
    new_identity: str


@dataclass
class BackfillPlan:
    mappings: list[Mapping] = field(default_factory=list)
    collisions: dict[tuple[str, str], list[str]] = field(default_factory=dict)
    missing_competitor: list[str] = field(default_factory=list)
    unidentifiable: list[str] = field(default_factory=list)

    @property
    def safe_to_apply(self) -> bool:
        return not self.collisions and not self.missing_competitor and not self.unidentifiable


def plan_backfill(rows: list[dict]) -> BackfillPlan:
    """Return a fail-closed mapping for missing and legacy synthetic identities."""
    plan = BackfillPlan()
    identities: dict[tuple[str, str], list[str]] = defaultdict(list)
    for row in rows:
        row_id = str(row.get("id") or "")
        platform = normalize_text(row.get("platform"))
        old_identity = str(row.get("ad_archive_id") or "").strip() or None
        competitor = normalize_text(row.get("competitor_name"))
        if old_identity and not old_identity.startswith("derived_"):
            identities[(platform, old_identity)].append(row_id)
            continue
        if not competitor:
            plan.missing_competitor.append(row_id)
            continue
        identity = derive_ad_archive_id({**row, "ad_archive_id": None})
        if not identity:
            plan.unidentifiable.append(row_id)
            continue
        identities[(platform, identity)].append(row_id)
        if identity != old_identity:
            plan.mappings.append(Mapping(row_id, competitor, platform, old_identity, identity))

    plan.collisions = {key: ids for key, ids in identities.items() if len(ids) > 1}
    return plan


def apply_backfill(db, plan: BackfillPlan) -> int:
    """Apply the complete reviewed mapping in one PostgreSQL transaction via RPC."""
    payload = [
        {
            "row_id": mapping.row_id,
            "competitor_name": mapping.competitor_name,
            "platform": mapping.platform,
            "old_identity": mapping.old_identity,
            "new_identity": mapping.new_identity,
        }
        for mapping in plan.mappings
    ]
    applied = db.rpc(
        "apply_competitor_ad_identity_backfill",
        {"p_mappings": payload},
    ).execute().data
    if int(applied or 0) != len(plan.mappings):
        raise RuntimeError(f"atomic backfill count mismatch: expected={len(plan.mappings)} actual={applied}")
    return int(applied or 0)


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--apply", action="store_true", help="Apply the reviewed mapping")
    parser.add_argument(
        "--fingerprint-version",
        type=int,
        help=f"Required with --apply; must equal {FINGERPRINT_VERSION}",
    )
    args = parser.parse_args()
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(message)s")

    db = get_db()
    rows = db.table("competitor_ads").select("*").execute().data or []
    plan = plan_backfill(rows)
    logger.info(
        "fingerprint_version=%d planned=%d collision_groups=%d missing_competitor=%d "
        "unidentifiable=%d apply=%s",
        FINGERPRINT_VERSION,
        len(plan.mappings),
        len(plan.collisions),
        len(plan.missing_competitor),
        len(plan.unidentifiable),
        args.apply,
    )
    for key, ids in plan.collisions.items():
        logger.warning("collision platform=%s identity=%s row_ids=%s", key[0], key[1], ids)
    for mapping in plan.mappings:
        logger.info(
            "mapping row_id=%s competitor=%s platform=%s old=%s new=%s",
            mapping.row_id,
            mapping.competitor_name,
            mapping.platform,
            mapping.old_identity,
            mapping.new_identity,
        )
    if args.apply:
        if args.fingerprint_version != FINGERPRINT_VERSION:
            parser.error(f"--fingerprint-version must equal {FINGERPRINT_VERSION}")
        if not plan.safe_to_apply:
            logger.error("refusing apply: resolve every collision/missing identity first")
            return 2
        try:
            apply_backfill(db, plan)
        except Exception as exc:
            logger.error("atomic backfill failed; error_type=%s", type(exc).__name__)
            return 3
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
