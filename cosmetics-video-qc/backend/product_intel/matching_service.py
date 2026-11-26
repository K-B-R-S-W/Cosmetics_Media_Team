"""Persist match candidates and review decisions."""

from __future__ import annotations

import time
import uuid
from typing import Any, Iterable

from product_intel import repository as repo
from product_intel.matching import generate_candidates, reconcile_candidate
from product_intel.review import persist_decision


def _existing_map(existing: Iterable[dict[str, Any]]) -> dict[tuple[str, str, str], dict[str, Any]]:
    result = {}
    for row in existing:
        key = (
            str(row.get("own_variant_id") or ""),
            str(row.get("store_id") or ""),
            str(row.get("offer_id") or ""),
        )
        result[key] = row
    return result


def persist_candidates(
    candidates: Iterable[dict[str, Any]],
    *,
    scan_id: str,
    db: Any = None,
    existing_matches: Iterable[dict[str, Any]] | None = None,
    stop_check: Any = None,
) -> list[dict[str, Any]]:
    """Persist candidates with one prefetch and chunked upserts.

    ``existing_matches`` is the whole store's current match set (already read by
    the worker). When omitted it is read once here. Either way this avoids one
    SELECT per candidate.
    """
    candidate_list = list(candidates)
    if existing_matches is None:
        store_id = candidate_list[0].get("store_id") if candidate_list else None
        existing_matches = (
            repo.list_matches_for_store(str(store_id), db=db) if store_id else []
        )
    current = _existing_map(existing_matches)
    merged_rows = []
    for candidate in candidate_list:
        key = (
            str(candidate.get("own_variant_id") or ""),
            str(candidate.get("store_id") or ""),
            str(candidate.get("offer_id") or ""),
        )
        existing = current.get(key)
        if (
            existing
            and existing.get("evidence_hash") == candidate.get("evidence_hash")
            and str(existing.get("last_seen_scan_id") or "") == str(scan_id)
        ):
            # Nothing changed for this pair on this scan; a write would only cost
            # a round trip.
            continue
        merged = reconcile_candidate(existing, candidate)
        merged["last_seen_scan_id"] = scan_id
        if existing:
            merged["id"] = existing.get("id")
            merged["first_seen_scan_id"] = existing.get("first_seen_scan_id") or scan_id
        else:
            merged["first_seen_scan_id"] = scan_id
            merged.setdefault("id", str(uuid.uuid4()))
        merged_rows.append(merged)

    result = repo.upsert_matches_bulk(merged_rows, db=db, stop_check=stop_check)
    return result["rows"]


def build_and_persist(
    own_variants: Iterable[dict[str, Any]],
    offers: Iterable[dict[str, Any]],
    *,
    scan_id: str,
    db: Any = None,
    existing_matches: Iterable[dict[str, Any]] | None = None,
    stop_check: Any = None,
    timings: dict[str, float] | None = None,
) -> list[dict[str, Any]]:
    started = time.perf_counter()
    candidates = generate_candidates(own_variants, offers)
    if timings is not None:
        timings["matching_generate_sec"] = round(time.perf_counter() - started, 3)
    persist_started = time.perf_counter()
    saved = persist_candidates(
        candidates,
        scan_id=scan_id,
        db=db,
        existing_matches=existing_matches,
        stop_check=stop_check,
    )
    if timings is not None:
        timings["matches_persist_sec"] = round(time.perf_counter() - persist_started, 3)
    return saved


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
