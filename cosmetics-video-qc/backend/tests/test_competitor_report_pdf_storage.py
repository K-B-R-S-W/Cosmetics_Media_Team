from __future__ import annotations

from pathlib import Path

from competitors import check_run
from export import competitor_report_pdf as cr_pdf
from storage import s3


class _FakeResult:
    def __init__(self, data):
        self.data = data


class _FakeTable:
    def __init__(self, db, name):
        self._db = db
        self._name = name
        self._op = "select"
        self._payload = None
        self._filters = {}
        self._limit = None

    def select(self, *_args, **_kwargs):
        return self

    def eq(self, key, value):
        self._filters[key] = value
        return self

    def order(self, *_args, **_kwargs):
        return self

    def limit(self, n):
        self._limit = n
        return self

    def update(self, payload):
        self._op = "update"
        self._payload = dict(payload)
        return self

    def insert(self, payload):
        self._op = "insert"
        self._payload = dict(payload)
        return self

    def execute(self):
        rows = self._db.tables.setdefault(self._name, [])
        if self._op == "insert":
            row = {"id": f"rep-{len(rows) + 1}", **self._payload}
            rows.append(row)
            return _FakeResult([row])
        matched = [
            row for row in rows
            if all(row.get(k) == v for k, v in self._filters.items())
        ]
        if self._op == "update":
            for row in matched:
                row.update(self._payload)
            return _FakeResult(matched)
        if self._limit is not None:
            matched = matched[: self._limit]
        return _FakeResult(matched)


class _FakeDb:
    def __init__(self, tables=None):
        self.tables = tables or {}

    def table(self, name):
        return _FakeTable(self, name)


def _base_db():
    return _FakeDb({
        "competitor_check_runs": [
            {
                "id": "run-1",
                "status": "queued",
                "competitor_ids": ["c1"],
                "ads_per_competitor": 2,
                "cancel_requested": False,
            }
        ],
        "competitors": [{"id": "c1", "name": "Alpha", "platform": "facebook"}],
        "competitor_reports": [],
    })


def _patch_check_run(monkeypatch):
    monkeypatch.setattr(
        check_run,
        "capture_brands",
        lambda _db, _brands, **_kw: [{"competitor_id": "c1", "name": "Alpha", "ads_kept": 1, "cost_usd": 0.01}],
    )
    monkeypatch.setattr(check_run, "_load_snapshots", lambda _db, _brands: ([], [], {}))
    monkeypatch.setattr(check_run, "_previous_facts", lambda _db: None)
    monkeypatch.setattr(check_run, "run_tiktok_ads_step", lambda _db: {"lines": [], "cost_usd": 0.0})
    monkeypatch.setattr(check_run, "run_google_ads_step", lambda _db, _ids: {"lines": [], "spend_usd": 0.0})


def test_competitor_report_prefix_is_not_covered_by_expiry_rules():
    key = cr_pdf.competitor_report_pdf_key("rep-123")
    assert key == "competitor-reports/rep-123.pdf"
    for prefix in s3.EXPIRING_PREFIXES:
        assert not key.startswith(prefix)


def test_run_check_renders_and_uploads_pdf_and_sets_pdf_key(monkeypatch):
    db = _base_db()
    _patch_check_run(monkeypatch)
    uploaded = []

    monkeypatch.setattr(s3, "is_configured", lambda: True)
    monkeypatch.setattr(
        cr_pdf,
        "build_competitor_report_pdf",
        lambda _report, out: Path(out).write_bytes(b"%PDF-1.4\n") and Path(out),
    )
    monkeypatch.setattr(
        s3,
        "upload_file",
        lambda path, key, content_type=None: uploaded.append((Path(path).exists(), key, content_type)) or key,
    )

    out = check_run.run_check(db, "run-1", allow_ai=False)
    assert out["report_id"] == "rep-1"
    assert db.tables["competitor_check_runs"][0]["status"] == "completed"
    assert db.tables["competitor_reports"][0]["pdf_key"] == "competitor-reports/rep-1.pdf"
    assert uploaded == [(True, "competitor-reports/rep-1.pdf", "application/pdf")]


def test_run_check_completes_with_null_pdf_key_when_renderer_raises(monkeypatch):
    db = _base_db()
    _patch_check_run(monkeypatch)

    monkeypatch.setattr(s3, "is_configured", lambda: True)
    monkeypatch.setattr(
        cr_pdf,
        "build_competitor_report_pdf",
        lambda *_a, **_kw: (_ for _ in ()).throw(RuntimeError("font missing")),
    )

    check_run.run_check(db, "run-1", allow_ai=False)
    assert db.tables["competitor_check_runs"][0]["status"] == "completed"
    assert db.tables["competitor_reports"][0].get("pdf_key") is None


def test_run_check_skips_pdf_when_storage_not_configured(monkeypatch):
    db = _base_db()
    _patch_check_run(monkeypatch)
    called = {"render": False}

    monkeypatch.setattr(s3, "is_configured", lambda: False)
    monkeypatch.setattr(
        cr_pdf,
        "build_competitor_report_pdf",
        lambda *_a, **_kw: called.update(render=True),
    )

    check_run.run_check(db, "run-1", allow_ai=False)
    assert called["render"] is False
    assert db.tables["competitor_reports"][0].get("pdf_key") is None


def test_cancelled_run_renders_no_pdf(monkeypatch):
    db = _base_db()
    called = {"render": False}
    monkeypatch.setattr(s3, "is_configured", lambda: True)
    monkeypatch.setattr(
        cr_pdf,
        "render_and_upload_competitor_report_pdf",
        lambda *_a, **_kw: called.update(render=True),
    )

    def cancel_capture(_db, _brands, **_kw):
        db.tables["competitor_check_runs"][0]["cancel_requested"] = True
        return []

    monkeypatch.setattr(check_run, "capture_brands", cancel_capture)
    out = check_run.run_check(db, "run-1", allow_ai=False)
    assert out["status"] == "cancelled"
    assert called["render"] is False


def test_backfill_skips_existing_pdf_keys_and_supports_dry_run(monkeypatch):
    db = _FakeDb({
        "competitor_reports": [
            {"id": "rep-new", "created_at": "2026-12-03T10:00:00Z", "pdf_key": None, "facts_json": {}, "verdict_json": {}},
            {"id": "rep-done", "created_at": "2026-12-02T10:00:00Z", "pdf_key": "competitor-reports/rep-done.pdf", "facts_json": {}, "verdict_json": {}},
            {"id": "rep-old", "created_at": "2026-12-01T10:00:00Z", "pdf_key": None, "facts_json": {}, "verdict_json": {}},
        ]
    })

    dry = cr_pdf.backfill_competitor_report_pdfs(db, dry_run=True)
    assert dry == {"dry_run": True, "would_render": 2, "rendered": 0, "skipped": 1, "failed": 0}

    uploaded = []
    monkeypatch.setattr(s3, "is_configured", lambda: True)
    monkeypatch.setattr(
        cr_pdf,
        "build_competitor_report_pdf",
        lambda _report, out: Path(out).write_bytes(b"%PDF-1.4\n") and Path(out),
    )
    monkeypatch.setattr(s3, "upload_file", lambda _p, key, content_type=None: uploaded.append(key) or key)

    real = cr_pdf.backfill_competitor_report_pdfs(db, limit=1, dry_run=False)
    assert real == {"dry_run": False, "rendered": 1, "skipped": 1, "failed": 0}
    assert uploaded == ["competitor-reports/rep-new.pdf"]
    assert db.tables["competitor_reports"][0]["pdf_key"] == "competitor-reports/rep-new.pdf"
    assert db.tables["competitor_reports"][2]["pdf_key"] is None


def test_backfill_force_overwrites_existing_pdf_keys_and_reports_dry_run(monkeypatch, capsys):
    db = _FakeDb({
        "competitor_reports": [
            {"id": "rep-new", "created_at": "2026-12-03T10:00:00Z", "pdf_key": None, "facts_json": {}, "verdict_json": {}},
            {"id": "rep-done", "created_at": "2026-12-02T10:00:00Z", "pdf_key": "competitor-reports/rep-done.pdf", "facts_json": {}, "verdict_json": {}},
        ]
    })

    dry = cr_pdf.backfill_competitor_report_pdfs(db, dry_run=True, force=True)
    assert dry == {
        "dry_run": True,
        "force": True,
        "would_render": 2,
        "would_overwrite": 1,
        "rendered": 0,
        "skipped": 0,
        "failed": 0,
    }

    uploaded = []
    monkeypatch.setattr(s3, "is_configured", lambda: True)
    monkeypatch.setattr(
        cr_pdf,
        "build_competitor_report_pdf",
        lambda _report, out: Path(out).write_bytes(b"%PDF-1.4\n") and Path(out),
    )
    monkeypatch.setattr(s3, "upload_file", lambda _p, key, content_type=None: uploaded.append(key) or key)

    real = cr_pdf.backfill_competitor_report_pdfs(db, dry_run=False, force=True)
    assert real == {
        "dry_run": False,
        "force": True,
        "rendered": 2,
        "overwritten": 1,
        "skipped": 0,
        "failed": 0,
    }
    assert uploaded == ["competitor-reports/rep-new.pdf", "competitor-reports/rep-done.pdf"]

    import db.client as db_client

    monkeypatch.setattr(db_client, "get_db", lambda: db)
    rc = cr_pdf.main(["--backfill", "--force", "--dry-run"])
    assert rc == 0
    out = capsys.readouterr().out
    assert '"force": true' in out
    assert '"would_overwrite": 2' in out


def test_build_competitor_report_pdf_renders_valid_multipage_pdf(tmp_path):
    sample_report = {
        "id": "rep-sample",
        "created_at": "2026-12-03T09:29:00Z",
        "facts_json": {
            "first_captured_at": "2026-11-20T00:00:00Z",
            "latest_captured_at": "2026-12-03T09:29:00Z",
            "capture_count": 3,
            "history_state": "comparable",
            "ranking": {
                "rows": [
                    {
                        "competitor_id": "c1",
                        "name": "Spa Ceylon",
                        "rank": 1,
                        "movement_label": "up",
                        "values": {
                            "followers_growth_pct": 4.2,
                            "active_ads": 5,
                            "new_ads": 2,
                            "avg_days_running_active": 38,
                        },
                    },
                    {
                        "competitor_id": "c2",
                        "name": "Janet",
                        "rank": 2,
                        "movement_label": "new",
                        "values": {
                            "followers_growth_pct": None,
                            "active_ads": 3,
                            "new_ads": 1,
                            "avg_days_running_active": 14,
                        },
                    },
                ],
                "unranked": [],
            },
            "competitors": [
                {
                    "competitor_id": "c1",
                    "name": "Spa Ceylon",
                    "capture_count": 3,
                    "history_state": "comparable",
                    "followers": {
                        "instagram": {
                            "latest": 120500,
                            "previous": 115600,
                            "change_previous": {"absolute": 4900, "percent": 4.2},
                            "history": [
                                {"captured_at": "2026-11-20T00:00:00Z", "followers": 110000},
                                {"captured_at": "2026-11-27T00:00:00Z", "followers": 115600},
                                {"captured_at": "2026-12-03T00:00:00Z", "followers": 120500},
                            ],
                        }
                    },
                    "ads": {
                        "active": 5,
                        "kept": 5,
                        "new": ["a1", "a2"],
                        "rotated_out": [],
                        "stopped": [],
                        "longest_running": {"days_running": 42},
                        "platforms": ["meta"],
                        "variants": 6,
                        "detail": [
                            {
                                "ad_id": "a1",
                                "start_date": "2026-10-22",
                                "days_running": 42,
                                "is_active": True,
                                "platforms": ["meta"],
                                "text_excerpt": "Festive glow serum bundle",
                            },
                            {
                                "ad_id": "a2",
                                "start_date": "2026-11-30",
                                "days_running": 3,
                                "is_active": True,
                                "platforms": ["meta"],
                                "text_excerpt": "අලුත් තුර්මරික් සීරම්",
                            },
                        ],
                    },
                }
            ],
        },
        "verdict_json": {
            "overall_summary": "Spa Ceylon led follower growth while keeping 5 active ads.",
            "recommended_actions": ["Test festive bundle messaging.", "Watch Janet's new Meta launches."],
            "per_competitor": [
                {
                    "competitor_id": "c1",
                    "verdict": "Strong momentum across Instagram and Meta ads.",
                    "strengths": ["+4.2% follower growth", "42-day evergreen creative"],
                    "risks": ["High spend concentration on Meta"],
                }
            ],
        },
    }
    out = tmp_path / "sample.pdf"
    written = cr_pdf.build_competitor_report_pdf(sample_report, out)
    data = written.read_bytes()
    assert data.startswith(b"%PDF")
    assert len(data) > 1000
    import pymupdf

    doc = pymupdf.open(str(written))
    assert doc.page_count >= 4
    doc.close()
