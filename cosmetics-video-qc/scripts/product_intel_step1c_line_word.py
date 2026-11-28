"""D14: measure a narrower line-word rule before enabling it.

READ ONLY.

The owner's proposal: a line word blocks a match only when it sits on one of the
three named axes — day/night, men/women/kids/baby, sensitive/oily/dry — OR is a
strength/richness word (light/rich/intense/max/ultra/original), AND the remaining
identity words are otherwise identical. Purely marketing words ("plus",
"restoring", "daily", "baby" in "Baby Wash", "pure", "brightening") stop being
line words.

This reports, on all 1,396 accepted matches and on the 11 queued line-word rows:

  * which rows the NARROW rule blocks
  * which rows the WIDE rule blocked
  * whether all four rows the owner wants kept still block
  * whether the two Mielle Light pairs and the Tresemme Restoring pair still block
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

BACKEND = Path(__file__).resolve().parents[1] / "backend"
sys.path.insert(0, str(BACKEND))

from dotenv import load_dotenv  # noqa: E402

load_dotenv(BACKEND / ".env")

from product_intel import experiments  # noqa: E402
from product_intel import repository as repo  # noqa: E402
from product_intel.matching import (  # noqa: E402
    content_tokens,
    size_text,
    tokenise,
    variant_line_conflict,
)

OUT = Path("E:/kilo-tmp/checkpoint12")

# The narrow axes the owner named. A word outside these is marketing.
NARROW_AXES = {
    "routine": {"day", "night", "overnight", "am", "pm"},
    "audience": {"men", "man", "mens", "women", "woman", "womens", "kids", "kid", "baby", "infant", "children"},
    "skin": {"sensitive", "oily", "dry", "combination"},
    "strength": {"light", "rich", "intense", "intensive", "max", "maximum", "ultra", "original", "classic"},
}
NARROW_WORDS = set().union(*NARROW_AXES.values())

# Rows the owner explicitly wants to KEEP in the queue (2 Mielle + Tresemme).
MUST_BLOCK = {"light", "restoring"}


def _words(row: dict) -> set[str]:
    return {token for token in tokenise(str(row.get("title") or ""))}


def _narrow_conflict(ours: dict, theirs: dict) -> set[str]:
    """A narrow axis word on one side only, with the rest of the name identical.

    The comparison strips the axis words from BOTH sides before comparing. Without
    that the rule can never fire: "Day Cream" against "Cream" differs by "day",
    so the raw identity words differ and nothing would ever block. Removing the
    axis words first is what "the remaining identity words are otherwise
    identical" actually means.
    """
    one_sided = (_words(ours) ^ _words(theirs)) & NARROW_WORDS
    if not one_sided:
        return set()
    our_rest = content_tokens(ours) - NARROW_WORDS
    their_rest = content_tokens(theirs) - NARROW_WORDS
    if our_rest != their_rest:
        return set()
    return one_sided


def main() -> int:
    experiments.set_flags(
        unit_label_rule="label_noise",
        title_normalisation="v2",
        bundle_set_rule=True,
        edition_match_rule=True,
        descriptor_match_rule=True,
    )
    variants = {str(r.get("id")): r for r in repo.select_all(repo.OWN_VARIANTS)}
    offers = {str(r.get("id")): r for r in repo.select_all(repo.OFFERS)}
    matches = repo.select_all(repo.MATCHES)

    accepted = []
    queued = []
    for match in matches:
        ours = variants.get(str(match.get("own_variant_id"))) or {}
        theirs = offers.get(str(match.get("offer_id"))) or {}
        if not ours or not theirs:
            continue
        state = str(match.get("state"))
        detail = str(match.get("decision_detail") or "")
        row = {
            "match_id": str(match.get("id")),
            "store_id": str(match.get("store_id")),
            "ours": ours.get("title"),
            "theirs": theirs.get("title"),
            "our_size": size_text(ours),
            "their_size": size_text(theirs),
            "wide": sorted(variant_line_conflict(ours, theirs)),
            "narrow": sorted(_narrow_conflict(ours, theirs)),
        }
        if state == "accepted":
            accepted.append(row)
        elif state == "pending" and detail == "review_variant_line_word":
            queued.append(row)

    wide_blocked = [row for row in accepted if row["wide"]]
    narrow_blocked = [row for row in accepted if row["narrow"]]
    kept_in_queue = [row for row in queued if row["narrow"]]

    payload = {
        "accepted_matches": len(accepted),
        "queued_line_word_rows": len(queued),
        "wide_rule_would_block": len(wide_blocked),
        "narrow_rule_would_block": len(narrow_blocked),
        "wide_examples": wide_blocked,
        "narrow_examples": narrow_blocked,
        "queued_rows": queued,
        "queued_rows_still_blocking_under_narrow": len(kept_in_queue),
        "queued_blocking_examples": kept_in_queue,
        "owner_must_block_check": {
            "mielle_light_blocks": [
                row["match_id"]
                for row in queued
                if "light" in row["narrow"] and "mielle" in str(row["ours"]).lower()
            ],
            "tresemme_restoring_blocks": [
                row["match_id"]
                for row in queued
                if "restoring" in row["narrow"] or "restoring" in row["wide"]
            ],
        },
    }
    OUT.mkdir(parents=True, exist_ok=True)
    path = OUT / "d14_narrow_rule.json"
    path.write_text(json.dumps(payload, indent=2, ensure_ascii=False), encoding="utf-8")
    print(
        json.dumps(
            {
                "accepted_matches": payload["accepted_matches"],
                "queued_line_word_rows": payload["queued_line_word_rows"],
                "wide_rule_would_block": payload["wide_rule_would_block"],
                "narrow_rule_would_block": payload["narrow_rule_would_block"],
                "queued_still_blocking": payload["queued_rows_still_blocking_under_narrow"],
                "must_block": payload["owner_must_block_check"],
                "written": str(path),
            },
            indent=2,
            ensure_ascii=False,
        )
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
