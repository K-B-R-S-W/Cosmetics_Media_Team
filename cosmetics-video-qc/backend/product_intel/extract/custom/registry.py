"""Which module reads a custom store: the registered original, or the generic reader."""

from __future__ import annotations

from product_intel.extract.custom import beautyharbour, generic, healthguard, hibeauty, unionchemists, vitawell, watsans

REGISTERED = {
    "beautyharbour.lk": beautyharbour,
    "watsans.lk": watsans,
    "hibeauty.lk": hibeauty,
    "vitawell.lk": vitawell,
    "healthguard.lk": healthguard,
    "unionchemistspharmacy.lk": unionchemists,
}


def module_for(domain: str):
    """The original module for a registered store, else the generic reader."""
    return REGISTERED.get(str(domain or "").lower(), generic)
