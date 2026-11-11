"""P26: Google Ads Transparency targets can be limited to own brands or one domain."""

from unittest.mock import MagicMock

from competitors.google_ads import _targets


def _db(rows):
    table = MagicMock()
    table.select.return_value = table
    table.execute.return_value = MagicMock(data=rows)
    db = MagicMock()
    db.table.return_value = table
    return db


ROWS = [
    {"id": "1", "name": "Cosmetics.lk", "website_domain": "cosmetics.lk", "alternate_domains": [], "is_active": True, "is_own": True},
    {"id": "2", "name": "Spa Ceylon", "website_domain": "spaceylon.com", "alternate_domains": [], "is_active": True, "is_own": False},
]


def test_only_own_keeps_only_is_own_rows():
    targets = _targets(_db(ROWS), only_own=True)
    assert [target["name"] for target in targets] == ["Cosmetics.lk"]


def test_domain_filter_keeps_only_that_domain():
    targets = _targets(_db(ROWS), domain_filter="cosmetics.lk")
    assert [target["name"] for target in targets] == ["Cosmetics.lk"]


def test_only_own_with_domain_matches_one_target():
    targets = _targets(_db(ROWS), only_own=True, domain_filter="cosmetics.lk")
    assert len(targets) == 1
    assert targets[0]["domains"][0] == "cosmetics.lk"
