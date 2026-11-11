"""P34: insert_only never touches an existing ad row."""

from unittest.mock import MagicMock

from competitors.ad_capture import _upsert_ad


def _db():
    db = MagicMock()
    db.table.return_value.select.return_value.eq.return_value.eq.return_value.limit.return_value.execute.return_value.data = [{"id": "existing"}]
    return db


def test_insert_only_uses_ignore_duplicates():
    db = _db()
    ad = {"ad_archive_id": "a1", "source": "meta_ad_library"}
    _upsert_ad(db, "Brand", "meta", ad, "2026-11-11T00:00:00Z", insert_only=True)
    kwargs = db.table.return_value.upsert.call_args.kwargs
    assert kwargs["ignore_duplicates"] is True


def test_default_still_refreshes():
    db = _db()
    ad = {"ad_archive_id": "a1", "source": "meta_ad_library"}
    _upsert_ad(db, "Brand", "meta", ad, "2026-11-11T00:00:00Z")
    kwargs = db.table.return_value.upsert.call_args.kwargs
    assert kwargs["ignore_duplicates"] is False
