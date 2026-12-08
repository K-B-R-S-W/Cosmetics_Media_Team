from __future__ import annotations

from datetime import datetime, timedelta, timezone
from unittest.mock import patch

from competitors.prediction_feedback import run_prediction_feedback
from prediction.feedback import evaluate_and_log_checkpoints


class _FakeResponse:
    def __init__(self, data):
        self.data = data


class _FakeQuery:
    def __init__(self, table_name: str, rows: list[dict], recorder: dict):
        self._table_name = table_name
        self._rows = list(rows)
        self._recorder = recorder
        self._filters: list[tuple[str, str, object]] = []
        self._not_mode = False

    def select(self, *_args, **_kwargs):
        return self

    def eq(self, col, val):
        self._filters.append(("eq", col, val))
        return self

    @property
    def not_(self):
        self._not_mode = True
        return self

    def is_(self, col, val):
        op = "not_is" if self._not_mode else "is"
        self._not_mode = False
        self._filters.append((op, col, val))
        return self

    def insert(self, rec):
        self._recorder.setdefault("inserts", []).append((self._table_name, rec))
        return self

    def execute(self):
        self._recorder.setdefault("queries", []).append((self._table_name, list(self._filters)))
        out = []
        for row in self._rows:
            matched = True
            for op, col, val in self._filters:
                rv = row.get(col)
                if op == "eq" and rv != val:
                    matched = False
                    break
                if op == "not_is" and val == "null" and rv is None:
                    matched = False
                    break
            if matched:
                out.append(row)
        return _FakeResponse(out)


class _FakeDB:
    def __init__(self, tables: dict[str, list[dict]]):
        self._tables = tables
        self.recorder: dict = {}

    def table(self, name: str):
        return _FakeQuery(name, self._tables.get(name, []), self.recorder)


def test_legacy_evaluate_skips_is_test_runs_without_scraping_or_calibrating():
    old_ts = (datetime.now(timezone.utc) - timedelta(hours=48)).isoformat()
    db = _FakeDB(
        {
            "prediction_runs": [
                {
                    "id": "test-run-1",
                    "run_type": "automated_post_qc",
                    "is_test": True,
                    "platform": "instagram",
                    "published_post_url": "https://www.instagram.com/reel/TEST123/",
                    "published_at": old_ts,
                    "post_linked_at": old_ts,
                    "p25_views": 1000,
                    "p50_views": 2000,
                    "p75_views": 3000,
                }
            ],
            "prediction_actuals": [],
        }
    )

    with (
        patch("prediction.feedback.refetch_single_post_metrics") as mock_scrape,
        patch("prediction.calibration.PredictionCalibrator.recompute_all_calibrations") as mock_cal,
    ):
        results = evaluate_and_log_checkpoints(db=db)

    assert results == []
    mock_scrape.assert_not_called()
    mock_cal.assert_not_called()
    assert not db.recorder.get("inserts")
    run_queries = [f for t, f in db.recorder["queries"] if t == "prediction_runs"]
    assert any(("eq", "is_test", False) in q for q in run_queries)


def test_legacy_on_demand_feedback_skips_when_checkpoint_worker_flag_enabled(monkeypatch):
    monkeypatch.setenv("PREDICTION_CHECKPOINT_WORKER_ENABLED", "true")
    called = {"eval": 0, "recompute": 0}

    def _eval(_db=None):
        called["eval"] += 1
        return []

    def _recompute(_db=None):
        called["recompute"] += 1
        return 1

    res = run_prediction_feedback(db=object(), evaluate=_eval, recompute=_recompute)
    assert res["ran"] is False
    assert res["checkpoints"] == 0
    assert res["calibration"] == 0
    assert res["error"] is None
    assert called == {"eval": 0, "recompute": 0}


def test_legacy_on_demand_feedback_runs_when_checkpoint_worker_flag_disabled(monkeypatch):
    monkeypatch.delenv("PREDICTION_CHECKPOINT_WORKER_ENABLED", raising=False)
    called = {"eval": 0, "recompute": 0}

    def _eval(_db=None):
        called["eval"] += 1
        return [{"id": "a1"}]

    def _recompute(_db=None):
        called["recompute"] += 1
        return 2

    res = run_prediction_feedback(db=object(), evaluate=_eval, recompute=_recompute)
    assert res["ran"] is True
    assert res["checkpoints"] == 1
    assert res["calibration"] == 2
    assert called == {"eval": 1, "recompute": 1}
