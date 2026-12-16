"""Known brand list used to derive a brand from a title (CHECKPOINT 11B 0.2/0.4).

Two sources, in this order:

1. The 31 priority brands, which always exist.
2. Every brand key already stored in the catalogue, which is the real vocabulary
   the stores use. Store names and domains are removed, because "Angels Beauty"
   is a shop, not a brand, and matching it against a title would be wrong.

Spellings are generated from the key plus the raw brand strings that produced it,
so "L'Oreal", "Loreal Paris" and "loreal" all match the same key. Matching is
longest-first, so "Beauty of Joseon" wins over a bare "Beauty".
"""

from __future__ import annotations

import re
from typing import Any, Iterable

from product_intel import company_vocab
from product_intel.normalise import (
    brand_key,
    brand_tables,
    normalise_text,
)
from product_intel.priority_brands import PRIORITY_BRANDS, label_for

# Minimum length for a token to be matched on its own; shorter keys produce false
# hits inside ordinary words.
MIN_KEY_LENGTH = 4

# Minimum rows a key must appear on before it is treated as a brand. A key seen
# once is usually a title fragment the extractor guessed at.
MIN_ROWS_FOR_KNOWN = 5

# Descriptor words that are stored as brand keys by some feeds but are not
# brands. Matching one against a title would invent a brand called "Brightening".
DESCRIPTOR_NOT_BRANDS = {
    "brightening",
    "collagen",
    "hydrating",
    "moisturizing",
    "moisturising",
    "whitening",
    "antiaging",
    "antiace",
    "acnecare",
    "oilcontrol",
    "sunscreen",
    "sunblock",
    "cleansing",
    "exfoliating",
    "repairing",
    "nourishing",
    "soothing",
    "refreshing",
    "purifying",
    "strengthening",
    "volumizing",
    "curlcare",
    "scalpcare",
    "haircare",
    "skincare",
    "bodycare",
    "lipcare",
    "eyecare",
    "set",
    "pack",
    "combo",
    "bundle",
    "kit",
    "gift",
    "sample",
    "travel",
    "mini",
    "new",
}


def _spellings(key: str, raws: Iterable[str]) -> set[str]:
    """Every surface form that should resolve to ``key``."""
    forms = {key}
    for raw in raws:
        text = normalise_text(raw)
        if text:
            forms.add(re.sub(r"[^a-z0-9]+", "", text))
            forms.add(text)
    return {form for form in forms if form}


def build_known_brands(
    rows: Iterable[dict[str, Any]],
) -> list[tuple[str, str, str]]:
    """``(normalised match form, brand key, how to write it)`` longest first.

    ``rows`` are offers or own variants; both carry ``brand_key`` and
    ``brand_raw``.
    """
    raws_by_key: dict[str, list[str]] = {}
    for row in rows:
        key = str(row.get("brand_key") or "").strip()
        if not key:
            continue
        raws_by_key.setdefault(key, []).append(str(row.get("brand_raw") or ""))

    entries: list[tuple[str, str, str]] = []
    other = company_vocab.other_company()
    store_tokens = brand_tables()[1]
    priority = company_vocab.company_brands() if other else [
        (key, label_for(key)) for key, _label in PRIORITY_BRANDS
    ]

    for key, label in priority:
        for form in _spellings(key, [label]):
            entries.append((form, key, label))

    # A brand store sells its own label, so that label is a real brand even
    # though the same words are also the store's name.
    for key in () if other else ("spaceylon", "dove", "nivea", "niveamen"):
        label = label_for(key)
        for form in _spellings(key, [label]):
            entries.append((form, key, label))

    for key, raws in raws_by_key.items():
        # A store name is not a brand even when it is stored as a key.
        if key in store_tokens:
            continue
        if re.sub(r"[^a-z0-9]+", "", key) in store_tokens:
            continue
        # A key seen on very few rows, or a bare product descriptor, is not a
        # brand. Both would otherwise turn a title word into a brand.
        if len(raws) < MIN_ROWS_FOR_KNOWN:
            continue
        if key in DESCRIPTOR_NOT_BRANDS:
            continue
        canonical = brand_key(key) or brand_key(raws[0] if raws else "")
        if not canonical or canonical in store_tokens:
            continue
        if canonical in DESCRIPTOR_NOT_BRANDS:
            continue
        if len(canonical) < MIN_KEY_LENGTH:
            continue
        label = raws[0].strip() if raws and raws[0].strip() else label_for(canonical)
        for form in _spellings(canonical, raws):
            entries.append((form, canonical, label))

    # Longest form first so "beautyofjoseon" is tried before "beauty".
    unique: dict[str, tuple[str, str, str]] = {}
    for form, key, label in entries:
        unique.setdefault(form, (form, key, label))
    return sorted(unique.values(), key=lambda item: (-len(item[0]), item[1]))


def brand_from_title(
    title: Any,
    known: list[tuple[str, str, str]],
    *,
    text: str | None = None,
) -> tuple[str, str] | None:
    """The best known brand in the title.

    Two defects were fixed here (CHECKPOINT 11C 0e.3):

      1. The previous version returned the first form that merely APPEARED
         anywhere in the title. "SKIN1004 Madagascar Centella ..." therefore
         resolved to the brand "centella" and "Vaseline Gluta-Hya Flawless ..."
         to "flawless", because those forms are shorter and were found first
         among equal-length candidates.
      2. It broke ties alphabetically, so the result depended on sort order
         rather than on which brand the title actually leads with.

    The rule now: a form that PREFIXES the title always beats a form found
    later, and among prefixing forms the LONGEST wins ("La Roche-Posay" beats
    "La"). Only when nothing prefixes the title does a contained match count.
    """
    haystack = normalise_text(text if text is not None else title)
    if not haystack:
        return None
    compact = re.sub(r"[^a-z0-9]+", "", haystack)

    def _matches(form: str) -> int:
        """0 = no match, 1 = contained, 2 = prefixes the title."""
        if " " in form:
            if haystack.startswith(form):
                return 2
            if re.search(rf"\b{re.escape(form)}\b", haystack):
                return 1
            return 0
        if compact.startswith(form):
            return 2
        # A compact form must start at a word boundary in the original text, so
        # "anua" does not match inside "manuals".
        if re.search(rf"(?:^|[^a-z0-9]){re.escape(form)}", haystack):
            return 1
        return 0

    best: tuple[int, int, str, str] | None = None
    for form, key, label in known:
        strength = _matches(form)
        if not strength:
            continue
        candidate = (strength, len(form), key, label)
        if best is None or candidate[:2] > best[:2]:
            best = candidate
    if best is None:
        return None
    return best[2], best[3]
