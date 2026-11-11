"""P6 STEP 1e — one organic scan records per competitor+platform results."""

from unittest.mock import patch

from competitors import ingest_competitor as ingest


class _FakeDb:
    def __init__(self):
        self.inserts = []
        self.updates = []
        self._table = None
        self._update = None

    def table(self, name):
        self._table = name
        return self

    def insert(self, row):
        self.inserts.append((self._table, row))
        return self

    def update(self, row):
        self._update = row
        return self

    def eq(self, *_args, **_kwargs):
        return self

    def select(self, *_args, **_kwargs):
        return self

    def limit(self, *_args, **_kwargs):
        return self

    def execute(self):
        if self._update is not None:
            self.updates.append((self._table, self._update))
            self._update = None
        return type("R", (), {"data": []})()


def test_scan_records_posts_added_skipped_and_error_per_target():
    db = _FakeDb()
    targets = [
        {"platform": "instagram", "handle": "https://instagram.com/a", "name": "Brand A"},
        {"platform": "facebook", "handle": "https://facebook.com/b", "name": "Brand B"},
    ]

    def fake_ingest(platform, handle, _n, **_kwargs):
        if platform == "facebook":
            return {"added": 0, "error": "provider timeout", "run_id": None,
                    "skipped": False, "fetched": 0, "skipped_items": 0}
        return {"added": 2, "error": None, "run_id": None,
                "skipped": False, "fetched": 3, "skipped_items": 1}

    with patch.object(ingest, "_active_targets", return_value=targets), \
         patch.object(ingest, "ingest_competitor", side_effect=fake_ingest), \
         patch.object(ingest, "_ping_account_progress"), \
         patch.object(ingest, "get_db", return_value=db):
        result = ingest.ingest_all_active_competitors(n=5, force=True, batch_run_id="run-1")

    assert result["posts_added"] == 2
    assert result["errors"] == ["Brand B (facebook/@https://facebook.com/b): provider timeout"]
    assert result["per_target"] == [
        {"competitor": "Brand A", "platform": "instagram", "account": "https://instagram.com/a",
         "posts_added": 2, "posts_skipped": 1, "ads_added": 0, "skipped": False, "error": None},
        {"competitor": "Brand B", "platform": "facebook", "account": "https://facebook.com/b",
         "posts_added": 0, "posts_skipped": 0, "ads_added": 0, "skipped": False,
         "error": "provider timeout"},
    ]

    # The caller's queued row is reused, not duplicated, and carries the details.
    assert db.inserts == []
    assert len(db.updates) == 1
    _table, payload = db.updates[0]
    assert _table == "scraper_runs"
    assert payload["details"]["per_target"] == result["per_target"]
    assert payload["status"] == "partial"


def test_scan_does_not_overwrite_a_frontend_run_source():
    db = _FakeDb()
    targets = [{"platform": "tiktok", "handle": "https://tiktok.com/@a", "name": "Brand A"}]
    with patch.object(ingest, "_active_targets", return_value=targets), \
         patch.object(ingest, "ingest_competitor", return_value={
             "added": 1, "error": None, "run_id": None, "skipped": False,
             "fetched": 1, "skipped_items": 0,
         }), \
         patch.object(ingest, "_ping_account_progress"), \
         patch.object(ingest, "get_db", return_value=db):
        ingest.ingest_all_active_competitors(n=5, force=True, batch_run_id="frontend-run")

    _table, payload = db.updates[0]
    assert "source" not in payload
