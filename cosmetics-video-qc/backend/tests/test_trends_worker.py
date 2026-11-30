"""The three jobs with a fake database and a fake actor: no network, no spend."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone

from trends import repository
from trends.worker import TrendsError, cleanup_expired, record_play, run_scan_job

NOW = datetime(2026, 11, 30, 12, 0, tzinfo=timezone.utc)


class FakeQuery:
    def __init__(self, db, table):
        self.db = db
        self.table_name = table
        self.op = "select"
        self.payload = None
        self.filters = []
        self.row_limit = None

    def select(self, *args, **kwargs):
        return self

    def insert(self, payload):
        self.op = "insert"
        self.payload = payload
        return self

    def update(self, payload):
        self.op = "update"
        self.payload = payload
        return self

    def eq(self, column, value):
        self.filters.append(("eq", column, value))
        return self

    def in_(self, column, values):
        self.filters.append(("in", column, list(values)))
        return self

    def lt(self, column, value):
        self.filters.append(("lt", column, value))
        return self

    def order(self, *args, **kwargs):
        return self

    def limit(self, value):
        self.row_limit = value
        return self

    def execute(self):
        rows = self.db.tables.setdefault(self.table_name, [])
        if self.op == "insert":
            row = {"id": f"id-{len(rows) + 1}", **self.payload}
            rows.append(row)
            return type("R", (), {"data": [row]})()
        matched = list(rows)
        for kind, column, value in self.filters:
            if kind == "eq":
                matched = [row for row in matched if row.get(column) == value]
            elif kind == "in":
                matched = [row for row in matched if row.get(column) in value]
            elif kind == "lt":
                matched = [row for row in matched if str(row.get(column) or "") < str(value)]
        if self.op == "update":
            for row in matched:
                row.update(self.payload)
            return type("R", (), {"data": matched})()
        if self.row_limit is not None:
            matched = matched[: self.row_limit]
        return type("R", (), {"data": matched})()


class FakeDb:
    def __init__(self):
        self.tables = {"trend_seeds": [], "trend_runs": [], "trend_items": []}

    def table(self, name):
        return FakeQuery(self, name)


def _seed(db, term="skincare meme", active=True):
    db.tables["trend_seeds"].append(
        {"id": len(db.tables["trend_seeds"]) + 1, "term": term, "kind": "search", "is_active": active}
    )


def _raw_item(video_id="v1", views=50000):
    return {
        "id": video_id,
        "text": "a caption",
        "textLanguage": "en",
        "createTimeISO": (NOW - timedelta(days=2)).isoformat(),
        "isAd": False,
        "isSlideshow": False,
        "authorMeta": {"nickName": "creator", "fans": 1000},
        "videoMeta": {"coverUrl": None, "duration": 10},
        "webVideoUrl": f"https://www.tiktok.com/@c/video/{video_id}",
        "playCount": views,
        "diggCount": 10,
        "shareCount": 100,
        "collectCount": 5,
        "commentCount": 1,
        "searchQuery": "skincare meme",
    }


def test_scan_refuses_a_second_run_while_one_is_active():
    db = FakeDb()
    _seed(db)
    db.tables["trend_runs"].append({"id": "active", "status": "running"})
    try:
        run_scan_job(db, caller=lambda payload, meta: [], now=NOW)
    except TrendsError as exc:
        assert "already running" in str(exc)
    else:  # pragma: no cover - the assertion above must fire
        raise AssertionError("a second scan must be refused")


def test_scan_refuses_with_no_active_seeds():
    db = FakeDb()
    _seed(db, active=False)
    try:
        run_scan_job(db, caller=lambda payload, meta: [], now=NOW)
    except TrendsError as exc:
        assert "No active Trend sources" in str(exc)
    else:  # pragma: no cover
        raise AssertionError("an empty seed list must be refused")


def test_scan_refuses_when_the_estimate_exceeds_the_cap():
    db = FakeDb()
    _seed(db)
    try:
        run_scan_job(
            db,
            results_per_seed=15,
            results_cap=120,
            spend_cap_usd=0.01,
            cost_per_result_usd=0.006,
            caller=lambda payload, meta: [],
            now=NOW,
        )
    except TrendsError as exc:
        assert "spend cap" in str(exc)
    else:  # pragma: no cover
        raise AssertionError("an over-budget plan must be refused")


def test_scan_writes_items_and_the_real_cost():
    db = FakeDb()
    _seed(db)

    def fake_caller(payload, meta):
        meta["cost_usd"] = 0.018
        meta["items"] = 2
        return [_raw_item("v1", 50000), _raw_item("v2", 100)]

    result = run_scan_job(
        db,
        results_per_seed=2,
        results_cap=16,
        spend_cap_usd=0.30,
        cost_per_result_usd=0.006,
        caller=fake_caller,
        cover_store=lambda video_id, url: None,
        now=NOW,
    )
    assert result["found"] == 2
    assert result["kept"] == 1
    assert result["excluded"] == 1
    assert result["cost_usd"] == 0.018
    assert len(db.tables["trend_items"]) == 1
    item = db.tables["trend_items"][0]
    assert item["video_id"] == "v1"
    assert item["outlier"] == 50.0
    assert db.tables["trend_runs"][0]["status"] == "succeeded"
    assert float(db.tables["trend_runs"][0]["cost_usd"]) == 0.018


def test_rescan_refreshes_numbers_and_keeps_first_seen():
    db = FakeDb()
    _seed(db)
    db.tables["trend_items"].append({
        "id": "existing",
        "video_id": "v1",
        "views": 1,
        "first_seen_at": "2026-11-01T00:00:00+00:00",
        "status": "shortlisted",
        "found_by": ["skincare meme"],
    })

    run_scan_job(
        db,
        results_per_seed=2,
        results_cap=16,
        spend_cap_usd=0.30,
        cost_per_result_usd=0.0,
        caller=lambda payload, meta: [_raw_item("v1", 77777)],
        cover_store=lambda video_id, url: None,
        now=NOW,
    )
    item = db.tables["trend_items"][0]
    assert item["views"] == 77777
    assert item["first_seen_at"] == "2026-11-01T00:00:00+00:00"
    assert item["status"] == "shortlisted"


def test_cleanup_expires_the_object_and_keeps_the_row(monkeypatch):
    db = FakeDb()
    db.tables["trend_items"].append({
        "id": "i1",
        "video_id": "v1",
        "video_key": "trends/videos/v1.mp4",
        "video_status": "saved",
        "expires_at": (NOW - timedelta(days=1)).isoformat(),
        "status": "shortlisted",
        "note": "keep me",
    })
    deleted = []
    import trends.worker as worker

    monkeypatch.setattr(worker, "delete_video_object", lambda key: deleted.append(key) or True)

    result = cleanup_expired(db, now=NOW)
    assert result == {"expired": 1, "deleted": 1, "failed": 0}
    assert deleted == ["trends/videos/v1.mp4"]
    row = db.tables["trend_items"][0]
    assert row["video_status"] == "expired"
    assert row["note"] == "keep me"
    assert len(db.tables["trend_items"]) == 1


def test_record_play_resets_expiry_within_the_cap():
    db = FakeDb()
    shortlisted = NOW - timedelta(days=50)
    db.tables["trend_items"].append({
        "id": "i1",
        "video_id": "v1",
        "shortlisted_at": shortlisted.isoformat(),
        "expires_at": (shortlisted + timedelta(days=30)).isoformat(),
        "video_status": "saved",
    })
    row = record_play(db, "v1", now=NOW)
    assert row is not None
    cap = shortlisted + timedelta(days=60)
    assert row["expires_at"] == cap.isoformat()
    assert row["last_played_at"] == NOW.isoformat()


def test_scan_uses_the_env_default_cost_when_none_is_passed(monkeypatch):
    """Regression: the parameter must not shadow the module-level helper.

    Every earlier test passed an explicit cost, so a name collision between the
    `cost_per_result_usd` argument and the imported helper raised
    "NoneType object is not callable" only on the real default path.
    """
    monkeypatch.setenv("TRENDS_COST_PER_RESULT_USD", "0.006")
    db = FakeDb()
    _seed(db)
    result = run_scan_job(
        db,
        results_per_seed=2,
        results_cap=16,
        spend_cap_usd=0.30,
        caller=lambda payload, meta: [_raw_item("v1", 50000)],
        cover_store=lambda video_id, url: None,
        now=NOW,
    )
    assert result["kept"] == 1
    # The estimate is per REQUESTED result (1 seed x 2 per seed), not per kept row:
    # a scan pays for what it asks the actor for, and filtering happens afterwards.
    assert result["estimated_cost_usd"] == round(2 * 0.006, 4)
    assert db.tables["trend_runs"][0]["status"] == "succeeded"


def test_scan_estimate_respects_a_custom_cost_env(monkeypatch):
    monkeypatch.setenv("TRENDS_COST_PER_RESULT_USD", "0.01")
    db = FakeDb()
    _seed(db)
    try:
        run_scan_job(
            db,
            results_per_seed=2,
            results_cap=16,
            spend_cap_usd=0.01,
            caller=lambda payload, meta: [],
            now=NOW,
        )
    except TrendsError as exc:
        assert "spend cap" in str(exc)
    else:  # pragma: no cover
        raise AssertionError("a higher configured cost must be able to trip the cap")
