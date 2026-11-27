"""Opt-in rule changes for CHECKPOINT 11B-2 (Step 0b).

Every switch here defaults to the CURRENT live behaviour. The worker and the
apply script never set them, so nothing in production changes until the owner
approves a switch and it is flipped in one place. The dry-run scripts and the
Step 0b tests set them explicitly.

    UNIT_LABEL_RULE       "legacy"      g-vs-ml is a different product
                          "label_noise" same numbers within 10% are compatible
    TITLE_NORMALISATION   "v1"          current canonical name and score tokens
                          "v2"          + fused words, "+", British spellings,
                                        equivalent (1.69 fl oz) size suffixes
    BUNDLE_SET_RULE       False         current set/kit marker rule only
                          True          + product-type set comparison and pack
                                        markers (0b.5)
"""

from __future__ import annotations

UNIT_LABEL_RULE = "legacy"
TITLE_NORMALISATION = "v1"
BUNDLE_SET_RULE = False


def set_flags(
    *,
    unit_label_rule: str | None = None,
    title_normalisation: str | None = None,
    bundle_set_rule: bool | None = None,
) -> None:
    """Set the opt-in switches (used by dry runs and tests only)."""
    global UNIT_LABEL_RULE, TITLE_NORMALISATION, BUNDLE_SET_RULE
    if unit_label_rule is not None:
        UNIT_LABEL_RULE = unit_label_rule
    if title_normalisation is not None:
        TITLE_NORMALISATION = title_normalisation
    if bundle_set_rule is not None:
        BUNDLE_SET_RULE = bundle_set_rule
