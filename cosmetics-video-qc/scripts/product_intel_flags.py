"""CHECKPOINT 11B-3 status: confirm the live rule flags are the ones actually applied."""

from __future__ import annotations

import sys
from pathlib import Path

BACKEND = Path(__file__).resolve().parents[1] / "backend"
sys.path.insert(0, str(BACKEND))

from product_intel import experiments  # noqa: E402

print(
    {
        "unit_label_rule": experiments.UNIT_LABEL_RULE,
        "title_normalisation": experiments.TITLE_NORMALISATION,
        "bundle_set_rule": experiments.BUNDLE_SET_RULE,
        "edition_match_rule": experiments.EDITION_MATCH_RULE,
        "descriptor_match_rule": experiments.DESCRIPTOR_MATCH_RULE,
    }
)
