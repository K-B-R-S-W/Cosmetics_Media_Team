"""V5 H4: the worker runs competitor_profiles with the real batch capture, all mocked."""

from __future__ import annotations

from types import SimpleNamespace

from competitors import ad_capture
import worker.runner as runner


class _Result:
    def __init__(self, data=None):
        self.data = data


class _Query:
    def __init__(self, db, table):
        self.db = db
        self.table = table
        self.operation = None
        self.payload = None
        self.filters = []
        self.single = False

    def select(self, *_args):
        self.operation = "select"
        return self

    def update(self, payload):
        self.operation = "update"
        self.payload = payload
        return self

    def insert(self, payload):
        self.operation = "insert"
        self.payload = payload
        return self

    def eq(self, column, value):
        self.filters.append((column, value))
        return self

    def in_(self, _column, _values):
        return self

    def limit(self, _count):
        return self

    def maybe_single(self):
        self.single = True
        return self

    def _rows(self, rows):
        for column, value in self.filters:
            rows = [row for row in rows if str(row.get(column)) == str(value)]
        return rows

    def execute(self):
        if self.table == "settings":
            return _Result(None if self.single else [])
        if self.table == "scraper_runs":
            if self.operation == "update":
                rows = self._rows(self.db.scraper_runs)
                for row in rows:
                    row.update(self.payload)
                return _Result(rows)
            return _Result(self._rows(self.db.scraper_runs))
        if self.table == "competitors":
            if self.operation == "update":
                rows = self._rows(self.db.competitors)
                for row in rows:
                    row.update(self.payload)
                return _Result(rows)
            return _Result(self._rows(self.db.competitors))
        if self.table == "competitor_profile_snapshots":
            if self.operation == "insert":
                record = dict(self.payload)
                record.setdefault("id", f"snap-{len(self.db.snapshots) + 1}")
                self.db.snapshots.append(record)
                return _Result([record])
            return _Result(self._rows(self.db.snapshots))
        if self.table == "competitor_ads":
            return _Result([])
        return _Result([])


class FakeDb:
    def __init__(self, competitors, *, cancel=False):
        self.competitors = [dict(row) for row in competitors]
        self.snapshots = []
        self.scraper_runs = [{
            "id": "run-profiles",
            "run_type": "competitor_profiles",
            "platform": "all",
            "status": "running",
            "worker_id": "worker-1",
            "details": {"cancel_requested": True} if cancel else {},
        }]

    def table(self, name):
        return _Query(self, name)

    def rpc(self, name, params=None):
        assert name == "claim_next_scraper_run"
        run = dict(self.scraper_runs[0])
        run["worker_id"] = (params or {}).get("p_worker_id")
        return SimpleNamespace(execute=lambda: _Result([run]))


def _youtube(name="Spa Ceylon", row_id="c-yt"):
    return {
        "id": row_id,
        "name": name,
        "platform": "youtube",
        "handle": "https://www.youtube.com/@spacelyon",
        "profile_url": "https://www.youtube.com/@spacelyon",
        "is_active": True,
        "verified_at": None,
    }


def _service():
    service = runner.WorkerService.__new__(runner.WorkerService)
    service.runtime_config = SimpleNamespace(scraper_hard_timeout_sec=60)
    service.claim_manager = SimpleNamespace(worker_id="worker-1")
    return service


def _fetch(followers=661000, cost=0.008):
    def fetch(platform, account, run_meta=None):
        assert platform == "youtube"
        assert account == "https://www.youtube.com/@spacelyon"
        if run_meta is not None:
            run_meta["cost_usd"] = cost
        return {
            "followers_count": followers,
            "following_count": 4,
            "post_count": 1063,
            "raw_json": {"numberOfSubscribers": followers},
        }
    return fetch


def test_worker_runs_competitor_profiles_through_the_batch_capture(monkeypatch):
    db = FakeDb([_youtube()])
    monkeypatch.setattr(ad_capture, "fetch_profile_stats", _fetch())

    assert _service()._process_pending_scrapers(db) is True

    run = db.scraper_runs[0]
    assert run["status"] == "success"
    assert run["details"]["kind"] == "profiles"
    assert run["details"]["profile_cap_usd"] == ad_capture.PROFILE_BATCH_COST_CAP_USD == 0.50
    assert run["details"]["profile_call_est_usd"] == ad_capture.PROFILE_BATCH_CALL_EST_COST_USD == 0.008
    target = run["details"]["per_target"][0]
    assert target["competitor"] == "Spa Ceylon"
    assert target["platform"] == "youtube"
    assert target["status"] == "ok"
    assert target["followers"] == 661000
    assert target["posts_added"] == 0
    assert "url" not in target
    assert db.snapshots[0]["followers"] == 661000


def test_worker_profile_quota_stop_records_the_skipped_targets(monkeypatch):
    rows = [_youtube("One", "c-1"), _youtube("Two", "c-2"), _youtube("Three", "c-3")]
    db = FakeDb(rows)
    calls = []

    def fetch(platform, account, run_meta=None):
        calls.append(account)
        raise RuntimeError("Apify quota exceeded: not enough remaining usage")

    monkeypatch.setattr(ad_capture, "fetch_profile_stats", fetch)

    assert _service()._process_pending_scrapers(db) is True

    run = db.scraper_runs[0]
    assert [item["status"] for item in run["details"]["per_target"]] == ["error", "skipped", "skipped"]
    assert run["details"]["stopped_reason"] == "apify_credit_exhausted"
    assert run["details"]["skipped_targets"] == 2
    assert run["status"] == "partial"
    assert len(calls) == 1, "the quota error must stop the batch"


def test_worker_profile_cost_cap_skips_the_next_target(monkeypatch):
    db = FakeDb([_youtube("One", "c-1"), _youtube("Two", "c-2")])
    calls = []
    monkeypatch.setattr(ad_capture, "PROFILE_BATCH_COST_CAP_USD", 0.008)
    monkeypatch.setattr(ad_capture, "PROFILE_BATCH_CALL_EST_COST_USD", 0.008)
    monkeypatch.setattr(ad_capture, "fetch_profile_stats", _fetch(cost=0.008))

    def tracked(platform, account, run_meta=None):
        calls.append(account)
        return _fetch()(platform, account, run_meta=run_meta)

    monkeypatch.setattr(ad_capture, "fetch_profile_stats", tracked)

    assert _service()._process_pending_scrapers(db) is True

    run = db.scraper_runs[0]
    statuses = [item["status"] for item in run["details"]["per_target"]]
    assert statuses == ["ok", "skipped"]
    assert run["details"]["skipped_targets"] == 1
    assert len(calls) == 1


def test_worker_profile_empty_result_keeps_the_old_non_null_snapshot(monkeypatch):
    db = FakeDb([_youtube()])
    db.snapshots.append({"id": "old", "competitor_id": "c-yt", "platform": "youtube", "followers": 999})

    monkeypatch.setattr(ad_capture, "fetch_profile_stats", lambda *args, **kwargs: {
        "followers_count": None,
        "reason": "the channel hides its subscriber count",
    })

    assert _service()._process_pending_scrapers(db) is True

    old = next(row for row in db.snapshots if row["id"] == "old")
    assert old["followers"] == 999, "the existing non-NULL value is never overwritten with NULL"
    newest = db.snapshots[-1]
    assert newest["followers"] is None
    target = db.scraper_runs[0]["details"]["per_target"][0]
    assert target["status"] == "empty"
    assert "hides its subscriber count" in target["reason"]


def test_worker_profile_cancel_stops_before_the_first_call(monkeypatch):
    db = FakeDb([_youtube()], cancel=True)
    calls = []

    def fetch(platform, account, run_meta=None):
        calls.append(account)
        return _fetch()(platform, account, run_meta=run_meta)

    monkeypatch.setattr(ad_capture, "fetch_profile_stats", fetch)

    assert _service()._process_pending_scrapers(db) is True

    run = db.scraper_runs[0]
    assert run["details"]["cancelled"] is True
    assert run["details"]["skipped_targets"] == 1
    assert run["details"]["per_target"][0]["status"] == "skipped"
    assert calls == [], "a cancelled scan makes no actor call"
