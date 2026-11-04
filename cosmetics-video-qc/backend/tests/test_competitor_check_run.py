"""P4.1 A2 STEP 5/7 — the check-run job (cooldown, isolation) and the PDF."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone

import pytest

from competitors import check_run as cr
from export.competitor_report_pdf import build_competitor_report_pdf, latin_or_placeholder


class FakeQuery:
    def __init__(self, db, name):
        self.db = db
        self.name = name
        self.filters = []
        self.op = None
        self.payload = None
        self.limit_value = None

    def select(self, *a, **k):
        return self

    def eq(self, column, value):
        self.filters.append((column, value))
        return self

    def order(self, *a, **k):
        return self

    def limit(self, value):
        self.limit_value = value
        return self

    def insert(self, payload):
        self.op, self.payload = "insert", payload
        self.db.inserted.setdefault(self.name, []).append(payload)
        return self

    def update(self, payload):
        self.op, self.payload = "update", payload
        self.db.updated.setdefault(self.name, []).append((payload, list(self.filters)))
        return self

    def execute(self):
        rows = self.db.rows(self.name)
        for column, value in self.filters:
            rows = [row for row in rows if str(row.get(column)) == str(value)]
        if self.op == "update":
            for row in rows:
                row.update(self.payload)
        if self.limit_value:
            rows = rows[: self.limit_value]
        return type("R", (), {"data": rows})()


class FakeDb:
    def __init__(self, tables):
        self.tables = {name: [dict(row) for row in rows] for name, rows in tables.items()}
        self.inserted = {}
        self.updated = {}

    def table(self, name):
        return FakeQuery(self, name)

    def rows(self, name):
        return self.tables.setdefault(name, [])


def test_cooldown_refuses_a_second_check_inside_the_window():
    recent = (datetime.now(timezone.utc) - timedelta(minutes=5)).isoformat()
    db = FakeDb({"competitor_check_runs": [
        {"id": "run-1", "status": "completed", "started_at": recent, "competitor_ids": ["c1"]},
    ]})
    with pytest.raises(cr.CooldownError) as excinfo:
        cr.start_check_run(db, ["c1"])
    assert excinfo.value.retry_after_seconds > 0


def test_force_ignores_the_cooldown_and_queues_the_run():
    recent = (datetime.now(timezone.utc) - timedelta(minutes=5)).isoformat()
    db = FakeDb({"competitor_check_runs": [
        {"id": "run-1", "status": "completed", "started_at": recent, "competitor_ids": ["c1"]},
    ]})
    result = cr.start_check_run(db, ["c1"], force=True)
    assert result["status"] == "queued"
    assert db.inserted["competitor_check_runs"][0]["competitor_ids"] == ["c1"]


def test_an_old_check_does_not_block():
    old = (datetime.now(timezone.utc) - timedelta(hours=3)).isoformat()
    db = FakeDb({"competitor_check_runs": [
        {"id": "run-1", "status": "completed", "started_at": old, "competitor_ids": ["c1"]},
    ]})
    assert cr.cooldown_block(db, ["c1"]) is None


def test_one_competitor_failing_does_not_abort_the_others(monkeypatch):
    db = FakeDb({"competitors": []})
    brands = [{"competitor_id": "c1", "name": "A"}, {"competitor_id": "c2", "name": "B"}]

    def fake_capture(competitor_id, db=None):
        if competitor_id == "c1":
            raise RuntimeError("actor exploded")
        return type("R", (), {"to_dict": lambda self: {
            "capture_id": "cap", "competitor_name": "B", "ads_kept": 3, "ads_dropped": 0,
            "snapshots": 4, "ads": [{"cost_usd": 0.0}], "profiles": [], "errors": [],
        }})()

    monkeypatch.setattr(cr, "capture_competitor", fake_capture)
    results = cr.capture_brands(db, brands)
    by_name = {row["name"]: row for row in results}
    assert by_name["A"]["errors"], "the failing competitor records its error"
    assert by_name["B"]["ads_kept"] == 3, "the other competitor still captured"


def test_the_pdf_builds_with_null_values_and_sinhala_text(tmp_path):
    facts = {
        "history_state": "baseline",
        "capture_count": 1,
        "first_captured_at": "2026-11-04",
        "latest_captured_at": "2026-11-04",
        "competitors": [{
            "competitor_id": "c1", "name": "Spa Ceylon",
            "followers": {"instagram": {"latest": None, "previous": None,
                                        "change_previous": None, "history": []}},
            "ads": {"active": 3, "kept": 3, "new": [], "rotated_out": [], "stopped": [],
                    "longest_running": {"days_running": 4},
                    "platforms": ["facebook", "instagram"], "variants": 3,
                    "detail": [{"start_date": "2026-10-31", "days_running": 4, "is_active": True,
                                "platforms": ["facebook"],
                                "text_excerpt": "කන්ස් 2ක් ගන්න 15% off"}]},
        }],
        "ranking": {"rows": [{"competitor_id": "c1", "name": "Spa Ceylon", "rank": 1,
                              "movement_label": "new",
                              "values": {"followers_growth_pct": None, "active_ads": 3,
                                         "new_ads": 0, "avg_days_running_active": 4}}]},
        "data_limits": {},
    }
    out = build_competitor_report_pdf({"facts_json": facts, "verdict_json": None},
                                      tmp_path / "report.pdf")
    raw = out.read_bytes()
    assert raw.startswith(b"%PDF")
    assert out.stat().st_size > 5000
    pages = raw.count(b"/Type /Page") - raw.count(b"/Type /Pages")
    assert pages >= 3, "cover, summary/ranking, competitor and method pages"


def test_a_sinhala_excerpt_is_replaced_by_a_clear_placeholder():
    assert latin_or_placeholder("Glow serum 15% off") == "Glow serum 15% off"
    assert latin_or_placeholder("කන්ස් 2ක් ගන්න") == "[Sinhala text]"
    assert latin_or_placeholder(None) == "not available"
