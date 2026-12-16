"""How supplement titles state strength and pack size.

In beauty titles "500mg" is a pack size. In supplement titles it is the strength of one
dose, and the pack size is the number of capsules, gummies or sachets. These rules apply
only to a company other than the original one; the original catalogue keeps the generic
size handling unchanged.
"""

from __future__ import annotations

import re
from typing import Any

from product_intel import company_vocab

_STRENGTH_RE = re.compile(
    r"(?<![a-z0-9.])(\d{1,3}(?:,\d{3})+|\d+(?:\.\d+)?)\s*"
    r"(mg|mcg|ug|i\.?u\.?|billion)(?![a-z0-9])",
    re.I,
)
_COUNT_RE = re.compile(
    r"(?<![a-z0-9.])(\d+)\s*(?:"
    r"(?:(?:veg(?:an|gie|etarian)?|soft)\s*)?(?:soft\s*gels?|gel\s*caps?|v?caps(?:ules?)?|capsules?|caplets?)"
    r"|(?:chewable\s*)?(?:tablets?|tabs?)|chewables?|gummies|gummy|sachets?|sticks?|servings?"
    r"|'?s)(?![a-z0-9])",
    re.I,
)
_POUND_RE = re.compile(r"(?<![a-z0-9.])(\d+(?:\.\d+)?)\s*(?:lbs?|pounds?)(?![a-z0-9])", re.I)


def active() -> bool:
    return company_vocab.other_company()


def _strength(match: re.Match[str]) -> tuple[str, float]:
    number = float(match.group(1).replace(",", ""))
    unit = match.group(2).lower().replace(".", "")
    if unit == "mg":
        return "mcg", number * 1000
    if unit == "ug":
        return "mcg", number
    return unit, number


def _packs(value: str) -> str:
    value = _COUNT_RE.sub(r" \1 count ", value)
    return _POUND_RE.sub(lambda m: f" {float(m.group(1)) * 453.592:.0f} g ", value)


def size_text(value: str) -> str:
    """Text for size parsing: strengths removed, pack sizes in units the parser knows."""
    if not active():
        return value
    return _packs(_STRENGTH_RE.sub(" ", value))


def name_text(value: str) -> str:
    """Text for name comparison: the strength stays in the name, spelled one way."""
    if not active():
        return value

    def token(match: re.Match[str]) -> str:
        kind, amount = _strength(match)
        return f" {kind}{amount:g} ".replace(".", "p").replace("+", "")

    return _packs(_STRENGTH_RE.sub(token, value))


def strengths(text: Any) -> dict[str, frozenset[float]]:
    found: dict[str, set[float]] = {}
    for match in _STRENGTH_RE.finditer(str(text or "")):
        kind, amount = _strength(match)
        found.setdefault(kind, set()).add(amount)
    return {kind: frozenset(values) for kind, values in found.items()}


def strength_conflict(ours: Any, theirs: Any) -> bool:
    """Both titles state the same kind of strength, and the amounts differ."""
    if not active():
        return False
    left, right = strengths(ours), strengths(theirs)
    return any(left[kind] != right[kind] for kind in left.keys() & right.keys())


def strength_one_sided(ours: Any, theirs: Any) -> bool:
    """Exactly one of the two titles states a strength."""
    if not active():
        return False
    return bool(strengths(ours)) != bool(strengths(theirs))


_INGREDIENTS = (
    "ashwagandha", "biotin", "calcium", "collagen", "creatine", "glucosamine", "glutathione",
    "hyaluronic", "iron", "keratin", "magnesium", "probiotic", "selenium", "turmeric", "zinc",
)
_INGREDIENT_RE = re.compile(rf"(?<![a-z])({'|'.join(_INGREDIENTS)})s?(?![a-z])", re.I)


def one_sided_ingredients(ours: Any, theirs: Any) -> list[str]:
    """Main ingredients named in exactly one of the two titles."""
    if not active():
        return []
    left = {m.lower() for m in _INGREDIENT_RE.findall(str(ours or ""))}
    right = {m.lower() for m in _INGREDIENT_RE.findall(str(theirs or ""))}
    return sorted(left ^ right)


_TABLET_RE = re.compile(r"(?<![a-z])(?:tablets?|tabs?|caplets?)(?![a-z])", re.I)
_CAPSULE_RE = re.compile(r"(?<![a-z])(?:v?caps(?:ules?)?|capsules?|soft\s*gels?|gel\s*caps?)(?![a-z])", re.I)


def form_disagrees(ours: Any, theirs: Any) -> bool:
    """One title says tablets and the other says capsules."""
    if not active():
        return False

    def form(title: Any) -> str | None:
        tablet = bool(_TABLET_RE.search(str(title or "")))
        capsule = bool(_CAPSULE_RE.search(str(title or "")))
        if tablet == capsule:
            return None
        return "tablet" if tablet else "capsule"

    left, right = form(ours), form(theirs)
    return left is not None and right is not None and left != right


_WEIGHT_OR_VOLUME_RE = re.compile(r"(?<![a-z0-9.])\d+(?:\.\d+)?\s*(?:kg|g|gms?|grams?|ml|l|oz)(?![a-z])", re.I)


def pack_unstated(ours: Any, theirs: Any) -> bool:
    """Our title states how much is in the pack and theirs does not say at all."""
    if not active():
        return False

    def stated(title: Any) -> bool:
        text = _packs(_STRENGTH_RE.sub(" ", str(title or "").lower()))
        return bool(re.search(r"\d+ count", text) or _WEIGHT_OR_VOLUME_RE.search(text))

    return stated(ours) and not stated(theirs)
