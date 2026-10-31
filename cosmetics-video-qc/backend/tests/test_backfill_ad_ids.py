from unittest.mock import MagicMock

from competitors.ad_fingerprint import FINGERPRINT_VERSION
from db.backfill_ad_ids import apply_backfill, plan_backfill


def _row(row_id, competitor, identity=None, text="Creative"):
    return {
        "id": row_id,
        "competitor_name": competitor,
        "platform": "meta",
        "ad_archive_id": identity,
        "ad_text": text,
    }


def test_backfill_is_competitor_scoped_and_rekeys_legacy_ids():
    plan = plan_backfill([
        _row("a", "Brand A", "derived_old"),
        _row("b", "Brand B", "derived_old"),
    ])
    assert plan.safe_to_apply
    assert len(plan.mappings) == 2
    assert plan.mappings[0].new_identity != plan.mappings[1].new_identity
    assert FINGERPRINT_VERSION == 2


def test_backfill_preserves_provider_ids_and_fails_closed_on_missing_competitor():
    plan = plan_backfill([
        _row("provider", "", "provider-42"),
        _row("missing", "", None),
    ])
    assert [mapping.row_id for mapping in plan.mappings] == []
    assert plan.missing_competitor == ["missing"]
    assert not plan.safe_to_apply


def test_backfill_reports_same_brand_collision():
    plan = plan_backfill([_row("a", "Brand A"), _row("b", " brand  a ")])
    assert not plan.safe_to_apply
    assert list(plan.collisions.values()) == [["a", "b"]]


def test_backfill_apply_uses_one_atomic_rpc():
    plan = plan_backfill([_row("11111111-1111-1111-1111-111111111111", "Brand A")])
    db = MagicMock()
    db.rpc.return_value.execute.return_value.data = 1
    assert apply_backfill(db, plan) == 1
    db.rpc.assert_called_once_with(
        "apply_competitor_ad_identity_backfill",
        {"p_mappings": [{
            "row_id": "11111111-1111-1111-1111-111111111111",
            "competitor_name": "brand a",
            "platform": "meta",
            "old_identity": None,
            "new_identity": plan.mappings[0].new_identity,
        }]},
    )
    db.table.assert_not_called()
