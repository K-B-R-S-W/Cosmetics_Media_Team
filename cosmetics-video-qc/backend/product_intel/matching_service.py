"""Persist match candidates and apply the automatic review rules."""

from __future__ import annotations

import time
import uuid
from datetime import datetime, timezone
from typing import Any, Iterable

from product_intel import repository as repo
from product_intel.auto_rules import apply_rules, candidate_counts
from product_intel.matching import (
    evidence_hash,
    generate_candidates,
    reconcile_candidate,
    with_edition_evidence,
)
from product_intel.review import persist_decision


def now_iso() -> str:
    """The timestamp the schema expects: an aware UTC ISO string."""
    return datetime.now(timezone.utc).isoformat()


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


def _stale_pending_rows(
    current: dict[tuple[str, str, str], dict[str, Any]],
    touched: set[tuple[str, str, str]],
    existing: Iterable[dict[str, Any]] | None,
) -> list[dict[str, Any]]:
    """Pending rows whose pair this scan did not produce.

    The offer is still current (it was read from the store during this scan) but
    the final model no longer generates a candidate for the pair, which means it
    is a below-threshold or hard-conflict pair. Reject it with the reason the
    generator would have given, so the queue never keeps a row the rules cannot
    settle. A person's decision and an undone decision are left alone.
    """
    rows = []
    for key, row in current.items():
        if key in touched:
            continue
        if str(row.get("state") or "") != "pending":
            continue
        if row.get("reviewed_by") or row.get("system_undone_at"):
            continue
        evidence = row.get("evidence") or {}
        score = (evidence.get("name") or {}).get("score")
        try:
            score_value = float(score)
        except (TypeError, ValueError):
            score_value = None
        rows.append(
            {
                **row,
                "state": "rejected",
                "reason": "weak_name" if (score_value is not None and score_value < 0.86) else "strong_name",
                "decision_detail": "below_threshold" if (score_value is not None and score_value < 0.86) else "no_longer_candidate",
                "system_rule": "stale_candidate",
                "review_note": (
                    "system:rule:stale_candidate: the final model no longer generates this pair"
                ),
            }
        )
    return rows


def _rule_universe(
    current: dict[tuple[str, str, str], dict[str, Any]],
    merged: Iterable[dict[str, Any]],
    existing: Iterable[dict[str, Any]] | None,
) -> list[dict[str, Any]]:
    """Every row in the store after this scan, for ambiguity counting."""
    universe = dict(current)
    for row in merged:
        key = (
            str(row.get("own_variant_id") or ""),
            str(row.get("store_id") or ""),
            str(row.get("offer_id") or ""),
        )
        universe[key] = row
    return list(universe.values())


def apply_auto_rules_to_rows(
    rows: Iterable[dict[str, Any]],
    *,
    own_variants_by_id: dict[str, dict[str, Any]],
    offers_by_id: dict[str, dict[str, Any]],
    universe: Iterable[dict[str, Any]] | None = None,
) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    """Run the rules over a batch of match rows.

    Returns ``(rows, system_decisions)``. ``rows`` are the merged rows to write;
    ``system_decisions`` are the audit records to insert for the ones a rule
    decided.

    ``universe`` is every row in the store after this scan (unchanged rows
    included). Ambiguity must be judged against all of them: counting only the
    rows that changed would confirm an offer that still maps to a second own
    variant the scan did not touch.
    """
    row_list = list(rows)
    counts = candidate_counts(
        list(universe) if universe is not None else row_list,
        own_variants_by_id,
    )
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
            previous_state = str(row.get("state") or "pending")
            row["state"] = outcome.state
            if outcome.confidence:
                row["confidence"] = outcome.confidence
            if outcome.reason:
                row["reason"] = outcome.reason
            if outcome.detail:
                row["decision_detail"] = outcome.detail
            row["review_note"] = outcome.note
            row["system_rule"] = outcome.rule
            if outcome.rule == "edition_match_different_barcode":
                barcode = (row.get("evidence") or {}).get("barcode") or {}
                row["evidence"] = with_edition_evidence(
                    row.get("evidence") or {},
                    own_barcode=str(barcode.get("ours") or ""),
                    their_barcode=str(barcode.get("theirs") or ""),
                    edition=str(own_variant.get("country_edition") or ""),
                )
                row["evidence_hash"] = evidence_hash(row["evidence"])
            # reviewed_by stays NULL: it is a person's user id and this is a rule.
            row.pop("reviewed_by", None)
            decisions.append(
                {
                    "match_id": row.get("id"),
                    "decision": "reject" if outcome.action == "reject" else "confirm",
                    "previous_state": previous_state,
                    "evidence_snapshot": row.get("evidence") or {},
                    "reviewer_id": None,
                    "reviewer_kind": "system",
                    "system_rule": outcome.rule,
                    "note": outcome.note,
                }
            )
        elif outcome.action == "pending" and outcome.detail:
            # A rule can leave a row explicitly waiting for a person; the detail
            # is what the queue shows, and nothing is decided or audited.
            row["decision_detail"] = outcome.detail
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
    current_ids = {str(row.get("id")) for row in current.values() if row.get("id")}
    merged_rows = []
    touched_keys = set()
    for candidate in candidate_list:
        key = (
            str(candidate.get("own_variant_id") or ""),
            str(candidate.get("store_id") or ""),
            str(candidate.get("offer_id") or ""),
        )
        touched_keys.add(key)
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
            # CHECKPOINT 15: `product_intel_matches.created_at` is NOT NULL and has no
            # database default, and the candidate builder never sets it. Every NEW
            # match therefore failed with
            #   23502  null value in column "created_at" of relation
            #          "product_intel_matches" violates not-null constraint
            # which is why watsans.lk read 2,591 records and still failed after 59
            # minutes. Existing rows keep their original stamp.
            merged["created_at"] = now_iso()
        # CHECKPOINT 15: `updated_at` is NOT NULL too, with no database default, and
        # the candidate builder does not set it either. It failed with the identical
        # 23502 as created_at on blushme.lk, one store later. Every written row gets
        # it, existing OR new, because this write is by definition an update.
        merged["updated_at"] = now_iso()
        merged_rows.append(merged)

    # Retire rows the final model would no longer create. A below-threshold or
    # hard-conflict pair that already exists is rejected by the rules (A.4/A.7);
    # a row whose pair is gone from this scan's candidate set is a product that
    # disappeared from the store, which a re-scan must not leave pending forever.
    stale = _stale_pending_rows(current, touched_keys, existing_matches)
    if stale:
        merged_rows.extend(stale)

    if own_variants_by_id is not None and offers_by_id is not None:
        # Ambiguity is a property of the whole store, not of the rows that
        # happened to change, so the rule pass sees every current candidate.
        universe = _rule_universe(current, merged_rows, existing_matches)
        merged_rows, system_decisions = apply_auto_rules_to_rows(
            merged_rows,
            own_variants_by_id=own_variants_by_id,
            offers_by_id=offers_by_id,
            universe=universe,
        )
        if system_decisions:
            # CHECKPOINT 15: the FK and the audit invariant are BOTH satisfied by
            # writing in two phases.
            #
            # `product_intel_review_decisions.match_id` is a foreign key to
            # `product_intel_matches.id`, and a NEW match has no row yet, so an audit
            # written first fails with 23503 — which is what broke seven stores in the
            # full scan.
            #
            # But writing the decided match first would reintroduce the older bug this
            # order was chosen to prevent: a decided match with no audit.
            #
            # So:
            #   phase 1  create the missing rows in PENDING state (satisfies the FK)
            #   phase 2  write the audit rows
            #   phase 3  write the decided rows
            #
            # A crash after 1 leaves pending rows with no audit: the next run
            # re-decides them, which is fine. A crash after 2 leaves an audit over a
            # still-pending row: the next run re-decides and writes both again, which
            # is the harmless direction. A decided row therefore NEVER exists without
            # its audit.
            new_rows = [
                # A genuinely pending row: only the identity, the evidence and the
                # timestamps, with every decision field cleared. Copying the decided
                # row and changing only `state` would leave `system_rule` and
                # `confidence` set on a "pending" row, which is exactly the ambiguous
                # state this phase exists to avoid.
                {
                    "id": row.get("id"),
                    "own_variant_id": row.get("own_variant_id"),
                    "store_id": row.get("store_id"),
                    "offer_id": row.get("offer_id"),
                    "state": "pending",
                    "confidence": "name_weak",
                    # `reason` is NOT NULL and has a CHECK over its allowed values, so a
                    # pending row must still state a real one. "weak_name" is the weakest
                    # allowed tier: nothing has been decided yet.
                    "reason": "weak_name",
                    "system_rule": None,
                    "decision_detail": None,
                    "reviewed_by": None,
                    "reviewed_at": None,
                    "review_note": None,
                    "evidence": row.get("evidence"),
                    "evidence_hash": row.get("evidence_hash"),
                    "first_seen_scan_id": row.get("first_seen_scan_id"),
                    "last_seen_scan_id": row.get("last_seen_scan_id"),
                    "created_at": row.get("created_at") or now_iso(),
                    "updated_at": row.get("updated_at") or now_iso(),
                }
                for row in merged_rows
                if str(row.get("id")) not in current_ids
            ]
            if new_rows:
                repo.upsert_matches_bulk(new_rows, db=db, stop_check=stop_check)
            repo.record_review_decisions_bulk(system_decisions, db=db)
            result = repo.upsert_matches_bulk(merged_rows, db=db, stop_check=stop_check)
            return result["rows"]
    result = repo.upsert_matches_bulk(merged_rows, db=db, stop_check=stop_check)
    return result["rows"]


def changed_offers(
    scanned_offers: Iterable[dict[str, Any]],
    *,
    previous_input_hash: dict[tuple[str, str, str], str] | None = None,
    stored_offers: Iterable[dict[str, Any]] | None = None,
) -> list[dict[str, Any]]:
    """The offers whose MATCHING INPUTS differ from the previous scan.

    An offer is "changed" when it is new (no previous hash) or its
    ``offer_input_hash`` differs from the previous one. An unchanged offer cannot
    generate a different candidate against any own variant, so skipping it is what
    makes a tracked run proportional to what changed instead of to the store's
    whole catalogue.

    ``previous_input_hash`` must be captured BEFORE the scan upserts its new
    values, which is why the worker builds it from the previously stored rows.
    ``stored_offers`` is the fallback for a caller that only has rows.
    """
    from product_intel.matching import offer_input_hash

    baseline = previous_input_hash
    if baseline is None:
        baseline = {}
        for row in stored_offers or []:
            key = _offer_identity(row)
            if key:
                baseline[key] = offer_input_hash(row)

    changed = []
    for offer in scanned_offers:
        key = _offer_identity(offer)
        previous = baseline.get(key)
        if previous is None or previous != offer_input_hash(offer):
            changed.append(offer)
    return changed


def _offer_identity(row: dict[str, Any]) -> tuple[str, str, str]:
    """The natural key of an offer row, matching the upsert's conflict target.

    Returned as a TUPLE so it compares equal to the key the worker builds for
    ``previous_input_hash``. Returning a joined string here silently made every
    offer look new (string vs tuple never match), which turned the incremental
    path into a full re-match.
    """
    return (
        str(row.get("store_id") or ""),
        str(row.get("external_product_id") or ""),
        str(row.get("variant_key") or ""),
    )


def build_and_persist(
    own_variants: Iterable[dict[str, Any]],
    offers: Iterable[dict[str, Any]],
    *,
    scan_id: str,
    db: Any = None,
    existing_matches: Iterable[dict[str, Any]] | None = None,
    stop_check: Any = None,
    timings: dict[str, float] | None = None,
    incremental: bool = False,
    previous_input_hash: dict[tuple[str, str, str], str] | None = None,
    stored_offers_for_hash: Iterable[dict[str, Any]] | None = None,
) -> list[dict[str, Any]]:
    """Generate and persist candidates for a store.

    ``incremental=True`` implements INCREMENTAL_MATCHING.md: only offers whose
    MATCHING INPUTS changed (or that are new this scan) generate candidates. An
    unchanged offer cannot produce a different candidate against any own variant,
    so skipping it is sound.

    The one real risk the design note names is rule-3 uniqueness: if only changed
    offers are generated, the per-offer count would miss unchanged candidates and
    a genuinely ambiguous pair could be confirmed. That is handled INSIDE
    ``persist_candidates``, which builds its counts from the stored match set
    (``_rule_universe``) rather than from the batch being written, so the rule
    sees every candidate whether or not it was regenerated.
    """
    started = time.perf_counter()
    cpu_started = time.process_time()
    own_list = list(own_variants)
    offer_list = list(offers)
    to_match = offer_list
    if incremental:
        to_match = changed_offers(
            offer_list,
            previous_input_hash=previous_input_hash,
            stored_offers=stored_offers_for_hash,
        )
        if timings is not None:
            timings["matching_incremental_skipped"] = len(offer_list) - len(to_match)
    candidates = generate_candidates(own_list, to_match)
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
