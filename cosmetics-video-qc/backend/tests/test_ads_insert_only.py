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

def test_ingest_insert_only_never_updates():
    from unittest.mock import patch
    from competitors import ingest_competitor as ing

    db = MagicMock()
    ads = [{"platform": "meta", "competitor_name": "Brand", "ad_archive_id": "a1", "ad_text": "x"}]
    with patch.object(ing, "get_db", return_value=db):
        ing._insert_ads(ads, insert_only=True)
    assert db.table.return_value.upsert.call_args.kwargs["ignore_duplicates"] is True

    db2 = MagicMock()
    with patch.object(ing, "get_db", return_value=db2):
        ing._insert_ads(ads)
    assert db2.table.return_value.upsert.call_args.kwargs["ignore_duplicates"] is False


def test_tiktok_store_passes_the_flag():
    from unittest.mock import patch
    from competitors import tiktok_ads as tt

    db = MagicMock()
    ad = {"competitor_name": "Brand", "ad_archive_id": "a1"}
    with patch("competitors.ad_capture._upsert_ad", return_value="id-1") as upsert, \
         patch("competitors.ad_capture._insert_ad_snapshot"):
        tt.store_ads(db, [ad], capture_id="c", insert_only=True)
    assert upsert.call_args.kwargs["insert_only"] is True


def test_google_and_adyntel_accept_the_flag():
    import inspect
    from competitors import google_ads, adyntel_tiktok

    assert "insert_only" in inspect.signature(google_ads.sweep).parameters
    assert "insert_only" in inspect.signature(adyntel_tiktok.run).parameters
