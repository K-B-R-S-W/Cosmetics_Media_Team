from __future__ import annotations

from unittest.mock import patch

from db.query_stats import get_dashboard_metrics
from prediction.calibration import PredictionCalibrator


class _FakeResp:
    def __init__(self, data=None, count=0):
        self.data = data if data is not None else []
        self.count = count


class _FakeQuery:
    def __init__(self, table_name: str, rows: list[dict], upserts: list):
        self._table_name = table_name
        self._rows = rows
        self._upserts = upserts

    def select(self, *_args, **_kwargs):
        return self

    def eq(self, *_args, **_kwargs):
        return self

    def in_(self, *_args, **_kwargs):
        return self

    def order(self, *_args, **_kwargs):
        return self

    def limit(self, *_args, **_kwargs):
        return self

    def upsert(self, row, **_kwargs):
        self._upserts.append(row)
        return self

    def execute(self):
        return _FakeResp(self._rows, count=len(self._rows))


class _FakeDB:
    def __init__(self, tables: dict[str, list[dict]]):
        self._tables = tables
        self.upserts: list[dict] = []

    def table(self, name: str):
        return _FakeQuery(name, self._tables.get(name, []), self.upserts)


def _sample_tables():
    runs = [
        {
            "id": "run-relinked",
            "video_id": "vid-1",
            "platform": "instagram",
            "p25_views": 8000,
            "p50_views": 10000,
            "p75_views": 12000,
            "content_type": "product",
            "product_category": "skincare",
            "timing_score": 1.0,
            "is_new_presenter": False,
            "novelty_penalty_applied": False,
            "link_generation": 2,
            "is_test": False,
        },
        {
            "id": "run-test",
            "video_id": "vid-2",
            "platform": "instagram",
            "p25_views": 8000,
            "p50_views": 10000,
            "p75_views": 12000,
            "content_type": "product",
            "product_category": "skincare",
            "timing_score": 1.0,
            "is_new_presenter": False,
            "novelty_penalty_applied": False,
            "link_generation": 1,
            "is_test": True,
        },
    ]
    actuals = [
        {
            "prediction_run_id": "run-relinked",
            "actual_views": 50000,
            "within_predicted_range": False,
            "error_pct": 400.0,
            "link_generation": 1,
            "status": "on_time",
            "prediction_runs": runs[0],
        },
        {
            "prediction_run_id": "run-relinked",
            "actual_views": 40000,
            "within_predicted_range": False,
            "error_pct": 300.0,
            "link_generation": 2,
            "status": "late",
            "prediction_runs": runs[0],
        },
        {
            "prediction_run_id": "run-relinked",
            "actual_views": 30000,
            "within_predicted_range": False,
            "error_pct": 200.0,
            "link_generation": 2,
            "status": "legacy_unverified",
            "prediction_runs": runs[0],
        },
        {
            "prediction_run_id": "run-test",
            "actual_views": 60000,
            "within_predicted_range": False,
            "error_pct": 500.0,
            "link_generation": 1,
            "status": "on_time",
            "prediction_runs": runs[1],
        },
        {
            "prediction_run_id": "run-relinked",
            "actual_views": 11000,
            "within_predicted_range": True,
            "error_pct": 10.0,
            "link_generation": 2,
            "status": "on_time",
            "prediction_runs": runs[0],
        },
    ]
    return {
        "prediction_runs": runs,
        "prediction_actuals": actuals,
        "content_features": [],
        "videos": [],
        "findings": [],
        "reports": [],
    }


def test_recompute_all_calibrations_excludes_old_generation_test_late_and_legacy():
    db = _FakeDB(_sample_tables())
    upserted = PredictionCalibrator.recompute_all_calibrations(db=db)
    assert upserted == 3
    for row in db.upserts:
        assert row["sample_count"] == 1
        assert row["mean_absolute_percentage_error"] == 10.0


def test_diagnostic_breakdown_excludes_old_generation_test_late_and_legacy():
    db = _FakeDB(_sample_tables())
    diag = PredictionCalibrator.get_diagnostic_breakdown(db=db)
    assert diag["total_checkpoints"] == 1
    assert diag["global_mape"] == 10.0


def test_query_stats_dashboard_mape_excludes_old_generation_test_late_and_legacy():
    db = _FakeDB(_sample_tables())
    with patch("db.query_stats.get_db", return_value=db):
        metrics = get_dashboard_metrics()
    # Only actual_views=11000 vs p50_views=10000 -> |11000-10000|/11000 * 100 = 9.09... -> 9.1%
    assert metrics["calibrationMape"] == "9.1%"
