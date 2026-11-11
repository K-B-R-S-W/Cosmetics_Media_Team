"""P18: post_metric_snapshots writes must survive the partial unique index.

The index is partial (WHERE scraper_run_id IS NOT NULL), so an upsert with
on_conflict="post_id,scraper_run_id" fails with 42P10 before any fallback. A plain insert
is the portable write; a duplicate (23505) means the snapshot is already there.
"""
from unittest.mock import MagicMock

from competitors.post_metrics import append_post_snapshots


class UniqueViolation(Exception):
    code = "23505"


def _posts():
    return [
        {"post_url": "https://example.com/1", "platform": "tiktok", "views": 10},
        {"post_url": "https://example.com/2", "platform": "tiktok", "views": 20},
        {"post_url": "https://example.com/3", "platform": "tiktok", "views": 30},
    ]


def _db(insert_side_effect):
    db = MagicMock()
    db.table.return_value.insert.side_effect = insert_side_effect
    return db


def test_a_clean_insert_writes_every_row():
    db = MagicMock()
    written = append_post_snapshots(
        db, _posts(), ids_by_url={"https://example.com/1": "1", "https://example.com/2": "2", "https://example.com/3": "3"},
        source="scan", run_id="run-1",
    )
    assert written == 3
    assert db.table.return_value.insert.call_count == 1


def test_a_duplicate_in_the_batch_falls_back_to_row_by_row():
    calls = {"batch": 0, "rows": 0}

    def insert(value):
        if isinstance(value, list):
            calls["batch"] += 1
            raise UniqueViolation("duplicate key value violates unique constraint")
        calls["rows"] += 1
        # the second row is the duplicate
        if calls["rows"] == 2:
            raise UniqueViolation("duplicate key value violates unique constraint")
        return MagicMock()

    db = MagicMock()
    db.table.return_value.insert.side_effect = insert
    written = append_post_snapshots(
        db, _posts(), ids_by_url={"https://example.com/1": "1", "https://example.com/2": "2", "https://example.com/3": "3"},
        source="scan", run_id="run-1",
    )
    assert calls["batch"] == 1
    assert calls["rows"] == 3
    assert written == 2, "one duplicate must not drop the other rows"


def test_a_non_duplicate_error_is_logged_and_returns_zero():
    def insert(_value):
        raise RuntimeError("permission denied")

    db = MagicMock()
    db.table.return_value.insert.side_effect = insert
    written = append_post_snapshots(
        db, _posts(), ids_by_url={"https://example.com/1": "1"}, source="scan", run_id="run-1",
    )
    assert written == 0
