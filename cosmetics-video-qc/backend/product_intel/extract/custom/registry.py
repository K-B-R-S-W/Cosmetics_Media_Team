"""Which module reads a custom store: the registered original, or the generic reader."""

from __future__ import annotations

from product_intel.extract.custom import beautyharbour, generic, hibeauty, watsans

REGISTERED = {
    "beautyharbour.lk": beautyharbour,
    "watsans.lk": watsans,
    "hibeauty.lk": hibeauty,
}


def module_for(domain: str):
    """The original module for the three registered stores, else the generic reader."""
    return REGISTERED.get(str(domain or "").lower(), generic)
