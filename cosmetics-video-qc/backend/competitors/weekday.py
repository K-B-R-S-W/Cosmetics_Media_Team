"""One weekday vocabulary for the competitor schedule.

Numeric values follow cron: 0 = Sunday, 1 = Monday, ... 6 = Saturday. Names and
abbreviations are case-insensitive and trimmed. This module is the only parser;
the tick and the long-running scheduler both use it.
"""
from __future__ import annotations

WEEKDAY_NAMES = (
    "sunday",
    "monday",
    "tuesday",
    "wednesday",
    "thursday",
    "friday",
    "saturday",
)

_ALIASES = {
    "sun": 0,
    "sunday": 0,
    "mon": 1,
    "monday": 1,
    "tue": 2,
    "tues": 2,
    "tuesday": 2,
    "wed": 3,
    "wednesday": 3,
    "thu": 4,
    "thur": 4,
    "thurs": 4,
    "thursday": 4,
    "fri": 5,
    "friday": 5,
    "sat": 6,
    "saturday": 6,
}


def normalize_weekday(value: object) -> int | None:
    """Return the cron weekday (0=Sunday) or None when the value is unknown."""
    if isinstance(value, bool) or value is None:
        return None
    if isinstance(value, int):
        return value if 0 <= value <= 6 else None
    text = str(value).strip().lower()
    if not text:
        return None
    if text.isdigit():
        number = int(text)
        return number if 0 <= number <= 6 else None
    return _ALIASES.get(text)


def weekday_name(value: int) -> str:
    """The lowercase name the ``schedule`` library exposes as an attribute."""
    return WEEKDAY_NAMES[value]


def to_python_weekday(value: int) -> int:
    """Convert a cron weekday to ``datetime.weekday()`` (0=Monday)."""
    return (value - 1) % 7
