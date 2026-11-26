"""Matching rules from spec section 5.

Priority: valid GTIN, then manufacturer code, then brand + normalised name +
size + variant/colour. Price is never used. Hard rules are enforced before any
score: different valid barcodes, brands, sizes or variants never auto-match.

There is a single matching mode: only verified data counts.
  accepted  - barcode-verified, confirmed by a rule, or manually confirmed
  pending   - candidate awaiting a person or a rule
  rejected  - reviewer or a rule said no
  sibling   - reviewer said different size/variant
"""

from __future__ import annotations

import hashlib
import json
import re
from typing import Any, Iterable

from product_intel.normalise import (
    brand_key,
    condition_flags,
    forms_conflict,
    parse_sizes,
    size_matches,
    title_features,
    valid_gtin,
)

STRICT = "strict"

STRONG = 0.75
MEDIUM = 0.55
WEAK = 0.40

# Rule 3 threshold (spec section B). A name score at or above this may be
# confirmed automatically when every other condition holds.
RULE_SCORE = 0.86

CONFIDENCE_BARCODE_VERIFIED = "barcode_verified"
CONFIDENCE_BARCODE_CONFLICT = "barcode_conflict"
CONFIDENCE_NAME_STRONG = "name_strong"

# Only these confidence values count as a verified match.
ACCEPTED_CONFIDENCE = {CONFIDENCE_BARCODE_VERIFIED, "confirmed"}


def _title(row: dict[str, Any]) -> str:
    return str(row.get("title") or row.get("product_title") or "")


def _brand(row: dict[str, Any]) -> str:
    return brand_key(row.get("brand_key") or row.get("brand_raw") or row.get("vendor"))


def _gtin(row: dict[str, Any]) -> str | None:
    return valid_gtin(row.get("gtin") or row.get("barcode"))


def _features(row: dict[str, Any]) -> dict[str, Any]:
    return title_features(_title(row), row.get("brand_raw") or row.get("brand_key") or "")


def _tokens(row: dict[str, Any]) -> set[str]:
    return set(_features(row).get("tokens") or [])


def _sizes(row: dict[str, Any]) -> list[dict[str, Any]]:
    sizes = row.get("sizes")
    if isinstance(sizes, list) and sizes:
        return sizes
    if row.get("size_value") is not None and row.get("size_unit"):
        return [
            {
                "unit": row.get("size_unit"),
                "value": float(row.get("size_value")),
                "text": row.get("size_text") or "",
            }
        ]
    return parse_sizes(_title(row))


def _variant_features(row: dict[str, Any]) -> tuple[set[str], set[str]]:
    parts = []
    if row.get("variant_text"):
        parts.append(str(row["variant_text"]))
    options = row.get("options")
    if isinstance(options, dict):
        parts.extend(str(value) for value in options.values() if value)
    text = " ".join(parts)
    if not text:
        return set(), set()
    text = re.sub(
        r"\b\d+(?:[.,]\d+)?\s*(?:ml|l|g|kg|oz|pcs?|pieces?|patches|sheets|tablets|capsules|count|ct)\b",
        " ",
        text,
        flags=re.I,
    )
    features = title_features(text)
    return set(features["tokens"]), set(features["numbers"])


def _variant_conflict(ours: dict[str, Any], theirs: dict[str, Any]) -> bool:
    our_tokens, our_numbers = _variant_features(ours)
    their_tokens, their_numbers = _variant_features(theirs)
    if not our_tokens or not their_tokens:
        return False
    if our_numbers and their_numbers and our_numbers != their_numbers:
        return True
    union = our_tokens | their_tokens
    if not union:
        return False
    return len(our_tokens & their_tokens) / len(union) < 0.34


def _bundle_conflict(ours: dict[str, Any], theirs: dict[str, Any]) -> bool:
    return ("bundle" in condition_flags(_title(ours))) != (
        "bundle" in condition_flags(_title(theirs))
    )


def _numbers_state(ours: dict[str, Any], theirs: dict[str, Any]) -> str:
    our_numbers = set(_features(ours).get("numbers") or [])
    their_numbers = set(_features(theirs).get("numbers") or [])
    if not our_numbers and not their_numbers:
        return "none"
    if our_numbers and their_numbers:
        return "equal" if our_numbers == their_numbers else "differ"
    return "one_sided"


def _name_score(ours: dict[str, Any], theirs: dict[str, Any]) -> float:
    left = _tokens(ours)
    right = _tokens(theirs)
    if not left or not right:
        return 0.0
    return round(2 * len(left & right) / (len(left) + len(right)), 4)


def size_agreement(ours: dict[str, Any], theirs: dict[str, Any]) -> bool | None:
    """Exact size agreement for the automatic rules: True only on an exact match.

    ``size_matches`` returns True when any parsed pair is within 1.5%. The rules
    require a stricter, unambiguous agreement, so an ambiguous multi-size side
    (two different sizes on one product) is not an agreement here.
    """
    our_sizes = _sizes(ours)
    their_sizes = _sizes(theirs)
    if not our_sizes or not their_sizes:
        return None
    agreements = 0
    for left in our_sizes:
        for right in their_sizes:
            if left.get("unit") != right.get("unit"):
                continue
            left_value = float(left.get("value") or 0)
            right_value = float(right.get("value") or 0)
            if left_value > 0 and right_value > 0 and abs(left_value - right_value) <= 0.015 * max(
                left_value, right_value
            ):
                agreements += 1
    if agreements == 0:
        return False
    if len(our_sizes) > 1 or len(their_sizes) > 1:
        return None
    return True


def form_conflict_for(ours: dict[str, Any], theirs: dict[str, Any]) -> bool:
    return forms_conflict(_title(ours), _title(theirs))


def edition_relation(ours: dict[str, Any], theirs: dict[str, Any]) -> str:
    our_edition = str(ours.get("country_edition") or "").strip().lower()
    their_edition = str(theirs.get("country_edition") or "").strip().lower()
    if not our_edition and not their_edition:
        return "not_stated"
    if our_edition and their_edition:
        return "same" if our_edition == their_edition else "mismatch"
    return "unverified"


def _evidence(
    ours: dict[str, Any],
    theirs: dict[str, Any],
    *,
    edition: str,
    size_state: bool | None,
    score: float,
    number_state: str,
    form_conflict: bool = False,
) -> dict[str, Any]:
    our_gtin = _gtin(ours)
    their_gtin = _gtin(theirs)
    return {
        "barcode": {
            "ours": our_gtin,
            "theirs": their_gtin,
            "ours_valid": bool(our_gtin),
            "theirs_valid": bool(their_gtin),
        },
        "manufacturer_code": {
            "ours": ours.get("manufacturer_code") or None,
            "theirs": theirs.get("manufacturer_code") or None,
        },
        "brand": {
            "ours": _brand(ours) or None,
            "theirs": _brand(theirs) or None,
        },
        "name": {
            "ours": _title(ours),
            "theirs": _title(theirs),
            "tokens_ours": sorted(_tokens(ours)),
            "tokens_theirs": sorted(_tokens(theirs)),
            "score": score,
        },
        "size": {
            "ours": _sizes(ours),
            "theirs": _sizes(theirs),
            "match": size_state,
        },
        "variant": {
            "ours": ours.get("variant_text") or None,
            "theirs": theirs.get("variant_text") or None,
        },
        "edition": {
            "ours": ours.get("country_edition") or None,
            "theirs": theirs.get("country_edition") or None,
            "relation": edition,
        },
        "numbers": number_state,
        "form_conflict": form_conflict,
    }


def evidence_hash(evidence: dict[str, Any]) -> str:
    payload = json.dumps(evidence, sort_keys=True, separators=(",", ":"), default=str)
    return hashlib.sha256(payload.encode("utf-8")).hexdigest()


def accepts_match(match: dict[str, Any]) -> bool:
    """Does this persisted match count as verified?

    Only an accepted row with a verified confidence counts. A pending or
    name-based row never contributes, whatever its score; a person or an
    automatic rule has to accept it first.
    """
    state = str(match.get("state") or "")
    confidence = str(match.get("confidence") or "")
    return state == "accepted" and confidence in ACCEPTED_CONFIDENCE


def build_candidate(ours: dict[str, Any], theirs: dict[str, Any]) -> dict[str, Any] | None:
    """Build one match candidate (state is mode-independent)."""
    our_brand = _brand(ours)
    their_brand = _brand(theirs)
    if our_brand and their_brand and our_brand != their_brand:
        return None
    if _bundle_conflict(ours, theirs):
        return None
    if _variant_conflict(ours, theirs):
        return None

    edition = edition_relation(ours, theirs)
    if edition == "mismatch":
        return None

    form_conflict = forms_conflict(_title(ours), _title(theirs))

    our_gtin = _gtin(ours)
    their_gtin = _gtin(theirs)
    size_state = size_matches(_sizes(ours), _sizes(theirs))
    score = _name_score(ours, theirs)
    number_state = _numbers_state(ours, theirs)
    evidence = _evidence(
        ours,
        theirs,
        edition=edition,
        size_state=size_state,
        score=score,
        number_state=number_state,
        form_conflict=form_conflict,
    )
    digest = evidence_hash(evidence)
    base = {
        "own_variant_id": ours.get("id"),
        "store_id": theirs.get("store_id"),
        "offer_id": theirs.get("id"),
        "evidence": evidence,
        "evidence_hash": digest,
        "confidence": None,
        "state": "pending",
        "reason": None,
    }

    if our_gtin and their_gtin:
        if our_gtin != their_gtin:
            # Only a pair that would otherwise have been a plausible match is a
            # barcode conflict. Two unrelated products that merely share a brand
            # are not a review candidate, and flagging them floods the queue
            # combinatorially (152k pairs in the first run).
            plausible = score >= MEDIUM and size_state is not False
            if not plausible:
                return None
            return {
                **base,
                "confidence": "barcode_conflict",
                "state": "pending",
                "reason": "barcode_conflict",
            }
        if size_state is False:
            return {
                **base,
                "confidence": "barcode_verified",
                "state": "pending",
                "reason": "size_ambiguous",
            }
        if edition == "unverified":
            return {
                **base,
                "confidence": "barcode_verified",
                "state": "pending",
                "reason": "edition_unverified",
            }
        return {
            **base,
            "confidence": "barcode_verified",
            "state": "accepted",
            "reason": "barcode",
        }

    our_code = str(ours.get("manufacturer_code") or "").strip()
    their_code = str(theirs.get("manufacturer_code") or "").strip()
    if our_code and their_code and our_code.lower() == their_code.lower():
        return {
            **base,
            "confidence": "manufacturer_code",
            "state": "pending",
            "reason": "edition_unverified" if edition == "unverified" else "manufacturer_code",
        }

    if score < WEAK:
        return None

    if size_state is False:
        confidence = "name_medium" if score >= MEDIUM else "name_weak"
        return {
            **base,
            "confidence": confidence,
            "state": "pending",
            "reason": "size_ambiguous",
        }

    if size_state is None:
        confidence = "name_medium" if score >= MEDIUM else "name_weak"
        return {
            **base,
            "confidence": confidence,
            "state": "pending",
            "reason": "medium_name" if confidence == "name_medium" else "weak_name",
        }

    if number_state in ("differ", "one_sided"):
        confidence = "name_medium" if score >= MEDIUM else "name_weak"
        return {
            **base,
            "confidence": confidence,
            "state": "pending",
            "reason": "medium_name" if confidence == "name_medium" else "weak_name",
        }

    if score >= STRONG and not form_conflict:
        return {
            **base,
            "confidence": "name_strong",
            "state": "pending",
            "reason": "edition_unverified" if edition == "unverified" else "strong_name",
        }
    if score >= MEDIUM or form_conflict:
        confidence = "name_medium" if score >= MEDIUM else "name_weak"
        return {
            **base,
            "confidence": confidence,
            "state": "pending",
            "reason": "edition_unverified" if edition == "unverified" else "medium_name",
        }
    return {
        **base,
        "confidence": "name_weak",
        "state": "pending",
        "reason": "edition_unverified" if edition == "unverified" else "weak_name",
    }


def candidate_key(candidate: dict[str, Any]) -> tuple[str, str, str]:
    return (
        str(candidate.get("own_variant_id") or ""),
        str(candidate.get("store_id") or ""),
        str(candidate.get("offer_id") or ""),
    )


def generate_candidates(
    own_variants: Iterable[dict[str, Any]],
    offers: Iterable[dict[str, Any]],
) -> list[dict[str, Any]]:
    """Generate candidates with brand/GTIN blocking, never price-based."""
    own_list = [row for row in own_variants if row.get("id")]
    offer_list = [row for row in offers if row.get("id") and row.get("store_id")]
    by_gtin: dict[str, list[dict]] = {}
    by_code: dict[str, list[dict]] = {}
    by_brand: dict[str, list[dict]] = {}
    unbranded: list[dict] = []
    for offer in offer_list:
        gtin = _gtin(offer)
        if gtin:
            by_gtin.setdefault(gtin, []).append(offer)
        code = str(offer.get("manufacturer_code") or "").strip().lower()
        if code:
            by_code.setdefault(code, []).append(offer)
        brand = _brand(offer)
        if brand:
            by_brand.setdefault(brand, []).append(offer)
        else:
            unbranded.append(offer)

    results: list[dict[str, Any]] = []
    seen: set[tuple[str, str, str]] = set()
    for ours in own_list:
        candidates: list[dict] = []
        gtin = _gtin(ours)
        if gtin:
            candidates.extend(by_gtin.get(gtin, []))
        code = str(ours.get("manufacturer_code") or "").strip().lower()
        if code:
            candidates.extend(by_code.get(code, []))
        brand = _brand(ours)
        if brand:
            candidates.extend(by_brand.get(brand, []))
            candidates.extend(unbranded)
        else:
            candidates.extend(offer_list)
        for theirs in candidates:
            candidate = build_candidate(ours, theirs)
            if candidate is None:
                continue
            key = candidate_key(candidate)
            if key in seen:
                continue
            seen.add(key)
            results.append(candidate)
    return results


def reconcile_candidate(
    existing: dict[str, Any] | None,
    new: dict[str, Any],
) -> dict[str, Any]:
    """Keep a review decision unless the evidence materially changed."""
    if existing is None:
        return new
    merged = dict(new)
    merged["first_seen_scan_id"] = existing.get("first_seen_scan_id")
    if existing.get("evidence_hash") == new.get("evidence_hash"):
        for key in ("state", "reason", "confidence", "reviewed_by", "reviewed_at", "review_note"):
            if existing.get(key) is not None:
                merged[key] = existing.get(key)
        merged["id"] = existing.get("id")
        return merged
    if str(existing.get("state") or "") in ("accepted", "rejected", "sibling"):
        merged["state"] = "pending"
        merged["reason"] = "re_review"
        merged["confidence"] = existing.get("confidence") or new.get("confidence")
        merged["reviewed_by"] = existing.get("reviewed_by")
        merged["reviewed_at"] = existing.get("reviewed_at")
        merged["review_note"] = existing.get("review_note")
        return merged
    merged["id"] = existing.get("id")
    return merged
