"""Matching rules from spec section 5.

Priority: valid GTIN, then brand + normalised name + size + variant/colour.
Price is never used. Hard rules are enforced before any score: different valid
barcodes, brands, sizes, forms, shades or bundles never auto-match.

There is a single matching mode: only verified data counts.
  accepted  - barcode-verified, confirmed by a rule, or manually confirmed
  pending   - a name candidate the rules could not settle (ambiguity or size)
  rejected  - reviewer or a rule said no
  sibling   - reviewer said different size/variant

Final rule model (CHECKPOINT 11 section A):
  * Both valid GTINs equal   -> accepted, barcode_verified.
  * Both valid GTINs differ  -> rejected, barcode_conflict (never queued).
  * A hard conflict          -> rejected when a row already exists, and never
                                written for a new pair (no combinatorial
                                rejected rows for unrelated products).
  * Score < 0.86             -> rejected below_threshold, and a new below
                                threshold pair is not persisted at all.
  * Score >= 0.86            -> confirmed by rule when the offer is unambiguous
                                and the size is not unknown.
"""

from __future__ import annotations

import hashlib
import json
import re
from typing import Any, Iterable

from product_intel import supplement_rules
from product_intel import experiments
from product_intel.normalise import (
    brand_key,
    canonical_name,
    canonical_name_v2,
    condition_flags,
    forms_conflict,
    normalise_v2,
    parse_sizes,
    product_type_sets_conflict,
    size_matches,
    title_features,
    tokenise,
    unit_label_relation,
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


def _rule_title(row: dict[str, Any]) -> str:
    """The title fed to feature extraction under the current normalisation."""
    title = _title(row)
    if experiments.TITLE_NORMALISATION == "v2":
        return normalise_v2(title)
    return title


def _canonical(text: str) -> str:
    if experiments.TITLE_NORMALISATION == "v2":
        return canonical_name_v2(text)
    return canonical_name(text)


def _brand(row: dict[str, Any]) -> str:
    return brand_key(row.get("brand_key") or row.get("brand_raw") or row.get("vendor"))


def _gtin(row: dict[str, Any]) -> str | None:
    return valid_gtin(row.get("gtin") or row.get("barcode"))


def _features(row: dict[str, Any]) -> dict[str, Any]:
    return title_features(_rule_title(row), row.get("brand_raw") or row.get("brand_key") or "")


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
    return parse_sizes(_rule_title(row))


def _variant_features(row: dict[str, Any]) -> tuple[set[str], set[str]]:
    """Non-size tokens and numbers in a variant/option value.

    A variant that is only a size ("30ml", "100 ml") says nothing about shade,
    colour or scent, so it is stripped here and never becomes a conflict.
    """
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


def variant_conflict_for(ours: dict[str, Any], theirs: dict[str, Any]) -> bool:
    """A shade/scent/colour conflict, ignoring a variant that is only a size.

    ``variant_text`` "30ml" on one side and nothing on the other is not a
    conflict: the size already agrees (that was CHECKPOINT 10's second bug).
    """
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


def _variant_conflict(ours: dict[str, Any], theirs: dict[str, Any]) -> bool:
    return variant_conflict_for(ours, theirs)


def _bundle_conflict(ours: dict[str, Any], theirs: dict[str, Any]) -> bool:
    if ("bundle" in condition_flags(_title(ours))) != (
        "bundle" in condition_flags(_title(theirs))
    ):
        return True
    if not experiments.BUNDLE_SET_RULE:
        return False
    # 0b.5: the SETS of product types must match. "Shampoo" against "Shampoo &
    # Conditioner" is two products, not one. This runs for NAME-ONLY decisions;
    # the barcode already decided before the bundle check is reached, so an
    # equal valid barcode is never overridden here.
    return product_type_sets_conflict(_rule_title(ours), _rule_title(theirs))


def bundle_conflict_for(ours: dict[str, Any], theirs: dict[str, Any]) -> bool:
    """A set/bundle against a single item is a different product."""
    return _bundle_conflict(ours, theirs)


def _numbers_state(ours: dict[str, Any], theirs: dict[str, Any]) -> str:
    """Do the two titles carry different significant numbers?

    ``"none"`` means NEITHER title has a number, which is not evidence of a
    difference (CHECKPOINT 10 found this blocked 466 rows). ``"equal"`` means
    each side has a number and the sets agree; ``"differ"`` is a real conflict;
    ``"one_sided"`` is a number on one side only and is not a conflict either.
    """
    our_numbers = set(_features(ours).get("numbers") or [])
    their_numbers = set(_features(theirs).get("numbers") or [])
    if not our_numbers and not their_numbers:
        return "none"
    if our_numbers and their_numbers:
        return "equal" if our_numbers == their_numbers else "differ"
    return "one_sided"


def numbers_conflict(number_state: str) -> bool:
    """Only a real disagreement between two numbered titles is a conflict."""
    return number_state == "differ"


# --- 0e.2a: hour and duration claims ---------------------------------------
#
# "Nivea ... 72h" against "Nivea ... 48h" is two products even though every
# other word matches. ``significant_numbers`` cannot see this because the unit
# letter is glued to the digits ("72h"), so the duration is extracted on its
# own and normalised to HOURS, so "72h", "72 hours" and "3 days" compare.
DURATION_RE = re.compile(
    r"(?<![\d.])(\d+(?:[.,]\d+)?)\s*"
    r"(h|hr|hrs|hour|hours|d|day|days|wk|wks|week|weeks)\b",
    re.I,
)
_DURATION_TO_HOURS = {
    "h": 1,
    "hr": 1,
    "hrs": 1,
    "hour": 1,
    "hours": 1,
    "d": 24,
    "day": 24,
    "days": 24,
    "wk": 168,
    "wks": 168,
    "week": 168,
    "weeks": 168,
}
# SPF is not a duration even though it is followed by a number.
SPF_RE = re.compile(r"\bspf\s*\d+", re.I)


def duration_claims(row: dict[str, Any]) -> frozenset[float]:
    """The duration claims in a title, normalised to hours."""
    text = SPF_RE.sub(" ", str(row.get("title") or ""))
    claims = set()
    for match in DURATION_RE.finditer(text):
        value = float(match.group(1).replace(",", "."))
        factor = _DURATION_TO_HOURS.get(match.group(2).lower(), 0)
        if factor and value > 0:
            claims.add(round(value * factor, 2))
    return frozenset(claims)


def duration_conflict(ours: dict[str, Any], theirs: dict[str, Any]) -> bool:
    """0e.2a: a duration stated on BOTH sides that disagrees.

    A duration on one side only is NOT a conflict by itself: "72h" added by one
    store while the other states none is the descriptor case that already
    matched. It conflicts only when the other side states a DIFFERENT duration,
    which is the owner's Nivea 72h against 48h example.
    """
    our_claims = duration_claims(ours)
    their_claims = duration_claims(theirs)
    if not our_claims or not their_claims:
        return False
    return our_claims.isdisjoint(their_claims)


def one_sided_duration(ours: dict[str, Any], theirs: dict[str, Any]) -> bool:
    """Exactly one side states a duration (allowed, but recorded for audit)."""
    return bool(duration_claims(ours)) != bool(duration_claims(theirs))


# --- 0e.2b: variant-line words ---------------------------------------------
#
# These words distinguish two product LINES sold side by side ("Mielle Light"
# against "Mielle", "Biotin Repair Restoring" against "Biotin + Repair 7"), so a
# word present on one side only is a variant difference, not a descriptor,
# unless the barcodes are equal.
VARIANT_LINE_WORDS = frozenset(
    {
        "light",
        "restoring",
        "intense",
        "intensive",
        "ultra",
        "max",
        "maximum",
        "extra",
        "plus",
        "pro",
        "advanced",
        "sensitive",
        "repair",
        "original",
        "classic",
        "rich",
        "gentle",
        "daily",
        "night",
        "day",
        "men",
        "women",
        "kids",
        "baby",
        "overnight",
        "allinone",
        "invisible",
        "fresh",
        "pure",
        "clear",
        "complete",
        "total",
        "perfect",
        "zero",
        "deep",
        "strong",
        "mild",
    }
)


def _line_word_tokens(row: dict[str, Any]) -> frozenset[str]:
    """The variant-line words a row's title actually contains."""
    tokens = set(tokenise(_rule_title(row)))
    found = set()
    for token in tokens:
        compact = re.sub(r"[^a-z0-9]+", "", token)
        if token in VARIANT_LINE_WORDS:
            found.add(token)
        elif compact in VARIANT_LINE_WORDS:
            found.add(compact)
    # "all in one" is one phrase, not three separate words.
    lowered = " ".join(str(_rule_title(row)).lower().split())
    if "all in one" in lowered or "all-in-one" in lowered:
        found.add("allinone")
        found.discard("all")
        found.discard("one")
    return frozenset(found)


def variant_line_conflict(ours: dict[str, Any], theirs: dict[str, Any]) -> set[str]:
    """0e.2b: variant-line words present on one side only.

    Returns the offending words; empty means no line-word difference. The caller
    decides what to do with it, so the same function serves the live rules and
    the impact report.
    """
    return set(_line_word_tokens(ours)) ^ set(_line_word_tokens(theirs))


def _name_score(ours: dict[str, Any], theirs: dict[str, Any]) -> float:
    left = _tokens(ours)
    right = _tokens(theirs)
    if not left or not right:
        return 0.0
    return round(2 * len(left & right) / (len(left) + len(right)), 4)


def exact_name_match(ours: dict[str, Any], theirs: dict[str, Any]) -> bool:
    """Are the two names identical after 0.5/0.5a normalisation?

    ``canonical_name`` strips the edition words, unifies "and"/"&", folds
    accents and punctuation, removes a leading article and sorts the tokens.
    The brand and the size are removed here because they are compared
    separately, which is what makes "CeraVe SA Cleanser 473ml" and
    "Cerave SA Cleanser 473ml - France" the same name.
    """
    our_name = _canonical(_title(ours))
    their_name = _canonical(_title(theirs))
    for token in set(tokenise(_brand(ours))):
        our_name = _drop_token(our_name, token)
    for token in set(tokenise(_brand(theirs))):
        their_name = _drop_token(their_name, token)
    our_name = _drop_tokens(our_name, _size_words(_sizes(ours)))
    their_name = _drop_tokens(their_name, _size_words(_sizes(theirs)))
    return bool(our_name) and our_name == their_name


def _drop_token(name: str, token: str) -> str:
    return " ".join(part for part in name.split() if part != token)


def _drop_tokens(name: str, tokens: set[str]) -> str:
    return " ".join(part for part in name.split() if part not in tokens)


def _size_words(sizes: list[dict[str, Any]]) -> set[str]:
    """The raw size words ("473ml", "16", "oz") so they leave the name behind."""
    words: set[str] = set()
    for size in sizes:
        for token in tokenise(size.get("text") or ""):
            words.add(token)
        words.add(str(size.get("value") or ""))
        words.add(str(size.get("unit") or ""))
    return {word for word in words if word}


def name_exact_without_size(ours: dict[str, Any], theirs: dict[str, Any]) -> bool:
    """Identical normalised name once the size is removed (0.6a rules 1 and 2)."""
    return exact_name_match(ours, theirs)


def exact_name_key(row: dict[str, Any]) -> str:
    """Brand + normalised name, size removed, for grouping own variants.

    Two own variants share this key when they differ only by size, country
    edition, SKU or barcode. The 0.6a rule-2 guard uses it to refuse an unsized
    offer that could be either size.
    """
    name = _canonical(_title(row))
    brand = _brand(row)
    for token in set(tokenise(brand)):
        name = _drop_token(name, token)
    name = _drop_tokens(name, _size_words(_sizes(row)))
    return f"{brand}|{name}" if name else ""


def size_text(row: dict[str, Any]) -> str:
    """A short human form of a row's size, for a rule note."""
    sizes = _sizes(row)
    if not sizes:
        return "no size stated"
    return ", ".join(
        str(size.get("text") or f"{size.get('value')}{size.get('unit')}") for size in sizes
    )


def size_state_pair(ours: dict[str, Any], theirs: dict[str, Any]) -> str:
    """Which side states a size, for the 0.6a rules.

    ``both``, ``ours_only``, ``theirs_only`` or ``neither``.
    """
    our_sizes = bool(_sizes(ours))
    their_sizes = bool(_sizes(theirs))
    if our_sizes and their_sizes:
        return "both"
    if our_sizes:
        return "ours_only"
    if their_sizes:
        return "theirs_only"
    return "neither"


def sizes_comparable(ours: dict[str, Any], theirs: dict[str, Any]) -> bool:
    """Could these two sizes ever be compared?

    ``14ml`` against ``14.2g`` is not "both sizes known and different": a
    volume and a mass are not comparable, so the answer is unknown, not a
    disagreement. This keeps such a pair out of the hard-conflict rejection.
    """
    our_sizes = _sizes(ours)
    their_sizes = _sizes(theirs)
    if not our_sizes or not their_sizes:
        return False
    our_units = {size.get("unit") for size in our_sizes}
    their_units = {size.get("unit") for size in their_sizes}
    return bool(our_units & their_units)


def _base_value(size: dict[str, Any]) -> float:
    """A size converted to its family's base unit (ml or g), rounded."""
    from product_intel.normalise import UNIT_MAP

    unit = re.sub(r"[\s.]", "", str(size.get("unit") or "").lower())
    _family, factor = UNIT_MAP.get(unit, ("", 0.0))
    value = float(size.get("value") or 0) * (factor or 1.0)
    return round(value, 3)


def size_equal_strict(ours: dict[str, Any], theirs: dict[str, Any]) -> bool:
    """D1's size condition: EQUAL, with no size tolerance.

    ``size_agreement`` allows 1.5% inside a unit family, which is right for
    scoring but wrong for D1. The owner's rule says an edition pair must have an
    equal size "equal after the unit-label rule, no size tolerance", so:

      * same family (ml/l, g/kg/oz, count) — the converted values must be exactly
        equal, so "1l" equals "1000ml" but "680ml" does NOT equal "685ml" and
        "454g" does not equal "453g";
      * different family (g against ml) — the unit-label rule decides;
      * a side with no size, or with more than one size, cannot satisfy it: an
        edition match must name exactly one size on each side.
    """
    our_sizes = _sizes(ours)
    their_sizes = _sizes(theirs)
    if len(our_sizes) != 1 or len(their_sizes) != 1:
        return False
    left = our_sizes[0]
    right = their_sizes[0]
    left_value = float(left.get("value") or 0)
    right_value = float(right.get("value") or 0)
    if left_value <= 0 or right_value <= 0:
        return False
    left_family = _unit_family(left)
    right_family = _unit_family(right)
    if left_family and left_family == right_family:
        return _base_value(left) == _base_value(right)
    return unit_label_relation(left, right) == "label_noise"


SIZE_TOLERANCE_PCT = 0.02


def size_equal_within_family(
    ours: dict[str, Any],
    theirs: dict[str, Any],
    *,
    tolerance: float = SIZE_TOLERANCE_PCT,
) -> bool:
    """D7: sizes within 2% inside ONE unit family count as equal.

    The owner's decision (CHECKPOINT 11B-3, D7): stores print one bottle as
    236ml and another as 237ml, or 680 against 685ml, and those are the same
    pack. So within a single unit family a 2% band is equal.

      * volume (ml, l, fl oz) and mass (g, kg, oz) are converted first, so
        "1l" equals "1000ml" and "500g" equals "17.6oz";
      * beyond 2% they are different sizes — different variants, not editions;
      * a pair whose unit families DIFFER (ml against g) is NOT decided here:
        it returns False and the unit-label rule owns that case (D7 last
        sentence). A caller must not read False as "different product";
      * a side with no size, or with more than one size, cannot satisfy it.
    """
    our_sizes = _sizes(ours)
    their_sizes = _sizes(theirs)
    if len(our_sizes) != 1 or len(their_sizes) != 1:
        return False
    left = our_sizes[0]
    right = their_sizes[0]
    left_value = float(left.get("value") or 0)
    right_value = float(right.get("value") or 0)
    if left_value <= 0 or right_value <= 0:
        return False
    left_family = _unit_family(left)
    right_family = _unit_family(right)
    if "count" in (left_family, right_family) or left_family != right_family:
        return False
    left_base = _base_value(left)
    right_base = _base_value(right)
    if left_base <= 0 or right_base <= 0:
        return False
    return abs(left_base - right_base) <= tolerance * max(left_base, right_base)


def size_tolerance_used(
    ours: dict[str, Any],
    theirs: dict[str, Any],
    *,
    tolerance: float = SIZE_TOLERANCE_PCT,
) -> float | None:
    """The relative difference D7 used, when it was used to make a pair equal.

    ``None`` means the tolerance was not what decided the pair (an exact match,
    no size, or a unit-family change). The audit file needs the number.
    """
    our_sizes = _sizes(ours)
    their_sizes = _sizes(theirs)
    if len(our_sizes) != 1 or len(their_sizes) != 1:
        return None
    left_base = _base_value(our_sizes[0])
    right_base = _base_value(their_sizes[0])
    if left_base <= 0 or right_base <= 0:
        return None
    if _unit_family(our_sizes[0]) != _unit_family(their_sizes[0]):
        return None
    difference = abs(left_base - right_base) / max(left_base, right_base)
    if 0 < difference <= tolerance:
        return round(difference, 6)
    return None


# --- D8: descriptor-only differences ---------------------------------------
#
# A store writes "Anti-Dandruff Shampoo" and another writes "1% Anti-Dandruff
# Shampoo"; one says "Total Repair 5 Restoring Conditioner", the other "Total
# Repair 5 Conditioner". Those are the same product with a descriptor added or
# dropped, and D8 lets them match when every hard check still holds.
#
# The checks that make this safe are the ones that would otherwise be lost by
# ignoring words: the numbers, the variant words and the product form are
# compared on their own, so "SPF 15" against "SPF 30", "men" against "women",
# or "Body Oil" against "Body Oil Gel" still fail.
UNITS_AND_DESCRIPTOR_WORDS = frozenset(
    {
        # size words are already removed by the size parser, these are remnants
        "ml",
        "l",
        "g",
        "kg",
        "oz",
        "fl",
        "pcs",
        "pc",
        # pure descriptors: they describe the same product differently
        "the",
        "for",
        "with",
        "and",
        "of",
        "to",
        "in",
        "on",
        "new",
        "original",
        "authentic",
        "genuine",
        "imported",
        "free",
        "offer",
        "limited",
        "edition",
        "pack",
        "size",
        "value",
        "daily",
        # "day" and "night" are NOT descriptors: a day cream and a night cream
        # are two products. They live in VARIANT_FAMILIES instead.
        "one",
        "restoring",
        "rehydrating",
        "healthy",
        "invisible",
        "fresh",
        "sleek",
        "smooth",
        "smoothing",
        "advanced",
        "intense",
        "moisture",
        "moisturising",
        "moisturizing",
        "hydrating",
        "gentle",
        "extra",
        "plus",
        "ultra",
        "care",
        "protection",
        "protect",
        "repair",
        "renewing",
        "revitalift",
        "radiance",
        "glow",
        "glowing",
        "brightening",
        "clarifying",
        "treat",
        "treatment",
        # Descriptor qualifiers that are commonly added or dropped.
        "all",
        "type",
        "types",
        "skin",
        "hair",
        "normal",
        "pure",
        "natural",
        "classic",
        "premium",
        "basic",
        "light",
        "rich",
        "strong",
        "mild",
        "extra",
        "plus",
        "up",
        "no",
        "not",
        "tested",
        "dermatologist",
    }
)

# Ingredient and formulation words. Two titles that name DIFFERENT ingredients
# are different products, whatever else they share: "Niacinamide" against
# "Hyaluronic Acid", "Retinol" against "Vitamin C". D8 allows descriptors, not
# a different active.
INGREDIENT_WORDS = frozenset(
    {
        "niacinamide",
        "hyaluronic",
        "retinol",
        "retinal",
        "glycolic",
        "salicylic",
        "lactic",
        "mandelic",
        "azelaic",
        "ascorbic",
        "vitamin",
        "collagen",
        "ceramide",
        "peptide",
        "snail",
        "mucin",
        "centella",
        "cica",
        "madecassoside",
        "arbutin",
        "tranexamic",
        "kojic",
        "bakuchiol",
        "squalane",
        "panthenol",
        "biotin",
        "keratin",
        "caffeine",
        "zinc",
        "charcoal",
        "aloe",
        "tea",
        "tree",
        "rosehip",
        "argan",
        "coconut",
        "shea",
        "cocoa",
        "oat",
        "honey",
        "turmeric",
        "saffron",
        "rice",
        "ginseng",
        "probiotic",
        "enzyme",
        "aha",
        "bha",
        "pha",
        "urea",
        "petrolatum",
    }
)

# Variant families D8 compares on their own. Words inside one family disagree
# with each other: "men" against "women" is two products.
VARIANT_FAMILIES: dict[str, frozenset[str]] = {
    "routine": frozenset({"day", "night", "am", "pm", "morning", "evening"}),
    "gender": frozenset({"men", "man", "mens", "women", "woman", "womens", "unisex"}),
    "age_group": frozenset({"baby", "babies", "kids", "kid", "children", "child", "junior", "infant"}),
    "skin_type": frozenset(
        {
            "sensitive",
            "oily",
            "dry",
            "normal",
            "combination",
            "acne",
            "acneprone",
            "mature",
            "all",
        }
    ),
    "shade": frozenset(
        {
            "light",
            "medium",
            "dark",
            "fair",
            "deep",
            "tan",
            "beige",
            "ivory",
            "nude",
            "sand",
            "sandal",
            "honey",
            "caramel",
            "rose",
            "pink",
            "red",
            "coral",
            "berry",
            "plum",
            "brown",
            "black",
            "white",
            "clear",
            "transparent",
            "tinted",
        }
    ),
    "scent": frozenset(
        {
            "lavender",
            "vanilla",
            "jasmine",
            "citrus",
            "lemon",
            "orange",
            "mint",
            "peppermint",
            "floral",
            "fresh",
            "original",
            "unscented",
            "fragrance",
            "perfume",
            "cologne",
            "apricot",
            "peach",
            "strawberry",
            "mango",
            "avocado",
            "coconut",
            "almond",
            "cherry",
        }
    ),
}


def _variant_tokens(row: dict[str, Any]) -> set[str]:
    """The words that place a row inside a variant family."""
    tokens = set(_tokens(row))
    variant_tokens, _numbers = _variant_features(row)
    tokens |= variant_tokens
    return tokens


def variant_family_values(row: dict[str, Any]) -> dict[str, set[str]]:
    """Which value of each variant family this row names, by family."""
    tokens = _variant_tokens(row)
    found: dict[str, set[str]] = {}
    for family, members in VARIANT_FAMILIES.items():
        values = {token for token in tokens if token in members}
        if values:
            found[family] = values
    return found


def variant_conflict_d8(ours: dict[str, Any], theirs: dict[str, Any]) -> set[str]:
    """D8: variant families named on BOTH sides with no value in common.

    A family named on one side only is not a conflict (D8 allows it), but it is
    returned in ``one_sided`` by the caller so the audit file lists the pair.
    """
    our_values = variant_family_values(ours)
    their_values = variant_family_values(theirs)
    conflicts = set()
    for family in set(our_values) & set(their_values):
        if not (our_values[family] & their_values[family]):
            conflicts.add(family)
    return conflicts


def one_sided_terms(ours: dict[str, Any], theirs: dict[str, Any]) -> dict[str, list[str]]:
    """Numbers and variant families named on exactly one side (D8 audit).

    D8 allows a one-sided number or variant word, but every such pair must be
    listed for the owner, so this is evidence rather than a decision.
    """
    our_numbers = set(_features(ours).get("numbers") or [])
    their_numbers = set(_features(theirs).get("numbers") or [])
    our_variants = variant_family_values(ours)
    their_variants = variant_family_values(theirs)
    variant_differences = {}
    for family in set(our_variants) | set(their_variants):
        if family in our_variants and family in their_variants:
            continue
        values = sorted(our_variants.get(family) or their_variants.get(family) or [])
        side = "ours" if family in our_variants else "theirs"
        variant_differences[family] = {"side": side, "values": values}
    return {
        "numbers_only_ours": sorted(our_numbers - their_numbers),
        "numbers_only_theirs": sorted(their_numbers - our_numbers),
        "variant_words": variant_differences,
    }


def ingredient_mismatch(ours: dict[str, Any], theirs: dict[str, Any]) -> set[str]:
    """Ingredients named on BOTH sides, where each side names a different one.

    "Niacinamide Serum" against "Hyaluronic Acid Serum" is two products even
    though every descriptor matches. Only names present on both sides count:
    one side naming an extra ingredient is a descriptor difference.
    """
    our_tokens = _variant_tokens(ours) & INGREDIENT_WORDS
    their_tokens = _variant_tokens(theirs) & INGREDIENT_WORDS
    if not our_tokens or not their_tokens:
        return set()
    if our_tokens & their_tokens:
        return set()
    return {f"ours:{'+'.join(sorted(our_tokens))}", f"theirs:{'+'.join(sorted(their_tokens))}"}


def one_sided_ingredient(ours: dict[str, Any], theirs: dict[str, Any]) -> bool:
    """Exactly one side names an active ingredient, the other names none.

    D8 allows a one-sided number or variant word, but a dropped or added ACTIVE
    is a different claim about the product ("Zero Pore One Day Peptide Serum"
    against "Zero Pore One-Day Serum"). It is not a pure descriptor, so the pair
    is not confirmed: it stays a question instead of being accepted.
    """
    our_tokens = _variant_tokens(ours) & INGREDIENT_WORDS
    their_tokens = _variant_tokens(theirs) & INGREDIENT_WORDS
    return bool(our_tokens) != bool(their_tokens)


# A stricter form comparison for D8. "Body Oil" against "Body Oil Gel" is two
# products, but the shared PRODUCT_FORM_GROUPS does not list "gel" at all, so
# the generic check would miss it. D8 gets its own table with gel and jelly as a
# distinct form; the live rule keeps the original table untouched.
D8_FORM_GROUPS = (
    {"cleanser", "cleansing", "wash", "foam"},
    {"toner"},
    {"serum", "ampoule", "essence"},
    {"lotion", "cream", "moisturizer", "moisturiser"},
    {"mask"},
    {"scrub", "exfoliant"},
    {"shampoo"},
    {"conditioner"},
    {"oil"},
    {"gel", "jelly"},
    {"sunscreen"},
    {"patch", "patches"},
    {"tablets", "capsules"},
    {"spray", "mist"},
)


def form_conflict_d8(ours: dict[str, Any], theirs: dict[str, Any]) -> bool:
    """Both sides name a form, and the forms are not the SAME SET.

    Set equality, not disjointness. "Body Oil" against "Body Oil Gel" shares the
    oil group but ADDS gel, and adding a form to a product is a different
    product — the owner named that pair explicitly. "Cleanser" against
    "Cleansing Cream" also fails, which is deliberate: when a form is in doubt
    the pair must not be confirmed automatically.
    """
    our_words = set(tokenise(_rule_title(ours)))
    their_words = set(tokenise(_rule_title(theirs)))
    our_groups = {index for index, group in enumerate(D8_FORM_GROUPS) if our_words & group}
    their_groups = {index for index, group in enumerate(D8_FORM_GROUPS) if their_words & group}
    if not our_groups or not their_groups:
        return False
    return our_groups != their_groups


def content_tokens(row: dict[str, Any]) -> frozenset[str]:
    """The words that carry product identity: everything that is not noise.

    D8 allows a descriptor to be ADDED or DROPPED, never SUBSTITUTED. Without
    that distinction "Hydro Boost" and "Bright Boost" look like a descriptor
    difference and get confirmed, which is a different product. So the
    descriptor/noise words (plus size words and the brand) are removed here, and
    what remains must be IDENTICAL on both sides for a descriptor match.

        "Anti-Dandruff Shampoo" vs "1% Anti-Dandruff Shampoo"
            -> {anti, dandruff} both sides, the "1" is a one-sided number: pass
        "Hydro Boost Gel Cream" vs "Bright Boost Gel Cream"
            -> {hydro} vs {bright}: fail
        "Amla Shampoo" vs "Jojoba Shampoo" -> {amla} vs {jojoba}: fail
        "Skin Renewing Retinol Serum" vs "Resurfacing Retinol Serum"
            -> {skin, renewing} vs {resurfacing}: fail
    """
    tokens = set(_tokens(row))
    tokens |= set(_variant_features(row)[0])
    return frozenset(
        token
        for token in tokens
        # A token carrying a digit ("72h", "spf15", "1") is a NUMBER, not an
        # identity word. D8 allows a one-sided number (and the audit lists it),
        # so it must not count as a substituted identity word here.
        if token not in UNITS_AND_DESCRIPTOR_WORDS and not any(char.isdigit() for char in token)
    )


def descriptor_content_matches(ours: dict[str, Any], theirs: dict[str, Any]) -> bool:
    """D8's central test: identical identity words after descriptors are removed."""
    return content_tokens(ours) == content_tokens(theirs)


def substituted_terms(ours: dict[str, Any], theirs: dict[str, Any]) -> dict[str, list[str]]:
    """Identity words present on one side only, for the audit and the failure name."""
    our_tokens = set(content_tokens(ours))
    their_tokens = set(content_tokens(theirs))
    return {
        "only_ours": sorted(our_tokens - their_tokens),
        "only_theirs": sorted(their_tokens - our_tokens),
    }


# --- D14: the narrow line-word rule ----------------------------------------
#
# The owner's finding (CHECKPOINT 11C, D14): "plus", "restoring", "daily",
# "baby", "pure", "brightening" and "light" next to an otherwise unchanged
# product name are usually MARKETING words, and treating all of them as line
# discriminators blocked 102 accepted matches.
#
# The narrow rule blocks only when the word sits on one of the four axes the
# owner named OK the rest of the name is identical once the axis word is removed.
LINE_WORD_AXES: dict[str, frozenset[str]] = {
    "routine": frozenset({"day", "night", "overnight", "am", "pm"}),
    "audience": frozenset(
        {"men", "man", "mens", "women", "woman", "womens", "kids", "kid", "baby", "infant", "children"}
    ),
    "skin": frozenset({"sensitive", "oily", "dry", "combination"}),
    "strength": frozenset(
        {"light", "rich", "intense", "intensive", "max", "maximum", "ultra", "original", "classic"}
    ),
}
NARROW_LINE_WORDS = frozenset().union(*LINE_WORD_AXES.values())

# Words that are marketing UNLESS the other title carries a numeric line marker
# it does not share. This is what keeps the Tresemme "Biotin Repair Restoring"
# against "Biotin + Repair 7" pair blocking while releasing "Total Repair 5
# Restoring" against "Total Repair 5" (the 5 is on both sides).
MARKETING_LINE_WORDS = frozenset(
    {
        "restoring",
        "repair",
        "pure",
        "plus",
        "daily",
        "gentle",
        "brightening",
        "clarity",
        "purifying",
        "strengthening",
        "moisture",
        "hydration",
        "fresh",
        "complete",
        "total",
        "perfect",
    }
)


def _one_sided_numbers(ours: dict[str, Any], theirs: dict[str, Any]) -> set[str]:
    """Significant numbers named on exactly one side ("Repair 7" against nothing)."""
    our_numbers = {str(value) for value in (_features(ours).get("numbers") or [])}
    their_numbers = {str(value) for value in (_features(theirs).get("numbers") or [])}
    return our_numbers ^ their_numbers


def one_sided_numbers_of(
    ours: dict[str, Any], theirs: dict[str, Any]
) -> tuple[set[str], set[str]]:
    """The numbers only our side names, and only theirs (for audit and reports)."""
    our_numbers = {str(value) for value in (_features(ours).get("numbers") or [])}
    their_numbers = {str(value) for value in (_features(theirs).get("numbers") or [])}
    return our_numbers - their_numbers, their_numbers - our_numbers


def narrow_variant_line_conflict(ours: dict[str, Any], theirs: dict[str, Any]) -> set[str]:
    """D14: the line words that still justify holding this pair.

    Two ways to block, and only two:

      1. an AXIS word on one side only while the rest of the name is identical
         once axis words are removed ("Day Cream" against "Cream",
         "… for Sensitive Skin" against plain);
      2. a MARKETING word on one side only together with a one-sided number, which
         is the signature of a different named line ("Biotin Repair Restoring"
         against "Biotin + Repair 7").

    Everything else is a descriptor difference and does not block.
    """
    our_tokens = _variant_tokens(ours)
    their_tokens = _variant_tokens(theirs)
    one_sided = our_tokens ^ their_tokens

    axis = one_sided & NARROW_LINE_WORDS
    if axis:
        our_rest = content_tokens(ours) - NARROW_LINE_WORDS
        their_rest = content_tokens(theirs) - NARROW_LINE_WORDS
        if our_rest == their_rest:
            return axis

    marketing = one_sided & MARKETING_LINE_WORDS
    if marketing and _one_sided_numbers(ours, theirs):
        return marketing
    return set()


def own_variant_group_key(row: dict[str, Any]) -> str:
    """1c.2: the group an own variant belongs to, computed at READ time.

    Our catalogue holds several rows for one product: regional editions with
    DIFFERENT barcodes but the same normalised name and the same size (all 91
    duplicate groups in this data have different barcodes). A competitor listing
    that reaches two of them is not ambiguous — it is one product we hold twice —
    so ambiguity is counted over groups, not rows.

    The key is the canonical name plus the size. The barcode is deliberately NOT
    part of it: including it would make every edition its own group, which is the
    behaviour that produced the false ambiguity in the first place.

    Nothing is rewritten or deleted; this only changes how rows are COUNTED.
    """
    return f"{exact_name_key(row)}|{size_text(row)}"


def _unit_family(size: dict[str, Any]) -> str:
    """The measurement family of one size, after unit conversion.

    A row may store its raw unit ("l", "kg", "oz"), so the family is derived with
    the same conversion table the parser uses. Two sizes can only be compared
    when their families overlap: ml/l go together, g/kg/oz go together, and
    count stands alone.
    """
    from product_intel.normalise import UNIT_MAP

    unit = re.sub(r"[\s.]", "", str(size.get("unit") or "").lower())
    family, _factor = UNIT_MAP.get(unit, ("", 0.0))
    if family:
        return family
    # An unknown raw unit falls back to the value on the row, which the extractor
    # already normalised in most cases.
    return unit


def unit_type_conflict(ours: dict[str, Any], theirs: dict[str, Any]) -> bool:
    """0.6a rule 1: same name, but the sizes are different TYPES of unit.

    Legacy mode keeps the strict reading: "150ml" against "150g" is a different
    product. ``UNIT_LABEL_RULE = "label_noise"`` (0b.0, not enabled) treats the
    same number within 10% as one bottle labelled two ways — creams in
    particular are labelled ml by one store and g by another — and only a
    numeric difference beyond 10% stays a conflict. Units are compared AFTER
    conversion, so "1l" against "1000ml" is the same family either way.
    """
    our_sizes = _sizes(ours)
    their_sizes = _sizes(theirs)
    if not our_sizes or not their_sizes:
        return False
    if experiments.UNIT_LABEL_RULE == "label_noise":
        relations = {
            unit_label_relation(left, right)
            for left in our_sizes
            for right in their_sizes
        }
        if "exact" in relations or "label_noise" in relations:
            return False
        return "different" in relations
    our_families = {_unit_family(size) for size in our_sizes if size.get("unit")}
    their_families = {_unit_family(size) for size in their_sizes if size.get("unit")}
    our_families.discard("")
    their_families.discard("")
    if not our_families or not their_families:
        return False
    return not (our_families & their_families)


def size_label_noise(ours: dict[str, Any], theirs: dict[str, Any]) -> bool:
    """Is this pair compatible only because a g/ml label differs (0b.0)?"""
    relations = {unit_label_relation(left, right) for left in _sizes(ours) for right in _sizes(theirs)}
    return "label_noise" in relations and "exact" not in relations


def edition_only_difference(ours_a: dict[str, Any], ours_b: dict[str, Any]) -> bool:
    """Do two of OUR variants differ only by country edition, SKU or barcode?

    Same brand, same normalised name and the same size, with only the country
    edition or the identifiers apart. Such a pair is one product family for a
    competitor listing, not a human question (0.5b).
    """
    if _brand(ours_a) != _brand(ours_b):
        return False
    if not exact_name_match(ours_a, ours_b):
        return False
    size_a = size_agreement(ours_a, ours_b)
    return size_a is True


def size_agreement(ours: dict[str, Any], theirs: dict[str, Any]) -> bool | None:
    """Exact size agreement for the automatic rules: True only on an exact match.

    ``size_matches`` returns True when any parsed pair is within 1.5%. The rules
    require a stricter, unambiguous agreement, so an ambiguous multi-size side
    (two different sizes on one product) is not an agreement here.

    Returns None when a side states no size at all, or when the two sides use
    units that cannot be compared (ml against g).

    Under ``UNIT_LABEL_RULE = "label_noise"`` only (0b.0, not enabled), a g/ml
    pair whose numbers are within 10% also counts as agreeing: one bottle
    labelled two ways is not a size disagreement. The strict threshold for that
    switch is 10%, wider than the 1.5% used inside one unit family.
    """
    our_sizes = _sizes(ours)
    their_sizes = _sizes(theirs)
    if not our_sizes or not their_sizes:
        return None
    if not sizes_comparable(ours, theirs):
        if experiments.UNIT_LABEL_RULE != "label_noise":
            return None
        relations = {
            unit_label_relation(left, right)
            for left in our_sizes
            for right in their_sizes
        }
        if "different" in relations:
            return False
        if "label_noise" in relations:
            # 0b.0: a g/ml label difference is not a conflict, but it is only an
            # AGREEMENT when the two names are identical. Two different products
            # labelled 55g and 50ml must not be confirmed just because the
            # numbers are close, so a name difference leaves the size unknown.
            if exact_name_match(ours, theirs):
                return True if len(our_sizes) == 1 and len(their_sizes) == 1 else None
            return None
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


def offer_input_hash(row: dict[str, Any]) -> str:
    """The hash of every MATCHING input on one offer row (INCREMENTAL_MATCHING.md).

    The design note's condition for "changed" is that a matching input changed.
    This is that condition as a value, and it is derived from the SAME fields
    ``_evidence`` reads, so the two cannot drift apart:

        title, brand key, size text/value/unit, variant text, manufacturer code,
        GTIN, country edition

    Price, stock, image URLs and timestamps are deliberately EXCLUDED: they never
    affect a match decision, so a price-only change must not cause a re-match.

    One hash per offer lets a tracked scan skip every unchanged offer, which is
    what removes the whole-store re-match described in the design note.
    """
    sizes = _sizes(row)
    payload = {
        "title": _title(row),
        "brand": _brand(row),
        "sizes": [
            {"value": size.get("value"), "unit": size.get("unit")} for size in sizes
        ],
        "variant": row.get("variant_text") or None,
        "manufacturer_code": row.get("manufacturer_code") or None,
        "gtin": _gtin(row),
        "edition": row.get("country_edition") or None,
    }
    encoded = json.dumps(payload, sort_keys=True, separators=(",", ":"), default=str)
    return hashlib.sha256(encoded.encode("utf-8")).hexdigest()


def evidence_hash(evidence: dict[str, Any]) -> str:
    payload = json.dumps(evidence, sort_keys=True, separators=(",", ":"), default=str)
    return hashlib.sha256(payload.encode("utf-8")).hexdigest()


def with_edition_evidence(
    evidence: dict[str, Any],
    *,
    own_barcode: str,
    their_barcode: str,
    edition: str,
) -> dict[str, Any]:
    """Stamp a D1 edition match onto the stored evidence.

    D1 (owner decision, CHECKPOINT 11B-3): a differing valid barcode is normally
    a different product, so an accepted edition pair must say WHY it is an
    exception. The marker names the rule, both barcodes and the edition label,
    and the surrounding evidence is left exactly as it was so nothing else a
    reader depends on changes.
    """
    stamped = dict(evidence or {})
    stamped["edition_match"] = {
        "reason": "edition_match_different_barcode",
        "ours_barcode": own_barcode or None,
        "theirs_barcode": their_barcode or None,
        "edition": edition or "not stated",
    }
    return stamped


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
    """Build one match candidate (state is mode-independent).

    The final model (CHECKPOINT 11 section A):
      * a different brand is not the same product and is not persisted;
      * both valid GTINs equal -> accepted; both valid and different -> rejected;
      * otherwise a name score of at least ``RULE_SCORE`` with no hard conflict
        is a pending row the automatic rule may confirm;
      * a hard conflict on a plausible pair is rejected, never queued;
      * a below-threshold pair is not persisted at all.

    Country edition is deliberately not a blocker: one store may name an
    import edition and another may not, and that says nothing about identity.
    Price is never read.
    """
    our_brand = _brand(ours)
    their_brand = _brand(theirs)
    if our_brand and their_brand and our_brand != their_brand:
        return None

    edition = edition_relation(ours, theirs)
    form_conflict = forms_conflict(_title(ours), _title(theirs))
    bundle_conflict = _bundle_conflict(ours, theirs)
    variant_conflict = _variant_conflict(ours, theirs)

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
    evidence["bundle_conflict"] = bundle_conflict
    evidence["variant_conflict"] = variant_conflict
    digest = evidence_hash(evidence)
    base = {
        "own_variant_id": ours.get("id"),
        "store_id": theirs.get("store_id"),
        "offer_id": theirs.get("id"),
        "evidence": evidence,
        "evidence_hash": digest,
        # CHECKPOINT 15: `confidence` and `reason` are NOT NULL with a CHECK on their
        # allowed values, and no database default. Every scoring branch below overrides
        # both, but the defaults were None, so any pair that fell through every branch
        # produced a row the database rejected — first as 23502 (not null), then, once
        # set to an invented word, as 23514 (check constraint) on libertystore.lk.
        # The values here are the WEAKEST tiers the checks actually allow, which is the
        # honest description of "no branch matched".
        "confidence": "name_weak",
        "state": "pending",
        "reason": "weak_name",
        "decision_detail": None,
    }

    # The barcode decides whenever both sides have one: it outranks a title
    # size typo, a shade label and a country edition (A.2).
    if our_gtin and their_gtin:
        if our_gtin != their_gtin:
            # Two different valid barcodes are never the same product. Record
            # the rejection when the pair is plausible enough to be worth
            # keeping; drop the rest so the rejected set does not grow
            # combinatorially across a whole brand.
            plausible = score >= MEDIUM or size_state is not False
            if not plausible:
                return None
            return {
                **base,
                "confidence": "barcode_conflict",
                "state": "rejected",
                "reason": "barcode_conflict",
                "decision_detail": "barcode_conflict",
            }
        return {
            **base,
            "confidence": "barcode_verified",
            "state": "accepted",
            "reason": "barcode",
            "decision_detail": "barcode_match",
        }

    # 0.6a rule 1: the name is identical, but the sizes use different types of
    # unit (a volume against a mass, or a count against an amount). That is a
    # different product, so the pair is never a candidate.
    if exact_name_match(ours, theirs) and unit_type_conflict(ours, theirs):
        return None

    # A hard conflict means two different products. Such a pair is never
    # created: a rejected row per shade pair would grow with the square of the
    # variant count (50 shades is 2,500 rows for one product in one store) and
    # the match table is read whole by the UI. A pair that ALREADY exists and now
    # conflicts is rejected by the automatic rule pass instead.
    if (
        bundle_conflict
        or variant_conflict
        or form_conflict
        or size_state is False
        or numbers_conflict(number_state)
        or supplement_rules.strength_conflict(_title(ours), _title(theirs))
    ):
        return None

    # 0.6: an identical normalised name with an agreeing size is the same
    # product, whatever the fuzzy score says. The fuzzy score only decides the
    # pairs whose names are not identical.
    if exact_name_match(ours, theirs) and size_state is True:
        return {
            **base,
            "confidence": "name_strong",
            "state": "pending",
            "reason": "strong_name",
            "decision_detail": "exact_name",
        }

    # At most one side has a valid GTIN, so the name has to carry the decision.
    if score < RULE_SCORE:
        # Stop persisting new below-threshold candidates (A.7). Existing rows
        # are marked rejected by the rule pass, not deleted.
        return None

    if size_state is None:
        # One side states no size at all: a person has to look, so it stays.
        return {
            **base,
            "confidence": "name_strong",
            "state": "pending",
            "reason": "strong_name",
            "decision_detail": "size_unknown",
        }
    return {
        **base,
        "confidence": "name_strong",
        "state": "pending",
        "reason": "strong_name",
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

    # 0.5b: an offer whose best own variants differ only by country edition, SKU
    # or barcode is one product family. Group our variants by (brand, name, size)
    # so a tie can be recognised without a second pass over every pair.
    by_family: dict[tuple[str, str, tuple[tuple[str, float], ...]], list[dict]] = {}
    for ours in own_list:
        family = edition_family_key(ours)
        if family:
            by_family.setdefault(family, []).append(ours)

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

            # An offer can belong to every own variant of the same family when
            # those variants differ only by edition. The barcode, when present,
            # already picked one above, so a tie is only fanned out when the
            # offer has no barcode of its own to choose with.
            if _gtin(theirs) or _gtin(ours):
                continue
            family = edition_family_key(ours)
            if not family:
                continue
            for sibling in by_family.get(family, []):
                if sibling.get("id") == ours.get("id"):
                    continue
                sibling_candidate = build_candidate(sibling, theirs)
                if sibling_candidate is None:
                    continue
                sibling_candidate["edition_tie"] = True
                sibling_key = candidate_key(sibling_candidate)
                if sibling_key in seen:
                    continue
                seen.add(sibling_key)
                results.append(sibling_candidate)
    return results


def edition_family_key(row: dict[str, Any]) -> str:
    """Brand + normalised name + size, with the country edition excluded.

    Two own variants with the same key are one product family: only the edition,
    the SKU or the barcode tells them apart (0.5b).
    """
    sizes = _sizes(row)
    if not sizes:
        return ""
    name = _canonical(_title(row))
    for token in set(tokenise(_brand(row))):
        name = _drop_token(name, token)
    name = _drop_tokens(name, _size_words(sizes))
    if not name:
        return ""
    size_key = ",".join(
        f"{size.get('unit')}:{float(size.get('value') or 0):g}" for size in sizes
    )
    return f"{_brand(row)}|{name}|{size_key}"


def reconcile_candidate(
    existing: dict[str, Any] | None,
    new: dict[str, Any],
) -> dict[str, Any]:
    """Keep a review decision unless the evidence materially changed.

    A hard-conflict rejection (size, form, number, variant, bundle) is a
    decision about the evidence, so when the evidence changes it goes back to
    pending like any other decision. A barcode rejection is stable while the
    barcode evidence is the same.
    """
    if existing is None:
        return new
    merged = dict(new)
    merged["first_seen_scan_id"] = existing.get("first_seen_scan_id")
    # CHECKPOINT 15: a row that already exists keeps its original `created_at`.
    # `new` comes from the candidate builder, which does not know about the column at
    # all, so without this an evidence change wrote a row with no created_at and the
    # NOT NULL constraint rejected it.
    if existing.get("created_at"):
        merged["created_at"] = existing.get("created_at")
    if existing.get("evidence_hash") == new.get("evidence_hash"):
        for key in ("state", "reason", "confidence", "reviewed_by", "reviewed_at", "review_note", "system_rule"):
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
