"""P13 — post metric history: snapshots, live counters and the baseline (mocked db only)."""

from __future__ import annotations

from unittest.mock import patch

from competitors import ingest_competitor as ingest
from competitors import post_metrics


class _SimpleDb:
    """Smaller fake with deterministic post-id lookup."""

    def __init__(self, posts=None, existing_rows=None):
        self.posts = posts or []
        self.existing_rows = existing_rows or []
        self.inserted = {}
        self.updates = []

    def table(self, name):
        db = self

        class T:
            def __init__(self):
                self._op = "select"
                self._filters = {}

            def select(self, *_a, **_k):
                self._op = "select"
                return self

            def insert(self, payload):
                self._op = "insert"
                self._payload = payload
                return self

            def upsert(self, payload, **_k):
                self._op = "insert"
                self._payload = payload
                return self

            def update(self, payload):
                self._op = "update"
                self._payload = payload
                return self

            def eq(self, column, value):
                self._filters[column] = value
                return self

            def in_(self, column, values):
                self._filters[column] = list(values)
                return self

            def order(self, *_a, **_k):
                return self

            def range(self, _start, _end):
                return self

            def execute(self):
                if self._op == "insert":
                    # The snapshot writer sends ONE list of rows; keep them flat.
                    rows = self._payload if isinstance(self._payload, list) else [self._payload]
                    db.inserted.setdefault(name, []).extend(rows)
                    return type("R", (), {"data": rows})()
                if self._op == "update":
                    db.updates.append((name, self._payload))
                    return type("R", (), {"data": []})()
                if name == "competitor_posts":
                    urls = self._filters.get("post_url") or []
                    rows = [{"id": p["id"], "post_url": p["post_url"]} for p in db.posts if p["post_url"] in urls]
                    return type("R", (), {"data": rows})()
                return type("R", (), {"data": []})()

        return T()


# ------------------------------------------------------------------ counters ---

def test_first_capture_takes_every_reported_count():
    assert post_metrics.counter_patch(None, {"likes": 100, "views": 900, "saves": None}) == {"likes": 100, "views": 900}


def test_second_capture_replaces_100_with_1000000():
    patch_ = post_metrics.counter_patch({"likes": 100}, {"likes": 1_000_000})
    assert patch_ == {"likes": 1_000_000}


def test_a_null_capture_never_changes_a_stored_count():
    assert post_metrics.counter_patch({"likes": 100}, {"likes": None}) == {}


def test_a_zero_capture_never_replaces_a_positive_count():
    assert post_metrics.counter_patch({"likes": 100}, {"likes": 0}) == {}


def test_a_zero_or_null_stored_count_is_filled():
    assert post_metrics.counter_patch({"likes": 0}, {"likes": 0}) == {}
    assert post_metrics.counter_patch({"likes": None}, {"likes": 7}) == {"likes": 7}
    assert post_metrics.counter_patch({"likes": 0}, {"likes": 42}) == {"likes": 42}


def test_negative_and_boolean_values_are_unknown():
    assert post_metrics.clean_count(-1) is None
    assert post_metrics.clean_count(True) is None
    assert post_metrics.clean_count("12") == 12


def test_the_snapshot_keeps_nulls_and_labelled_source():
    row = post_metrics.snapshot_row(
        {"platform": "tiktok", "competitor_name": "Janet", "likes": 5, "views": None},
        post_id="p1", source="scan", run_id="run-1",
    )
    assert row["likes"] == 5
    assert row["views"] is None
    assert row["source"] == "scan"
    assert row["scraper_run_id"] is None  # P26: a non-UUID run id is stored as NULL


# ------------------------------------------------------------ ingest hooking ---

def _post(likes, **extra):
    return {
        "id": "post-1",
        "platform": "tiktok",
        "competitor_name": "Janet",
        "post_url": "https://www.tiktok.com/@x/video/1",
        "likes": likes,
        **extra,
    }


def test_ingest_writes_one_snapshot_per_post_per_run():
    post = _post(100)
    db = _SimpleDb(posts=[post])
    with patch.object(ingest, "get_db", return_value=db), \
         patch.object(ingest, "_insert_posts", return_value=1), \
         patch.object(ingest, "cache_post_thumbnail", return_value={}):
        ingest._insert_posts_with_history([post], run_id="run-1")
    rows = db.inserted[post_metrics.SNAPSHOT_TABLE]
    assert len(rows) == 1
    assert rows[0]["post_id"] == "post-1"
    assert rows[0]["likes"] == 100
    assert rows[0]["scraper_run_id"] is None  # P26: run-1 is not a UUID; the column stores NULL


def test_a_new_post_gets_its_first_snapshot():
    post = _post(1)
    db = _SimpleDb(posts=[post])
    with patch.object(ingest, "get_db", return_value=db), \
         patch.object(ingest, "_insert_posts", return_value=1), \
         patch.object(ingest, "cache_post_thumbnail", return_value={}):
        ingest._insert_posts_with_history([post], run_id="run-new")
    assert db.inserted[post_metrics.SNAPSHOT_TABLE][0]["likes"] == 1


def test_a_failing_snapshot_write_never_loses_the_capture():
    post = _post(3)
    db = _SimpleDb(posts=[post])

    def boom(*_a, **_k):
        raise RuntimeError("no table")

    with patch.object(ingest, "get_db", return_value=db), \
         patch.object(ingest, "_insert_posts", return_value=1), \
         patch.object(post_metrics, "append_post_snapshots", side_effect=boom):
        assert ingest._insert_posts_with_history([post], run_id="run-1") == 1


def test_merge_existing_updates_live_counters_but_keeps_other_fields():
    existing = {"id": "post-1", "post_url": "https://x/1", "caption": "old", "likes": 100, "views": 50}
    db = _SimpleDb(posts=[existing])
    with patch.object(ingest, "cache_post_thumbnail", return_value={}):
        ingest._merge_existing_post(db, existing, {"post_url": "https://x/1", "caption": "new", "likes": 1_000_000}, "https://x/1")
    patch_row = db.updates[0][1]
    assert patch_row["likes"] == 1_000_000
    assert "caption" not in patch_row


# ------------------------------------------------------------------ baseline ---

def test_baseline_writes_one_labelled_snapshot_and_skips_existing_ones():
    posts = [
        {"id": "p1", "platform": "tiktok", "competitor_name": "Janet", "views": 10, "likes": 3, "comments": 1, "shares": 0, "saves": None},
        {"id": "p2", "platform": "facebook", "competitor_name": "Janet", "views": None, "likes": 0, "comments": None, "shares": None, "saves": None},
    ]
    inserted = []

    class T:
        def __init__(self, name):
            self.name = name
            self.op = "select"
            self.filters = {}

        def select(self, *_a, **_k):
            self.op = "select"
            return self

        def insert(self, payload):
            self.op = "insert"
            self.payload = payload
            inserted.append((self.name, payload))
            return self

        def eq(self, column, value):
            self.filters[column] = value
            return self

        def order(self, *_a, **_k):
            return self

        def range(self, _start, _end):
            return self

        def execute(self):
            if self.op == "insert":
                return type("R", (), {"data": [self.payload]})()
            if self.name == "competitor_posts":
                return type("R", (), {"data": posts})()
            # The baseline lookup finds one post that already has a baseline.
            return type("R", (), {"data": [{"post_id": "p2"}]})()

    class Db:
        def table(self, name):
            return T(name)

    result = post_metrics.write_baseline(Db(), captured_at="2026-11-10T00:00:00+00:00")
    assert result == {"posts": 2, "written": 1, "already": 1, "captured_at": "2026-11-10T00:00:00+00:00"}
    assert len(inserted) == 1
    _, row = inserted[0]
    assert row["post_id"] == "p1"
    assert row["source"] == "baseline"
    assert row["captured_at"] == "2026-11-10T00:00:00+00:00"
    # NULL stays NULL: a missing count is never written as 0.
    assert row["saves"] is None
    assert row["shares"] == 0