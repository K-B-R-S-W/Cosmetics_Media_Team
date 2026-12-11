"""Warnings for a saved match that may compare two different things.

Display only. Nothing here changes matching, a match's state or a review
decision: a barcode can be equal and the listing still be a bundle, another
size, an old version or short dated, so a person is told to look.
"""

from __future__ import annotations

import re
from typing import Any

from product_intel import experiments
from product_intel.matching import bundle_conflict_for
from product_intel.normalise import (
    condition_flags,
    parse_sizes,
    size_matches,
    unit_label_relation,
)

_OLD_VERSION = re.compile(r"\bold\s+(?:version|formula(?:tion)?|packag\w*|pack)\b", re.I)
# "Ex2027/05", "EXP: 05/2027", "Expiry 2027-05", "Exp.05/27"
_EXPIRY_DATE = re.compile(
    r"\bex(?:p(?:iry|ires?|d)?)?\s*[.:\-]?\s*"
    r"(?:(?:19|20)\d{2}\s*[/\-.]\s*\d{1,2}|\d{1,2}\s*[/\-.]\s*(?:(?:19|20)\d{2}|\d{2}))(?!\d)",
    re.I,
)
# Multipack wording the matcher's bundle check does not read. Warning only.
_MULTIPACK = re.compile(
    r"\b(?:twin|double|triple)[\s-]*pack\b|\bpack\s*of\s*[2-9]\b|"
    r"\b[2-9]\s*x\s*\d+(?:\.\d+)?\s*(?:ml|g)\b|(?<![\w.])x\s?[2-9](?![\w.%])",
    re.I,
)
# "Damaged Hair Mask" names what it treats, not the state of the stock.
_TREATS_DAMAGE = re.compile(r"\bdamaged\s+(?:hair|skin)\b", re.I)
_PERCENT = re.compile(r"(\d+(?:\.\d+)?)\s*%")
_SPF = re.compile(r"\bspf\s*(\d+)", re.I)

CONDITION_LABELS = {
    "tester": "Tester",
    "sample": "Sample",
    "travel": "Travel size",
    "refill": "Refill",
    "damaged": "Damaged",
    "seal_broken": "Seal broken",
}


def _title(row: dict[str, Any]) -> str:
    parts = [str(row.get("title") or ""), str(row.get("variant_text") or "")]
    return " ".join(part for part in parts if part).strip()


def _sizes(row: dict[str, Any]) -> list[dict[str, Any]]:
    value, unit = row.get("size_value"), row.get("size_unit")
    if value is not None and unit:
        return [{"value": float(value), "unit": unit}]
    return parse_sizes(_title(row))


def _sizes_differ(left: list[dict[str, Any]], right: list[dict[str, Any]]) -> bool:
    """A size warning, unless matching's own unit-label rule calls them one size."""
    if size_matches(left, right) is not False:
        return False
    if experiments.UNIT_LABEL_RULE != "label_noise":
        return True
    relations = {unit_label_relation(a, b) for a in left for b in right}
    return not relations & {"exact", "label_noise"}


def _strengths(pattern: re.Pattern, text: str) -> set[float]:
    return {float(value) for value in pattern.findall(text)}


def suspect_flags(ours: dict[str, Any], theirs: dict[str, Any]) -> list[dict[str, str]]:
    """``[{"code", "label"}]`` for the competitor listing ``theirs``."""
    our_title, their_title = _title(ours), _title(theirs)
    flags: list[tuple[str, str]] = []

    multipack = bool(_MULTIPACK.search(our_title)) != bool(_MULTIPACK.search(their_title))
    if multipack or bundle_conflict_for(ours, theirs):
        flags.append(("bundle", "Bundle vs single"))
    if _sizes_differ(_sizes(ours), _sizes(theirs)):
        flags.append(("size", "Different size"))
    for pattern in (_PERCENT, _SPF):
        left, right = _strengths(pattern, our_title), _strengths(pattern, their_title)
        if left and right and left != right:
            flags.append(("strength", "Different strength"))
            break
    if _OLD_VERSION.search(their_title) and not _OLD_VERSION.search(our_title):
        flags.append(("old_version", "Old version"))
    conditions = condition_flags(_TREATS_DAMAGE.sub(" ", their_title)) - condition_flags(our_title)
    if _EXPIRY_DATE.search(their_title) or "expiry" in conditions:
        flags.append(("expiry", "Expiry dated"))
    flags.extend(
        (code, label) for code, label in CONDITION_LABELS.items() if code in conditions
    )
    return [{"code": code, "label": label} for code, label in flags]
