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
    EDITION_MATCH_RULE    False         differing valid barcodes always mean a
                                        different product (current behaviour)
                          True          D1: a differing pair is the same product
                                        with an edition badge when every D1
                                        condition holds
    DESCRIPTOR_MATCH_RULE False         only identical names may be accepted by
                                        the exact-name rule
                          True          D8: a descriptor-only difference at
                                        score >= 0.86 may be accepted when every
                                        hard check holds
"""

from __future__ import annotations

UNIT_LABEL_RULE = "legacy"
TITLE_NORMALISATION = "v1"
BUNDLE_SET_RULE = False
EDITION_MATCH_RULE = False
DESCRIPTOR_MATCH_RULE = False


def set_flags(
    *,
    unit_label_rule: str | None = None,
    title_normalisation: str | None = None,
    bundle_set_rule: bool | None = None,
    edition_match_rule: bool | None = None,
    descriptor_match_rule: bool | None = None,
) -> None:
    """Set the opt-in switches (used by dry runs, the apply script and tests)."""
    global UNIT_LABEL_RULE, TITLE_NORMALISATION, BUNDLE_SET_RULE, EDITION_MATCH_RULE
    global DESCRIPTOR_MATCH_RULE
    if unit_label_rule is not None:
        UNIT_LABEL_RULE = unit_label_rule
    if title_normalisation is not None:
        TITLE_NORMALISATION = title_normalisation
    if bundle_set_rule is not None:
        BUNDLE_SET_RULE = bundle_set_rule
    if edition_match_rule is not None:
        EDITION_MATCH_RULE = edition_match_rule
    if descriptor_match_rule is not None:
        DESCRIPTOR_MATCH_RULE = descriptor_match_rule
