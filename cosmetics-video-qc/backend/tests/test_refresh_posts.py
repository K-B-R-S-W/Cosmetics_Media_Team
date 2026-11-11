"""P13 — refresh_posts: caps, watchlist targets, and a run that only writes what it fetched."""

from __future__ import annotations

from unittest.mock import patch

from competitors import refresh_posts as refresh
from competitors import post_metrics


class _T:
    def __init__(self, db, name):
        self.db = db
        self.name = name
        self.op = "select"
        self.filters = {}
        self.limit_n = None

    def select(self, *_a, **_k):
        self.op = "select"
        return self

    def insert(self, payload):
        self.op = "insert"
        self.payload = payload
        return self

    def upsert(self, payload, **_k):
        self.op = "insert"
        self.payload = payload
        return self

    def update(self, payload):
        self.op = "update"
        self.payload = payload
        return self

    def eq(self, column, value):
        self.filters[column] = value
        return self

    def order(self, *_a, **_k):
        return self

    def limit(self, count):
        self.limit_n = count
        return self

    def execute(self):
        if self.op == "insert":
            rows = self.payload if isinstance(self.payload, list) else [self.payload]
            self.db.inserted.setdefault(self.name, []).extend(rows)
            return type("R", (), {"data": rows})()
        if self.op == "update":
            self.db.updates.append((self.name, self.payload))
            if self.name == refresh.RUN_TABLE and "status" in self.payload:
                self.db.run_status = self.payload["status"]
            return type("R", (), {"data": []})()
        rows = self.db.rows.get(self.name, [])
        for column, value in self.filters.items():
            rows = [row for row in rows if row.get(column) == value]
        if self.name == refresh.RUN_TABLE and "id" in self.filters:
            # The claim reads the row back: report the run as it now stands.
            rows = [{"status": self.db.run_status, "kind": refresh.KIND}]
        if self.limit_n:
            rows = rows[: self.limit_n]
        return type("R", (), {"data": list(rows)})()


class _Db:
    def __init__(self, rows=None):
        self.rows = rows or {}
        self.inserted = {}
        self.updates = []
        self.run_status = "queued"

    def table(self, name):
        return _T(self, name)


def _row(i, platform="tiktok", competitor="Janet"):
    return {
        "id": f"p{i}",
        "post_url": f"https://tiktok.com/@x/video/{i}",
        "platform": platform,
        "competitor_name": competitor,
        "posted_at": f"2026-11-0{(i % 9) + 1}T00:00:00Z",
        "likes": 100 + i,
        "views": 1000,
        "comments": 1,
        "shares": 0,
        "saves": None,
    }


def test_caps_are_read_from_env_with_sane_defaults(monkeypatch):
    monkeypatch.delenv("POST_REFRESH_MAX_ITEMS", raising=False)
    monkeypatch.delenv("POST_REFRESH_MAX_USD", raising=False)
    monkeypatch.delenv("POST_REFRESH_TIMEOUT_SEC", raising=False)
    assert refresh.refresh_caps() == {"max_items": 30, "max_usd": 0.25, "timeout_sec": 120}
    monkeypatch.setenv("POST_REFRESH_MAX_ITEMS", "12")
    monkeypatch.setenv("POST_REFRESH_MAX_USD", "0.05")
    monkeypatch.setenv("POST_REFRESH_TIMEOUT_SEC", "60")
    assert refresh.refresh_caps() == {"max_items": 12, "max_usd": 0.05, "timeout_sec": 60}


def test_the_usd_cap_limits_how_many_posts_are_planned():
    targets = [_row(i) for i in range(30)]
    plan = refresh.estimate_cost(targets, max_usd=0.05)
    assert plan["affordable"] == 10
    assert plan["planned"] == 10
    assert plan["estimated_usd"] == 0.05


def test_the_default_targets_are_the_latest_three_per_competitor_and_platform():
    rows = [_row(i, platform="tiktok") for i in range(6)] + [_row(10 + i, platform="instagram") for i in range(6)]
    db = _Db({"competitor_posts": rows, "post_watchlist": []})
    targets = refresh._watchlist_targets(db, max_items=30)
    tiktok = [t for t in targets if t["platform"] == "tiktok"]
    instagram = [t for t in targets if t["platform"] == "instagram"]
    assert len(tiktok) == refresh.LATEST_PER_PLATFORM
    assert len(instagram) == refresh.LATEST_PER_PLATFORM


def test_pinned_watchlist_posts_come_first_and_inside_the_cap():
    rows = [_row(i) for i in range(8)]
    db = _Db({
        "competitor_posts": rows,
        "post_watchlist": [{"post_id": "p7", "preferred": True}, {"post_id": "p6", "preferred": False}],
    })
    targets = refresh._watchlist_targets(db, max_items=3)
    assert targets[0]["id"] == "p7"
    assert len(targets) == 3


def test_a_run_claims_then_snapshots_only_what_it_fetched(monkeypatch):
    monkeypatch.setenv("POST_REFRESH_MAX_ITEMS", "30")
    monkeypatch.setenv("POST_REFRESH_MAX_USD", "1.00")
    rows = [_row(1), _row(2)]
    db = _Db({"competitor_posts": rows, "post_watchlist": []})

    def fake_fetch(platform, batch, *, timeout_sec):
        return {
            "platform": platform, "actor": "clockworks/tiktok-scraper", "status": "ok", "cost_usd": 0.01,
            "items": 1,
            "rows": [{"id": "1", "playCount": 1_000_000, "diggCount": 5, "commentCount": 1, "shareCount": 0,
                      "collectCount": 2, "authorMeta": {"fans": 99}}],
        }

    result = refresh.run_refresh(db, "run-1", fetch_platform=fake_fetch)
    assert result["claimed"] is True
    assert result["refreshed"] == 1
    assert result["snapshots"] == 1
    assert db.run_status == "completed"
    # The live counter followed the newest value; the untouched post was not written.
    counter_updates = [payload for name, payload in db.updates if name == "competitor_posts"]
    # Only the counters that really changed: comments stayed 1 and a positive stored
    # shares value is not replaced by a reported 0.
    assert counter_updates == [{"views": 1_000_000, "likes": 5, "saves": 2}]
    snapshot = db.inserted[post_metrics.SNAPSHOT_TABLE][0]
    assert snapshot["source"] == "manual_refresh"
    assert snapshot["scraper_run_id"] is None  # P26: a non-UUID run id is stored as NULL
    assert snapshot["source_actor"] == "clockworks/tiktok-scraper"

def test_a_run_that_cannot_claim_does_nothing():
    db = _Db({"competitor_posts": [], "post_watchlist": []})
    # Another worker already moved the row out of 'queued'.
    with patch.object(refresh, "claim_run", return_value=False), \
         patch.object(refresh, "_watchlist_targets") as targets:
        result = refresh.run_refresh(db, "run-1")
        targets.assert_not_called()
    assert result == {"claimed": False, "run_id": "run-1"}


def test_every_platform_failing_marks_the_run_failed(monkeypatch):
    db = _Db({"competitor_posts": [_row(1)], "post_watchlist": []})

    def boom(*_a, **_k):
        raise RuntimeError("actor down")

    result = refresh.run_refresh(db, "run-1", fetch_platform=boom)
    assert result["refreshed"] == 0
    assert db.run_status == "failed"
