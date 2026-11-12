"""V5 H1: an ads-only scheduled run never calls the organic ingest."""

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

    def select(self, *_args, **_kwargs):
        return self

    def eq(self, *_args, **_kwargs):
        return self

    def limit(self, *_args, **_kwargs):
        return self

    def execute(self):
        if self._update is not None:
            self.updates.append((self._table, self._update))
            self._update = None
        return type("R", (), {"data": []})()


def test_ads_only_skips_posts_but_still_captures_ads():
    db = _FakeDb()
    targets = [
        {"platform": "instagram", "handle": "https://instagram.com/a", "name": "Brand A"},
    ]

    with patch.object(ingest, "_active_targets", return_value=targets), \
         patch.object(ingest, "get_db", return_value=db), \
         patch.object(ingest, "ingest_competitor") as posts, \
         patch.object(ingest, "ingest_competitor_ads", return_value={
             "added": 4, "error": None, "run_id": None, "quota_exhausted": False,
         }) as ads, \
         patch.object(ingest, "_ping_account_progress"):
        result = ingest.ingest_all_active_competitors(
            n=30,
            include_posts=False,
            include_ads=True,
            batch_run_id="ads-run",
        )

    posts.assert_not_called()
    ads.assert_called_once()
    assert result["posts_added"] == 0
    assert result["ads_added"] == 4
    assert result["per_target"][0]["ads_added"] == 4


def test_include_posts_defaults_to_true_for_existing_callers():
    db = _FakeDb()
    targets = [
        {"platform": "tiktok", "handle": "https://tiktok.com/@a", "name": "Brand A"},
    ]

    with patch.object(ingest, "_active_targets", return_value=targets), \
         patch.object(ingest, "get_db", return_value=db), \
         patch.object(ingest, "ingest_competitor", return_value={
             "added": 2, "error": None, "run_id": None, "skipped": False, "skipped_items": 0,
         }) as posts, \
         patch.object(ingest, "_ping_account_progress"):
        result = ingest.ingest_all_active_competitors(n=5, batch_run_id="organic-run")

    posts.assert_called_once()
    assert result["posts_added"] == 2
