"""1c.3: what would a re-decide pass do to the 280 pending rows today?

READ ONLY. The pending rows were written by earlier rule versions, so some carry
a reason the current rules no longer produce. This reports exactly what
apply_rules decides NOW for every pending row, so a resync is a measured
operation rather than a guess. Human decisions, equal-barcode accepts and the
review_* owner rows are never touched.
"""

from __future__ import annotations

import json
import sys
from collections import Counter
from pathlib import Path

BACKEND = Path(__file__).resolve().parents[1] / "backend"
sys.path.insert(0, str(BACKEND))

from dotenv import load_dotenv  # noqa: E402

load_dotenv(BACKEND / ".env")

from product_intel import experiments  # noqa: E402
from product_intel import repository as repo  # noqa: E402
from product_intel.auto_rules import apply_rules, candidate_counts  # noqa: E402

OUT = Path("E:/kilo-tmp/checkpoint12")

PROTECTED_DETAILS = {
    "review_owner_audit_wrong",
    "review_unsized_large_gap",
    "review_large_gap_name_only",
    "review_variant_line_word",
    "review_duration_conflict",
    "owner_released",
}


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
    counts = candidate_counts(matches, variants)

    transitions: Counter = Counter()
    rows = []
    for match in matches:
        if str(match.get("state")) != "pending":
            continue
        if str(match.get("reviewed_by") or ""):
            continue
        detail = str(match.get("decision_detail") or "")
        if detail in PROTECTED_DETAILS:
            continue
        ours = variants.get(str(match.get("own_variant_id"))) or {}
        theirs = offers.get(str(match.get("offer_id"))) or {}
        if not ours or not theirs:
            continue
        outcome = apply_rules(match, own_variant=ours, offer=theirs, store_candidates=counts)
        if outcome.action == "none":
            continue
        new_detail = outcome.detail or outcome.reason or "?"
        if outcome.action == "pending" and new_detail == detail:
            continue
        transitions[f"{detail} -> {outcome.action}:{new_detail}"] += 1
        rows.append(
            {
                "match_id": str(match.get("id")),
                "ours": ours.get("title"),
                "theirs": theirs.get("title"),
                "from": detail,
                "to": f"{outcome.action}:{new_detail}",
            }
        )

    payload = {
        "pending_examined": sum(1 for m in matches if str(m.get("state")) == "pending"),
        "protected": sum(
            1
            for m in matches
            if str(m.get("state")) == "pending"
            and str(m.get("decision_detail") or "") in PROTECTED_DETAILS
        ),
        "transitions": dict(transitions),
        "rows_to_change": len(rows),
        "examples": rows[:40],
    }
    OUT.mkdir(parents=True, exist_ok=True)
    path = OUT / "pending_resync.json"
    path.write_text(json.dumps(payload, indent=2, ensure_ascii=False), encoding="utf-8")
    print(json.dumps({k: v for k, v in payload.items() if k != "examples"}, indent=2, ensure_ascii=False))
    print("written", path)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
