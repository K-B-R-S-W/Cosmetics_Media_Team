"""Opt-in rule changes for Product Intel, with the CURRENT approved defaults.

WHY THE DEFAULTS ARE NO LONGER "legacy"
    The switches below were introduced so that no rule changed without the owner's
    approval: every one defaulted to the OLD behaviour so the worker could not
    change a decision on its own. Those approvals have since been given and the
    rules have been applied to the live data:

        unit-label rule    owner D2 / D3   (CHECKPOINT 11B-3)
        v2 normalisation   owner D2        (11B-3)
        bundle set rule    owner D2        (11B-3)
        edition rule       owner D1 + D7/D8, tranche C (11B-4)
        descriptor rule    owner D8, tranche C         (11B-4)

    Leaving the defaults at "legacy" after that would mean the NEXT SCAN re-decided
    1,439 accepted matches with rules the owner replaced, silently undoing
    checkpoint 11B-4 through 11C. So the defaults now match what is applied. The
    switches remain so a test or a dry run can still force the old behaviour.

    Nothing here is a rule change: it makes the worker agree with the data.
"""

from __future__ import annotations

UNIT_LABEL_RULE = "label_noise"
TITLE_NORMALISATION = "v2"
BUNDLE_SET_RULE = True
EDITION_MATCH_RULE = True
DESCRIPTOR_MATCH_RULE = True


def set_flags(
    *,
    unit_label_rule: str | None = None,
    title_normalisation: str | None = None,
    bundle_set_rule: bool | None = None,
    edition_match_rule: bool | None = None,
    descriptor_match_rule: bool | None = None,
) -> None:
    """Override the switches (tests, dry runs and the apply scripts only)."""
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


def reset_flags() -> None:
    """Restore the approved defaults (used by tests to undo an override)."""
    global UNIT_LABEL_RULE, TITLE_NORMALISATION, BUNDLE_SET_RULE, EDITION_MATCH_RULE
    global DESCRIPTOR_MATCH_RULE
    UNIT_LABEL_RULE = "label_noise"
    TITLE_NORMALISATION = "v2"
    BUNDLE_SET_RULE = True
    EDITION_MATCH_RULE = True
    DESCRIPTOR_MATCH_RULE = True
