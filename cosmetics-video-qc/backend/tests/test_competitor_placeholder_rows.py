"""Settings stores a website-only brand as a ``website`` row and a cleared link as
``removed:<platform>``. Neither is a social account, so neither is a scrape target."""

from unittest.mock import MagicMock, patch

from competitors import ingest_competitor


def test_placeholder_and_removed_rows_are_not_scrape_targets():
    rows = [
        {"name": "Healthguard", "platform": "website", "handle": "healthguard.lk", "profile_url": None},
        {"name": "Healthguard", "platform": "removed:facebook", "handle": "https://facebook.com/old", "profile_url": "https://facebook.com/old"},
        {"name": "Essentials", "platform": "instagram", "handle": "https://www.instagram.com/essentials.lk", "profile_url": "https://www.instagram.com/essentials.lk"},
    ]
    db = MagicMock()
    db.table.return_value.select.return_value.eq.return_value.execute.return_value.data = rows
    with patch.object(ingest_competitor, "get_db", return_value=db), \
         patch.object(ingest_competitor, "_without_own_accounts", side_effect=lambda targets: targets):
        targets = ingest_competitor._active_targets()
    assert [(t["name"], t["platform"]) for t in targets] == [("Essentials", "instagram")]
