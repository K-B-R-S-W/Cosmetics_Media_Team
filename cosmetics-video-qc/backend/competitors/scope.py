"""competitors/scope.py: the ONE rule for "is this competitor shown / counted".

Every screen and every calculation that reads competitor data must go through this
module (or its twin ``frontend/src/lib/competitorScope.js``), so the rule cannot drift.

  * visible  = the brand is Active AND the section switch (social / ads / product
               intel) is ON. Not visible -> hidden everywhere, data kept.
  * counted  = visible AND the brand is Direct. A non-direct ("show only") brand is
               shown but never enters a rank, median, average, benchmark or verdict.

A brand has up to four ``competitors`` rows (one per platform). The Settings page
writes the same switches on every row of a brand; if rows ever disagree the MOST
RESTRICTIVE value wins, so a stray row can never un-hide a hidden brand. The one
exception is Active: a brand is Active while any platform row is active, because one
platform can be switched off alone.

A name with no ``competitors`` row (a competitor that was removed, or an orphan) is
neither visible nor counted: removed means gone.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Iterable

SECTION_SOCIAL = "social"
SECTION_ADS = "ads"
SECTION_PRODUCT_INTEL = "product_intel"

_SWITCH_COLUMN = {
    SECTION_SOCIAL: "show_social",
    SECTION_ADS: "show_ads",
    SECTION_PRODUCT_INTEL: "show_product_intel",
}

COMPETITOR_COLUMNS = "name,is_active,is_own,is_direct,show_social,show_ads,show_product_intel"


def name_key(name: Any) -> str:
    """The comparison key for a brand name: trimmed and lower-cased."""
    return str(name or "").strip().lower()


def _flag(row: dict[str, Any], column: str) -> bool:
    """A missing column (before migration 072) behaves as ON, exactly as before."""
    value = row.get(column)
    return True if value is None else bool(value)


@dataclass(frozen=True)
class CompetitorScope:
    """Brand-name sets (lower-cased) for each section."""

    known: frozenset[str] = frozenset()
    own: frozenset[str] = frozenset()
    visible: dict[str, frozenset[str]] = field(default_factory=dict)
    counted: dict[str, frozenset[str]] = field(default_factory=dict)

    def is_visible(self, name: Any, section: str = SECTION_SOCIAL) -> bool:
        return name_key(name) in self.visible.get(section, frozenset())

    def is_counted(self, name: Any, section: str = SECTION_SOCIAL) -> bool:
        return name_key(name) in self.counted.get(section, frozenset())

    def is_hidden(self, name: Any, section: str = SECTION_SOCIAL) -> bool:
        """A KNOWN brand that is switched off. A name with no row is not hidden."""
        key = name_key(name)
        return key in self.known and key not in self.visible.get(section, frozenset())

    def is_reference_only(self, name: Any, section: str = SECTION_SOCIAL) -> bool:
        """Known and visible but non-direct: shown, never counted."""
        key = name_key(name)
        return key in self.visible.get(section, frozenset()) and key not in self.counted.get(section, frozenset())

    def visible_names(self, section: str = SECTION_SOCIAL) -> list[str]:
        return sorted(self.visible.get(section, frozenset()))

    def counted_names(self, section: str = SECTION_SOCIAL) -> list[str]:
        return sorted(self.counted.get(section, frozenset()))

    def filter_visible(self, rows: Iterable[dict[str, Any]], key: str, section: str = SECTION_SOCIAL) -> list[dict[str, Any]]:
        return [row for row in rows if self.is_visible(row.get(key), section)]

    def filter_counted(self, rows: Iterable[dict[str, Any]], key: str, section: str = SECTION_SOCIAL) -> list[dict[str, Any]]:
        return [row for row in rows if self.is_counted(row.get(key), section)]


def build_scope(rows: Iterable[dict[str, Any]]) -> CompetitorScope:
    """Collapse per-platform ``competitors`` rows into per-brand visibility sets."""
    brands: dict[str, dict[str, Any]] = {}
    for row in rows or []:
        key = name_key(row.get("name"))
        if not key:
            continue
        brand = brands.setdefault(
            key,
            {"active": False, "own": False, "direct": True, "any_row": False,
             SECTION_SOCIAL: True, SECTION_ADS: True, SECTION_PRODUCT_INTEL: True},
        )
        brand["any_row"] = True
        brand["own"] = brand["own"] or bool(row.get("is_own"))
        # A brand is Active while ANY of its platform rows is active: Settings can force one
        # platform off (Spa Ceylon TikTok) without hiding the brand. The brand toggle turns
        # every row off. The switches below still use the most restrictive row.
        brand["active"] = brand["active"] or _flag(row, "is_active")
        brand["direct"] = brand["direct"] and _flag(row, "is_direct")
        for section, column in _SWITCH_COLUMN.items():
            brand[section] = brand[section] and _flag(row, column)

    visible: dict[str, set[str]] = {s: set() for s in _SWITCH_COLUMN}
    counted: dict[str, set[str]] = {s: set() for s in _SWITCH_COLUMN}
    for key, brand in brands.items():
        for section in _SWITCH_COLUMN:
            if brand["active"] and brand[section]:
                visible[section].add(key)
                if brand["direct"]:
                    counted[section].add(key)
    return CompetitorScope(
        known=frozenset(brands),
        own=frozenset(key for key, brand in brands.items() if brand["own"]),
        visible={s: frozenset(v) for s, v in visible.items()},
        counted={s: frozenset(v) for s, v in counted.items()},
    )


def load_scope(db: Any) -> CompetitorScope:
    """Read the ``competitors`` table and build the scope.

    Falls back to the pre-072 column list when the new columns do not exist yet, so a
    database that has not been migrated keeps working exactly as before.
    """
    try:
        rows = db.table("competitors").select(COMPETITOR_COLUMNS).execute().data or []
    except Exception:  # noqa: BLE001 - columns missing before migration 072
        rows = db.table("competitors").select("name,is_active,is_own").execute().data or []
    return build_scope(rows)


def excluded_social_names(db: Any) -> frozenset[str]:
    """Lower-cased names of KNOWN brands kept out of every calculation: switched off
    (Active off, or the Social switch off) or non-direct. A name with no competitors row
    is not listed, so an old alias is never silently dropped. Best effort: a scope that
    cannot be read excludes nothing, exactly as before the switches existed."""
    try:
        scope = load_scope(db)
    except Exception:  # noqa: BLE001
        return frozenset()
    return frozenset(
        key for key in scope.known
        if key not in scope.counted.get(SECTION_SOCIAL, frozenset())
    )


def drop_excluded(rows: Iterable[dict[str, Any]], excluded: frozenset[str], key: str = "competitor_name") -> list[dict[str, Any]]:
    """Rows whose brand is not in ``excluded`` (all rows when nothing is excluded)."""
    if not excluded:
        return list(rows)
    return [row for row in rows if name_key(row.get(key)) not in excluded]
