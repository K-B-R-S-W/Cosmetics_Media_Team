"""P29: "active" is the stored flag only, never the request parameter."""
from competitors.apify_client import _normalize_meta_ad


def test_an_inactive_item_stays_inactive():
    ad = _normalize_meta_ad({"adArchiveId": "1", "isActive": False, "pageId": "p"}, "X")
    assert ad["is_active"] is False


def test_an_active_item_is_active():
    ad = _normalize_meta_ad({"adArchiveId": "2", "isActive": True, "pageId": "p"}, "X")
    assert ad["is_active"] is True


def test_a_missing_flag_is_unknown_not_active():
    ad = _normalize_meta_ad({"adArchiveId": "3", "pageId": "p"}, "X")
    assert ad["is_active"] is None
