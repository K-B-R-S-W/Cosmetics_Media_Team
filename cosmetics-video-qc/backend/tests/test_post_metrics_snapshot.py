"""P26: a worker id must never be written into the UUID scraper_run_id column."""

from competitors.post_metrics import snapshot_row


def test_a_non_uuid_run_id_is_stored_as_null():
    row = snapshot_row({"platform": "instagram", "competitor_name": "X"}, post_id="p1", source="scan", run_id="DEATHSEC-unknownboot-1")
    assert row["scraper_run_id"] is None


def test_a_uuid_run_id_is_kept():
    value = "123e4567-e89b-12d3-a456-426614174000"
    row = snapshot_row({"platform": "instagram"}, post_id="p1", source="scan", run_id=value)
    assert row["scraper_run_id"] == value
