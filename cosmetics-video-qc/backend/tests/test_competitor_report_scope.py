"""A non-direct (reference-only) brand never enters a report's rank, verdict inputs or PDF rank."""

from __future__ import annotations

from competitors.progress import rank_competitors
from intelligence.ads_verdict import compact_facts, fallback_verdict


def _facts(reference: bool) -> dict:
    def row(cid, name, followers, **extra):
        return {
            "competitor_id": cid, "name": name,
            "followers": {"instagram": {"latest": followers, "previous": followers - 10, "change_previous": {"absolute": 10, "percent": 1.0}}},
            "ads": {"active": 3, "kept": 3}, **extra,
        }
    return {"competitors": [
        row("1", "Alpha", 500), row("2", "Beta", 300),
        row("3", "Giant", 900_000, **({"reference_only": True} if reference else {})),
    ]}


def _ranks(facts):
    return {r["name"]: r["rank"] for r in rank_competitors(facts, None)["rows"]}


def test_a_reference_only_brand_is_not_ranked_and_does_not_move_others():
    assert _ranks(_facts(False))["Giant"] == 1
    ranks = _ranks(_facts(True))
    assert "Giant" not in ranks
    # Identical to a report that never contained the brand at all.
    without = _facts(False)
    without["competitors"] = [c for c in without["competitors"] if c["name"] != "Giant"]
    assert ranks == _ranks(without)


def test_the_verdict_input_and_fallback_skip_a_reference_only_brand():
    facts = _facts(True)
    names = [row["name"] for row in compact_facts(facts)["competitors"]]
    assert names == ["Alpha", "Beta"]
    assert "Giant" not in str(fallback_verdict({**facts, "ranking": rank_competitors(facts, None)}))
