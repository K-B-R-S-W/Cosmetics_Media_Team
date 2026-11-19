"""P4.1 A2 STEP 5/7 — the check-run job (cooldown, isolation) and the PDF."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone

import pytest

from competitors import check_run as cr
from config.competitor_check import (
    CHECK_RUN_KIND,
    DEFAULT_ADS_PER_COMPETITOR,
    POST_REFRESH_KIND,
)
from export.competitor_report_pdf import build_competitor_report_pdf, latin_or_placeholder

ALLOWED_KINDS = {CHECK_RUN_KIND, POST_REFRESH_KIND}


def _enforce_kind(payload):
    if "kind" in payload and payload["kind"] not in ALLOWED_KINDS:
        raise ValueError(
            "new row for relation competitor_check_runs violates check constraint "
            "competitor_check_runs_kind_check"
        )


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
        stored = dict(payload)
        if self.name == "competitor_check_runs":
            stored.setdefault("kind", CHECK_RUN_KIND)
            _enforce_kind(stored)
        self.op, self.payload = "insert", stored
        self.db.inserted.setdefault(self.name, []).append(stored)
        return self

    def update(self, payload):
        if self.name == "competitor_check_runs":
            _enforce_kind(payload)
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


def test_only_one_claim_wins():
    db = FakeDb({"competitor_check_runs": [
        {"id": "run-1", "status": "queued", "started_at": datetime.now(timezone.utc).isoformat(),
         "competitor_ids": ["c1"]},
    ]})
    assert cr.claim_run(db, "run-1") is True
    assert cr.claim_run(db, "run-1") is False
    assert db.tables["competitor_check_runs"][0]["status"] == "running"


def test_cooldown_ignores_failed_and_stale_queued_rows():
    now = datetime.now(timezone.utc)
    db = FakeDb({"competitor_check_runs": [
        {"id": "failed", "status": "failed", "started_at": (now - timedelta(minutes=2)).isoformat(),
         "competitor_ids": ["c1"]},
        {"id": "stale", "status": "queued",
         "started_at": (now - timedelta(minutes=11)).isoformat(), "competitor_ids": ["c1"]},
    ]})
    assert cr.cooldown_block(db, ["c1"], now=now) is None


def test_stale_boundary_is_strictly_older_than_ten_minutes():
    now = datetime.now(timezone.utc)
    exactly = {"status": "queued", "started_at": (now - timedelta(minutes=10)).isoformat()}
    older = {"status": "queued", "started_at": (now - timedelta(minutes=10, seconds=1)).isoformat()}
    assert cr.is_stale_queued_run(exactly, now=now) is False
    assert cr.is_stale_queued_run(older, now=now) is True
    assert cr.is_stale_queued_run({"status": "failed", "started_at": older["started_at"]}, now=now) is False


@pytest.mark.parametrize("status", ["queued", "running"])
def test_a_fresh_active_row_still_blocks(status):
    now = datetime.now(timezone.utc)
    db = FakeDb({"competitor_check_runs": [
        {"id": "run-1", "status": status, "started_at": (now - timedelta(minutes=2)).isoformat(),
         "competitor_ids": ["c1"]},
    ]})
    assert cr.cooldown_block(db, ["c1"], now=now)["run_id"] == "run-1"


def test_a_recent_completed_row_still_blocks():
    now = datetime.now(timezone.utc)
    db = FakeDb({"competitor_check_runs": [
        {"id": "run-1", "status": "completed", "started_at": (now - timedelta(minutes=2)).isoformat(),
         "competitor_ids": ["c1"]},
    ]})
    assert cr.cooldown_block(db, ["c1"], now=now)["run_id"] == "run-1"


def test_startup_recovery_marks_running_checks_interrupted():
    now = datetime.now(timezone.utc)
    db = FakeDb({"competitor_check_runs": [
        {"id": "run-1", "status": "running", "kind": CHECK_RUN_KIND,
         "started_at": (now - timedelta(minutes=5)).isoformat()},
        {"id": "run-2", "status": "completed", "kind": CHECK_RUN_KIND,
         "started_at": (now - timedelta(minutes=5)).isoformat()},
        {"id": "refresh-1", "status": "running", "kind": POST_REFRESH_KIND,
         "started_at": (now - timedelta(minutes=5)).isoformat()},
    ]})
    cr.recover_interrupted(db)
    rows = {row["id"]: row for row in db.tables["competitor_check_runs"]}
    assert rows["run-1"]["status"] == "failed"
    assert rows["run-1"]["error_message"] == "interrupted"
    assert rows["run-2"]["status"] == "completed"
    assert rows["refresh-1"]["status"] == "running", "post_refresh is never check recovery"


def test_start_check_run_inserts_the_database_brand_kind():
    db = FakeDb({"competitor_check_runs": []})
    cr.start_check_run(db, ["c1"])
    assert db.inserted["competitor_check_runs"][0]["kind"] == CHECK_RUN_KIND == "brand_check"


def test_the_fake_rejects_a_kind_outside_the_migration_constraint():
    db = FakeDb({"competitor_check_runs": []})
    with pytest.raises(ValueError, match="competitor_check_runs_kind_check"):
        db.table("competitor_check_runs").insert({
            "id": "bad", "status": "queued", "kind": "competitor_check",
        }).execute()


def test_mark_interrupted_only_touches_the_running_row():
    db = FakeDb({"competitor_check_runs": [
        {"id": "run-1", "status": "running"},
        {"id": "run-2", "status": "queued"},
    ]})
    cr.mark_interrupted(db, "run-1")
    rows = {row["id"]: row for row in db.tables["competitor_check_runs"]}
    assert rows["run-1"]["status"] == "failed"
    assert rows["run-1"]["error_message"] == "interrupted"
    assert rows["run-2"]["status"] == "queued"


def test_ads_per_competitor_is_validated_and_stored_on_the_run():
    """P4.1 A2 follow-up: N is chosen at click time, 1-30, default 2."""
    db = FakeDb({"competitor_check_runs": []})
    started = cr.start_check_run(db, ["c1"], ads_per_competitor=5)
    assert started["ads_per_competitor"] == 5
    assert db.inserted["competitor_check_runs"][0]["ads_per_competitor"] == 5

    default_run = cr.start_check_run(db, ["c1"])
    assert default_run["ads_per_competitor"] == DEFAULT_ADS_PER_COMPETITOR == 2
    assert db.inserted["competitor_check_runs"][1]["ads_per_competitor"] == 2


@pytest.mark.parametrize("value", [0, 31, -1, 100, 2.5, "two", True, [2]])
def test_an_invalid_ads_per_competitor_is_rejected_before_anything_is_queued(value):
    db = FakeDb({"competitor_check_runs": []})
    with pytest.raises(ValueError) as excinfo:
        cr.start_check_run(db, ["c1"], ads_per_competitor=value)
    assert "ads_per_competitor" in str(excinfo.value)
    assert "competitor_check_runs" not in db.inserted, "a rejected value queues nothing"


def test_the_cap_is_thirty_per_competitor():
    db = FakeDb({"competitor_check_runs": []})
    assert cr.start_check_run(db, ["c1"], ads_per_competitor=30)["ads_per_competitor"] == 30
    with pytest.raises(ValueError):
        cr.start_check_run(db, ["c1"], ads_per_competitor=31)


def test_the_capture_gets_the_stored_limit(monkeypatch):
    """run_check reads N from the run row, so the button and the CLI share one path."""
    seen: dict = {}

    def fake_capture_brands(db, brands, on_done=None, ads_per_competitor=None):
        seen["ads_per_competitor"] = ads_per_competitor
        return []

    monkeypatch.setattr(cr, "capture_brands", fake_capture_brands)
    monkeypatch.setattr(cr, "load_competitors", lambda db, ids: [{"competitor_id": "c1", "name": "A"}])
    monkeypatch.setattr(cr, "_load_snapshots", lambda db, brands: ([], [], {}))
    monkeypatch.setattr(cr, "_previous_facts", lambda db: None)

    db = FakeDb({
        "competitor_check_runs": [{
            "id": "run-1", "status": "queued", "competitor_ids": ["c1"], "ads_per_competitor": 7,
        }],
        "competitor_reports": [],
    })
    result = cr.run_check(db, "run-1", allow_ai=False)
    assert seen["ads_per_competitor"] == 7
    assert result["ads_per_competitor"] == 7
    # P4.1 verdict fix: with AI disabled the report still carries a labelled rules verdict.
    stored = db.inserted["competitor_reports"][-1]
    assert stored["verdict_json"]["source"] == "rules"
    assert stored["verdict_json"]["overall_summary"].startswith("Generated by rules, AI summary unavailable")
    assert stored["status"] == "ai_unavailable"
    assert result["ai"] is False
    assert result["ai_source"] == "rules"


def test_a_failed_ai_call_still_stores_verdict_text(monkeypatch):
    """The report must never be left without verdict text (P4.1 verdict fix)."""
    monkeypatch.setattr(cr, "capture_brands", lambda *a, **k: [])
    monkeypatch.setattr(cr, "load_competitors", lambda db, ids: [{"competitor_id": "c1", "name": "A"}])
    monkeypatch.setattr(cr, "_load_snapshots", lambda db, brands: ([], [], {}))
    monkeypatch.setattr(cr, "_previous_facts", lambda db: None)

    import intelligence.gemini_ads_client as gemini_ads_client

    class _FailingClient:
        model = "gemini-3.7-flash"
        max_tokens = 16384
        last_result = None

        async def ask_json(self, *a, **k):
            raise RuntimeError("Gemini ads call failed with HTTP 500")

    # generate_verdict builds GeminiAdsClient() itself, so the class is what gets replaced.
    monkeypatch.setattr(gemini_ads_client, "GeminiAdsClient", _FailingClient)

    db = FakeDb({
        "competitor_check_runs": [{
            "id": "run-2", "status": "queued", "competitor_ids": ["c1"], "ads_per_competitor": 2,
        }],
        "competitor_reports": [],
    })
    result = cr.run_check(db, "run-2", allow_ai=True)
    stored = db.inserted["competitor_reports"][-1]
    assert stored["verdict_json"]["overall_summary"].startswith("Generated by rules, AI summary unavailable")
    assert stored["status"] == "ai_unavailable"
    assert result["ai"] is False


def test_one_competitor_failing_does_not_abort_the_others(monkeypatch):
    db = FakeDb({"competitors": []})
    brands = [{"competitor_id": "c1", "name": "A"}, {"competitor_id": "c2", "name": "B"}]

    def fake_capture(competitor_id, db=None, ads_per_competitor=None, **_kwargs):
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
