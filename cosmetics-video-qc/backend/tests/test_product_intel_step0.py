"""CHECKPOINT 11B Step 0: the matching improvements, with the owner's examples."""

from __future__ import annotations

import pytest

from product_intel.auto_rules import (
    RULE_EDITION_TIE,
    RULE_EXACT_NAME,
    RULE_SIZE_NOT_STATED,
    apply_rules,
    candidate_counts,
)
from product_intel.matching import (
    accepts_match,
    edition_family_key,
    exact_name_match,
    generate_candidates,
    size_agreement,
    size_state_pair,
    unit_type_conflict,
)
from product_intel.normalise import canonical_name, strip_edition


def _row(prefix, title, *, size=None, unit=None, brand="cerave", **extra):
    row = {
        "id": f"{prefix}-1",
        "title": title,
        "brand_key": brand,
        "brand_raw": brand.upper(),
        "size_value": size,
        "size_unit": unit,
        "size_text": f"{size}{unit}" if size else None,
    }
    row.update(extra)
    return row


def _own(title, **extra):
    return _row("own", title, **extra)


def _offer(title, store="s1", **extra):
    row = _row("offer", title, **extra)
    row["store_id"] = store
    return row


# --- 0.5a the two reviewed examples -----------------------------------------


def test_reviewed_example_france_suffix_scores_full_and_has_no_conflict():
    ours = _own("Cerave Hydrating Cleanser For Normal to Dry Skin 88ml - France", size=88, unit="ml")
    theirs = _offer("Cerave Hydrating Cleanser For Normal To Dry Skin 88ml", size=88, unit="ml")
    assert exact_name_match(ours, theirs) is True
    assert strip_edition(ours["title"]) == "Cerave Hydrating Cleanser For Normal to Dry Skin 88ml"


def test_reviewed_example_usa_suffix_scores_full_and_has_no_conflict():
    ours = _own("Cerave AM Facial Moisturizing Lotion SPF 30 89ml - USA", size=89, unit="ml")
    theirs = _offer("CeraVe AM Facial Moisturizing Lotion SPF 30 89ml", size=89, unit="ml")
    assert exact_name_match(ours, theirs) is True
    assert strip_edition(ours["title"]) == "Cerave AM Facial Moisturizing Lotion SPF 30 89ml"


def test_the_strip_list_removes_edition_shapes_not_product_words():
    cases = {
        "Cerave Cream 50ml - France": "Cerave Cream 50ml",
        "Cerave Cream 50ml (Korea)": "Cerave Cream 50ml",
        "Cerave Cream 50ml [USA]": "Cerave Cream 50ml",
        "Cerave Cream 50ml Made in Korea": "Cerave Cream 50ml",
        "Cerave Cream 50ml UK version": "Cerave Cream 50ml",
        "Cerave Cream 50ml Korea": "Cerave Cream 50ml",
        "Cerave Cream 50ml | Japan": "Cerave Cream 50ml",
        "Cerave Cream 50ml, Germany": "Cerave Cream 50ml",
        "Cerave Cream 50ml France import": "Cerave Cream 50ml",
    }
    for raw, expected in cases.items():
        assert strip_edition(raw) == expected, raw


def test_a_real_product_name_is_never_stripped():
    kept = [
        "Beauty of Joseon Korean Red Ginseng Serum 30ml",
        "Kokuryu Japanese Rice Bran Cleanser 100g",
        "French Clay Purifying Mask 100g",
        "Moroccan Argan Oil Shampoo 385ml",
    ]
    for raw in kept:
        assert strip_edition(raw) == raw, raw


def test_and_ampersand_hyphen_accents_and_word_order_are_normalised():
    left = canonical_name("CeraVe SA Smoothing Cleanser & Hydrating Toner 200ml")
    right = canonical_name("CERAVE hydrating toner and sa smoothing cleanser 200 ML")
    assert left == right

    assert canonical_name("CeraVe Creme 50g") == canonical_name("Cerave Crème 50g")


# --- 0.6a rule 1: different unit types --------------------------------------


def test_same_name_with_a_mass_against_a_volume_is_a_hard_conflict():
    ours = _own("Cerave Moisturizing Cream 50ml", size=50, unit="ml")
    theirs = _offer("CeraVe Moisturizing Cream 453g", size=453, unit="g")
    assert unit_type_conflict(ours, theirs) is True
    assert generate_candidates([ours], [theirs]) == []


def test_same_family_units_convert_and_do_not_conflict():
    ours = _own("Cerave Cream 1l", size=1, unit="l")
    theirs = _offer("Cerave Cream 1000ml", size=1000, unit="ml")
    assert unit_type_conflict(ours, theirs) is False


def test_unit_type_conflict_rule_rejects_far_apart_sizes_and_passes_label_noise():
    """D2/D3 superseded the old blanket unit-type rejection.

    The owner's unit-label rule (approved at CHECKPOINT 11B-3) treats a g/ml
    difference as one bottle labelled two ways when the numbers agree, and only a
    NUMBER difference beyond 10% is a real conflict. This test asserts the
    approved behaviour, not the legacy one.
    """
    # Same number, same name: label noise, so it matches.
    same_number_ours = _own("Cosrx Cleanser 150ml", size=150, unit="ml", id="own-1")
    same_number_theirs = _offer("Cosrx Cleanser 150g", size=150, unit="g")
    match = {
        "id": "m1",
        "own_variant_id": "own-1",
        "store_id": "s1",
        "offer_id": "offer-1",
        "state": "pending",
        "confidence": "name_strong",
        "evidence": {"name": {"score": 1.0}, "barcode": {}, "numbers": "none"},
    }
    outcome = apply_rules(
        match, own_variant=same_number_ours, offer=same_number_theirs, store_candidates={}
    )
    assert outcome.action != "reject"

    # Numbers far apart with the same name: a different product, rejected.
    far_ours = _own("Cosrx Cleanser 150ml", size=150, unit="ml", id="own-1")
    far_theirs = _offer("Cosrx Cleanser 453g", size=453, unit="g")
    far_outcome = apply_rules(
        match, own_variant=far_ours, offer=far_theirs, store_candidates={}
    )
    assert far_outcome.action == "reject"
    assert far_outcome.detail in ("size_conflict", "unit_type_conflict")


# --- 0.6a rule 2: our size stated, theirs not stated ------------------------


def test_identical_name_with_an_unsized_offer_confirms_when_one_own_variant_has_the_name():
    ours = _own("Cosrx Low PH Good Morning Gel Cleanser 150ml", size=150, unit="ml", id="own-1")
    theirs = _offer("COSRX Low pH Good Morning Gel Cleanser")
    assert size_state_pair(ours, theirs) == "ours_only"
    match = {
        "id": "m1",
        "own_variant_id": "own-1",
        "store_id": "s1",
        "offer_id": "offer-1",
        "state": "pending",
        "confidence": "name_strong",
        "evidence": {"name": {"score": 1.0}, "barcode": {}, "numbers": "none"},
    }
    counts = candidate_counts([match], {"own-1": ours})
    outcome = apply_rules(match, own_variant=ours, offer=theirs, store_candidates=counts)
    assert outcome.action == "accept"
    assert outcome.detail == "size_not_stated_name_match"
    assert outcome.rule == RULE_SIZE_NOT_STATED


def test_an_unsized_offer_stays_pending_when_the_name_has_several_own_sizes():
    small = _own("Cosrx Cleanser 150ml", size=150, unit="ml", id="own-small")
    large = _own("Cosrx Cleanser 300ml", size=300, unit="ml", id="own-large")
    theirs = _offer("COSRX Cleanser")

    for variant in (small, large):
        match = {
            "id": f"m-{variant['id']}",
            "own_variant_id": variant["id"],
            "store_id": "s1",
            "offer_id": "offer-1",
            "state": "pending",
            "confidence": "name_strong",
            "evidence": {"name": {"score": 1.0}, "barcode": {}, "numbers": "none"},
        }
        counts = candidate_counts([match], {small["id"]: small, large["id"]: large})
        outcome = apply_rules(
            match, own_variant=variant, offer=theirs, store_candidates=counts
        )
        assert outcome.action in ("pending", "none"), outcome.as_dict()
        assert outcome.detail == "size_unknown"


def test_a_missing_size_below_an_identical_name_stays_pending():
    """0.6a rule 3: the 100% gate is strict; a weaker name keeps the old path."""
    ours = _own("Cosrx Low PH Good Morning Gel Cleanser 150ml", size=150, unit="ml", id="own-1")
    theirs = _offer("Cosrx Morning Gel Cleanser")
    match = {
        "id": "m1",
        "own_variant_id": "own-1",
        "store_id": "s1",
        "offer_id": "offer-1",
        "state": "pending",
        "confidence": "name_strong",
        "evidence": {"name": {"score": 0.7}, "barcode": {}, "numbers": "none"},
    }
    counts = candidate_counts([match], {"own-1": ours})
    outcome = apply_rules(match, own_variant=ours, offer=theirs, store_candidates=counts)
    assert outcome.detail == "size_unknown"


# --- 0.6 exact name confirms regardless of the fuzzy score ------------------


def test_an_identical_name_confirms_below_the_fuzzy_threshold():
    """The fuzzy score is not consulted when the names are identical and the size
    agrees: the 0.86 threshold is only for the fuzzy path."""
    ours = _own("CeraVe Moisturising Cream 454g", size=454, unit="g", id="own-1")
    theirs = _offer("CeraVe Moisturising Cream 454g", size=454, unit="g")
    match = {
        "id": "m1",
        "own_variant_id": "own-1",
        "store_id": "s1",
        "offer_id": "offer-1",
        "state": "pending",
        "confidence": "name_strong",
        # A deliberately low score, which the exact rule must ignore.
        "evidence": {"name": {"score": 0.60}, "barcode": {}, "numbers": "none"},
    }
    counts = candidate_counts([match], {"own-1": ours})
    outcome = apply_rules(match, own_variant=ours, offer=theirs, store_candidates=counts)
    assert outcome.action == "accept"
    assert outcome.detail == "exact_name"
    assert outcome.rule == RULE_EXACT_NAME


def test_an_identical_name_with_a_different_size_is_not_confirmed():
    ours = _own("CeraVe Moisturising Cream 454g", size=454, unit="g", id="own-1")
    theirs = _offer("CeraVe Moisturising Cream 236g", size=236, unit="g")
    match = {
        "id": "m1",
        "own_variant_id": "own-1",
        "store_id": "s1",
        "offer_id": "offer-1",
        "state": "pending",
        "evidence": {"name": {"score": 1.0}, "barcode": {}, "numbers": "none"},
    }
    outcome = apply_rules(match, own_variant=ours, offer=theirs, store_candidates={})
    assert outcome.action in ("reject", "none")


# --- 0.5b edition ties are one product family -------------------------------


def test_two_own_variants_that_differ_only_by_edition_share_a_family_key():
    usa = _own(
        "Cerave Skin Renewing Night Cream 48g - USA",
        size=48,
        unit="g",
        country_edition="usa",
        gtin="1111111111116",
    )
    korea = _own(
        "Cerave Skin Renewing Night Cream 48g - Korea",
        size=48,
        unit="g",
        country_edition="korea",
        gtin="4006381333931",
    )
    assert edition_family_key(usa) == edition_family_key(korea)
    assert exact_name_match(usa, korea) is True


def test_an_edition_tie_is_confirmed_as_edition_tie_for_every_tied_variant():
    usa = _own(
        "Cerave Skin Renewing Night Cream 48g - USA",
        size=48,
        unit="g",
        country_edition="usa",
        id="own-usa",
    )
    korea = _own(
        "Cerave Skin Renewing Night Cream 48g - Korea",
        size=48,
        unit="g",
        country_edition="korea",
        id="own-korea",
    )
    theirs = _offer("CeraVe Skin Renewing Night Cream 48g", size=48, unit="g")
    candidates = generate_candidates([usa, korea], [theirs])
    # One offer, both tied own variants, both accepted as one family.
    assert {c["own_variant_id"] for c in candidates} == {"own-usa", "own-korea"}

    by_id = {row["id"]: row for row in (usa, korea)}
    matches = []
    for candidate in candidates:
        candidate["id"] = f"m-{candidate['own_variant_id']}"
        matches.append(candidate)
    counts = candidate_counts(matches, by_id)
    for match in matches:
        outcome = apply_rules(
            match,
            own_variant=by_id[match["own_variant_id"]],
            offer=theirs,
            store_candidates=counts,
        )
        assert outcome.action == "accept", outcome.as_dict()
        assert outcome.detail == "edition_tie"
        assert outcome.rule == RULE_EDITION_TIE


def test_a_barcode_picks_one_variant_instead_of_fanning_out():
    usa = _own(
        "Cerave Night Cream 48g - USA", size=48, unit="g", gtin="1111111111116", id="own-usa"
    )
    korea = _own(
        "Cerave Night Cream 48g - Korea", size=48, unit="g", gtin="4006381333931", id="own-korea"
    )
    theirs = _offer("CeraVe Night Cream 48g", size=48, unit="g", gtin="1111111111116")
    candidates = generate_candidates([usa, korea], [theirs])
    accepted = [c for c in candidates if accepts_match(c)]
    assert len(accepted) == 1
    assert accepted[0]["own_variant_id"] == "own-usa"


def test_ties_that_differ_by_size_stay_a_question():
    ours = _own("Cerave Night Cream 48g", size=48, unit="g", id="own-1")
    assert edition_family_key(ours) != edition_family_key(
        _own("Cerave Night Cream 50g", size=50, unit="g", id="own-2")
    )


# --- 0.3 brand aliases ------------------------------------------------------


def test_the_five_owner_approved_brand_merges():
    from product_intel.normalise import brand_key

    cases = {
        "beautyjoseon": "beautyofjoseon",
        "purito": "puritoseoul",
        "axis": "axisy",
        "haruharu": "haruharuwonder",
        "victorias": "victoriassecret",
        "victoriasecret": "victoriassecret",
    }
    for raw, expected in cases.items():
        assert brand_key(raw) == expected, raw


def test_sub_brands_stay_separate():
    from product_intel.normalise import brand_key

    assert brand_key("niveamen") == "niveamen"
    assert brand_key("nivea") == "nivea"
    assert brand_key("dovemen") == "dovemen"
    assert brand_key("dove") == "dove"


# --- 0.2 and 0.4 brand derivation from the title ---------------------------


def test_a_store_name_is_not_a_brand_and_the_title_supplies_one():
    from product_intel.known_brands import brand_from_title, build_known_brands
    from product_intel.normalise import brand_key

    assert brand_key("Angels Beauty") == ""
    known = build_known_brands([{"brand_key": "cerave", "brand_raw": "CeraVe"}])
    assert brand_from_title("CeraVe SA Smoothing Cleanser 473ml", known) == ("cerave", "CeraVe")


def test_known_brands_match_longest_first():
    from product_intel.known_brands import brand_from_title, build_known_brands

    # A key needs MIN_ROWS_FOR_KNOWN rows to count as a brand, so both are
    # repeated; the longer form must still win.
    known = build_known_brands(
        [{"brand_key": "beautyofjoseon", "brand_raw": "Beauty of Joseon"}] * 5
        + [{"brand_key": "beauty", "brand_raw": "Beauty"}] * 5
    )
    resolved = brand_from_title("Beauty of Joseon Relief Sun 50ml", known)
    assert resolved is not None
    assert resolved[0] == "beautyofjoseon"


# CHECKPOINT 11C 0e.3: the tie-break bug. These six are the owner's list; the
# first two failed before the fix (they resolved to "centella" and "flawless").
@pytest.mark.parametrize(
    "title,expected",
    [
        ("SKIN1004 Madagascar Centella Niacinamide Ampoule", "skin1004"),
        ("Vaseline Gluta-Hya Flawless Glow Lotion 330ml", "vaseline"),
        ("St. Ives Fresh Skin Apricot Scrub 170g", "stives"),
        ("La Roche-Posay Effaclar Duo 40ml", "larocheposay"),
        ("K-Secret Seoul 1988 Serum 30ml", "ksecret"),
        ("Beauty of Joseon Relief Sun 50ml", "beautyofjoseon"),
    ],
)
def test_the_brand_a_title_leads_with_wins(title, expected):
    from product_intel.known_brands import brand_from_title, build_known_brands

    # A realistic dictionary: the brands the titles actually name, plus the short
    # keys that used to win by accident.
    pairs = [
        ("skin1004", "SKIN1004"),
        ("vaseline", "Vaseline"),
        ("stives", "St. Ives"),
        ("larocheposay", "La Roche-Posay"),
        ("ksecret", "K-Secret"),
        ("beautyofjoseon", "Beauty of Joseon"),
        ("centella", "Centella"),
        ("flawless", "Flawless"),
        ("la", "La"),
    ]
    known = build_known_brands(
        [{"brand_key": key, "brand_raw": label} for key, label in pairs] * 5
    )
    resolved = brand_from_title(title, known)
    assert resolved is not None
    assert resolved[0] == expected


def test_a_prefixing_brand_beats_one_buried_in_the_title():
    from product_intel.known_brands import brand_from_title, build_known_brands

    known = build_known_brands(
        [{"brand_key": "vaseline", "brand_raw": "Vaseline"}] * 5
        + [{"brand_key": "flawless", "brand_raw": "Flawless"}] * 5
    )
    resolved = brand_from_title("Vaseline Gluta-Hya Flawless Glow Lotion 330ml", known)
    assert resolved is not None
    assert resolved[0] == "vaseline"

def test_a_rejected_row_is_never_reopened_as_pending():
    """A corrected rule may accept a rejected pair, but must never move it back
    to pending and flood the review queue with settled rejections."""
    ours = _own("CeraVe Moisturising Cream 454g", size=454, unit="g", id="own-1")
    match = {
        "id": "m1",
        "own_variant_id": "own-1",
        "store_id": "s1",
        "offer_id": "offer-1",
        "state": "rejected",
        "confidence": "name_weak",
        "decision_detail": "below_threshold",
        "evidence": {"name": {"score": 0.9}, "barcode": {}, "numbers": "none"},
    }
    unsized = _offer("CeraVe Moisturising Body Cream")
    outcome = apply_rules(match, own_variant=ours, offer=unsized, store_candidates={})
    assert outcome.action == "none"

    accepting = _offer("CeraVe Moisturising Body Cream 454g", size=454, unit="g")
    outcome = apply_rules(match, own_variant=ours, offer=accepting, store_candidates={})
    assert outcome.action in ("accept", "none")


# --- 0.9 a small fixed labelled regression set ------------------------------

LABELLED_PAIRS = [
    # (our title, our size, their title, their size, expected)
    ("Cerave Hydrating Cleanser For Normal to Dry Skin 88ml - France", (88, "ml"),
     "Cerave Hydrating Cleanser For Normal To Dry Skin 88ml", (88, "ml"), "same"),
    ("Cerave AM Facial Moisturizing Lotion SPF 30 89ml - USA", (89, "ml"),
     "CeraVe AM Facial Moisturizing Lotion SPF 30 89ml", (89, "ml"), "same"),
    ("St. Ives Fresh Skin Apricot Scrub 170g", (170, "g"),
     "St Ives Fresh Skin Apricot Scrub 170g", (170, "g"), "same"),
    ("Cosrx Low PH Good Morning Gel Cleanser 150ml", (150, "ml"),
     "COSRX Low pH Good Morning Gel Cleanser", (150, "ml"), "same"),
    ("CeraVe Moisturising Cream 454g", (454, "g"),
     "CeraVe Moisturising Cream 236g", (236, "g"), "different"),
    # D2/D3: 100ml against 100g with the same name is one bottle labelled two
    # ways (label noise), so the pair is the SAME product under the approved rule.
    ("Cosrx Advanced Snail 92 All in One Cream 100ml", (100, "ml"),
     "COSRX Advanced Snail 92 All in one Cream 100g", (100, "g"), "same"),
    ("Cerave Moisturizing Cream Normal to Dry Skin 227ml", (227, "ml"),
     "CeraVe Moisturizing Cream 227g", (227, "g"), "different"),
    ("Cerave SA Smoothing Cleanser 473ml", (473, "ml"),
     "CeraVe SA Smoothing Cleanser 473ml", (473, "ml"), "same"),
    ("Keune Tinta Color 60ml", (60, "ml"),
     "Keune Tinta Color 60ml", (60, "ml"), "same"),
    ("CeraVe Gift Set 454g", (454, "g"),
     "CeraVe Moisturising Cream 454g", (454, "g"), "different"),
]


def test_the_labelled_regression_set():
    for ours_title, ours_size, theirs_title, theirs_size, expected in LABELLED_PAIRS:
        ours = _own(ours_title, size=ours_size[0], unit=ours_size[1], id="own-1")
        theirs = _offer(theirs_title, size=theirs_size[0], unit=theirs_size[1])
        same = exact_name_match(ours, theirs) and size_agreement(ours, theirs) is True
        assert same == (expected == "same"), (ours_title, theirs_title, expected)
