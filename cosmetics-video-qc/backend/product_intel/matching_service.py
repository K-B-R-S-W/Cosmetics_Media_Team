"""Persist match candidates and review decisions."""

from __future__ import annotations

from typing import Any, Iterable

from product_intel import repository as repo
from product_intel.matching import generate_candidates, reconcile_candidate
from product_intel.review import persist_decision


def persist_candidates(
    candidates: Iterable[dict[str, Any]],
    *,
    scan_id: str,
    db: Any = None,
) -> list[dict[str, Any]]:
    saved = []
    for candidate in candidates:
        existing = repo.get_match_by_key(
            str(candidate.get("own_variant_id")),
            str(candidate.get("store_id")),
            str(candidate.get("offer_id")),
            db=db,
        )
        merged = reconcile_candidate(existing, candidate)
        merged["last_seen_scan_id"] = scan_id
        if existing:
            merged["id"] = existing.get("id")
            merged["first_seen_scan_id"] = existing.get("first_seen_scan_id") or scan_id
        else:
            merged["first_seen_scan_id"] = scan_id
        saved.append(repo.upsert_match(merged, db=db))
    return saved


def build_and_persist(
    own_variants: Iterable[dict[str, Any]],
    offers: Iterable[dict[str, Any]],
    *,
    scan_id: str,
    db: Any = None,
) -> list[dict[str, Any]]:
    return persist_candidates(
        generate_candidates(own_variants, offers),
        scan_id=scan_id,
        db=db,
    )


def apply_review(
    match_id: str,
    decision: str,
    *,
    reviewer_id: str,
    note: str | None = None,
    previous_state: str | None = None,
    db: Any = None,
) -> dict[str, Any]:
    match = repo.get_match(match_id, db=db)
    if match is None:
        raise ValueError("match not found")
    return persist_decision(
        match,
        decision,
        reviewer_id=reviewer_id,
        note=note,
        previous_state=previous_state,
        db=db,
    )
