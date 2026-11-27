"""Persist match candidates and apply the automatic review rules."""

from __future__ import annotations

import time
import uuid
from typing import Any, Iterable

from product_intel import repository as repo
from product_intel.auto_rules import apply_rules, candidate_counts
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


def apply_auto_rules_to_rows(
    rows: Iterable[dict[str, Any]],
    *,
    own_variants_by_id: dict[str, dict[str, Any]],
    offers_by_id: dict[str, dict[str, Any]],
) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    """Run the rules over a batch of match rows.

    Returns ``(rows, system_decisions)``. ``rows`` are the merged rows to write;
    ``system_decisions`` are the audit records to insert for the ones a rule
    decided. Ambiguity counts come from the same batch, so one rule pass sees a
    consistent view of every candidate at or above the threshold.
    """
    row_list = list(rows)
    counts = candidate_counts(row_list)
    decisions: list[dict[str, Any]] = []
    for row in row_list:
        own_variant = own_variants_by_id.get(str(row.get("own_variant_id") or "")) or {}
        offer = offers_by_id.get(str(row.get("offer_id") or "")) or {}
        outcome = apply_rules(
            row,
            own_variant=own_variant,
            offer=offer,
            store_candidates=counts,
        )
        if outcome.action in ("accept", "reject"):
            row["state"] = outcome.state
            if outcome.confidence:
                row["confidence"] = outcome.confidence
            if outcome.reason and outcome.action == "accept":
                row["reason"] = "barcode" if outcome.confidence == "barcode_verified" else "strong_name"
            if outcome.action == "reject":
                row["reason"] = "barcode_conflict"
            row["review_note"] = outcome.note
            row["system_rule"] = outcome.rule
            # reviewed_by stays NULL: it is a person's user id and this is a rule.
            row.pop("reviewed_by", None)
            decisions.append(
                {
                    "match_id": row.get("id"),
                    "decision": "reject" if outcome.action == "reject" else "confirm",
                    "previous_state": "pending",
                    "evidence_snapshot": row.get("evidence") or {},
                    "reviewer_id": None,
                    "reviewer_kind": "system",
                    "system_rule": outcome.rule,
                    "note": outcome.note,
                }
            )
    return row_list, decisions


def persist_candidates(
    candidates: Iterable[dict[str, Any]],
    *,
    scan_id: str,
    db: Any = None,
    existing_matches: Iterable[dict[str, Any]] | None = None,
    stop_check: Any = None,
    own_variants_by_id: dict[str, dict[str, Any]] | None = None,
    offers_by_id: dict[str, dict[str, Any]] | None = None,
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

    if own_variants_by_id is not None and offers_by_id is not None:
        merged_rows, system_decisions = apply_auto_rules_to_rows(
            merged_rows,
            own_variants_by_id=own_variants_by_id,
            offers_by_id=offers_by_id,
        )
        if system_decisions:
            # Audit first, then the match. A crash between the two leaves an
            # audit row for a row that is still pending: the audit over-claims
            # and the next run re-decides and writes again, which is harmless.
            # The reverse order leaves a decided match with no audit, which is
            # silent and unauditable, and is exactly what happened once.
            repo.record_review_decisions_bulk(system_decisions, db=db)
            result = repo.upsert_matches_bulk(merged_rows, db=db, stop_check=stop_check)
            return result["rows"]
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
    cpu_started = time.process_time()
    own_list = list(own_variants)
    offer_list = list(offers)
    candidates = generate_candidates(own_list, offer_list)
    if timings is not None:
        timings["matching_generate_sec"] = round(time.perf_counter() - started, 3)
        timings["matching_generate_cpu_sec"] = round(time.process_time() - cpu_started, 3)
    persist_started = time.perf_counter()
    persist_cpu_started = time.process_time()
    saved = persist_candidates(
        candidates,
        scan_id=scan_id,
        db=db,
        existing_matches=existing_matches,
        stop_check=stop_check,
        own_variants_by_id={str(row.get("id") or ""): row for row in own_list},
        offers_by_id={str(row.get("id") or ""): row for row in offer_list},
    )
    if timings is not None:
        timings["matches_persist_sec"] = round(time.perf_counter() - persist_started, 3)
        timings["matches_persist_cpu_sec"] = round(time.process_time() - persist_cpu_started, 3)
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
