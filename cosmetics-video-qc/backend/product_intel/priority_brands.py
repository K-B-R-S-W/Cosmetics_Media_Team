"""The editable priority brand list (CHECKPOINT 11 C.2 and C.3).

Brand Presence shows these brands by default. The stored copy lives in
public.settings under ``product_intel_priority_brands``; this tuple is the
fallback when the key is absent, and the seed the script writes the first time.

The keys are the canonical ``brand_key`` values the matcher produces, so a brand
row and a priority entry always agree.
"""

from __future__ import annotations

PRIORITY_BRANDS: tuple[tuple[str, str], ...] = (
    ("anua", "Anua"),
    ("arencia", "Arencia"),
    ("aveeno", "Aveeno"),
    ("axisy", "AXIS-Y"),
    ("cantu", "Cantu"),
    ("centella", "Centella"),
    ("centellian24", "Centellian24"),
    ("cerave", "CeraVe"),
    ("cetaphil", "Cetaphil"),
    ("cosrx", "COSRX"),
    ("dralthea", "Dr.Althea"),
    ("garnier", "Garnier"),
    ("glutawhite", "Gluta White"),
    ("jovees", "Jovees"),
    ("keune", "Keune"),
    ("ksecret", "K-Secret"),
    ("larocheposay", "La Roche-Posay"),
    ("loreal", "Loreal"),
    ("medicube", "Medicube"),
    ("mielle", "Mielle"),
    ("neutrogena", "Neutrogena"),
    ("nivea", "Nivea"),
    ("ogx", "OGX"),
    ("olay", "Olay"),
    ("olifair", "Olifair"),
    ("palmers", "Palmers"),
    ("savol", "Savol"),
    ("stives", "St. Ives"),
    ("theordinary", "The Ordinary"),
    ("tresemme", "Tresemme"),
    ("vaseline", "Vaseline"),
)

DEFAULT_PRIORITY_BRANDS: tuple[str, ...] = tuple(key for key, _label in PRIORITY_BRANDS)
PRIORITY_BRAND_LABELS: dict[str, str] = {key: label for key, label in PRIORITY_BRANDS}


def label_for(key: str) -> str:
    """The display name for a priority key, falling back to a title-cased key."""
    if key in PRIORITY_BRAND_LABELS:
        return PRIORITY_BRAND_LABELS[key]
    return " ".join(part.capitalize() for part in key.split("-") if part)
