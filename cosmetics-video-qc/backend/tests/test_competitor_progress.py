from __future__ import annotations

from unittest.mock import MagicMock, patch

from competitors.ad_capture import PlatformStatus, ProfileCostBudget, capture_profiles_only
from competitors.ingest_competitor import ingest_all_active_competitors
from competitors.scan_progress import (
    PHASE_DONE,
    PHASE_SAVING,
    PHASE_SCANNING,
    PHASE_STARTING,
    PROGRESS_COLUMNS,
    ScraperProgress,
    format_target_label,
    looks_like_missing_column,
    progress_percent,
)
from worker.runner import WorkerService


class _FakeScraperTable:
    def __init__(self, *, missing_progress_columns: bool = False, cancel_after: int | None = None):
        self.missing_progress_columns = missing_progress_columns
        self.cancel_after = cancel_after
        self.updates: list[tuple[dict, dict]] = []
        self.status = "running"
        self.select_calls = 0

    def update(self, payload: dict):
        return _FakeUpdate(self, dict(payload))

    def select(self, *_args, **_kwargs):
        return _FakeSelect(self)


class _FakeUpdate:
    def __init__(self, table: _FakeScraperTable, payload: dict):
        self._table = table
        self._payload = payload
        self._filters: dict[str, object] = {}

    def eq(self, key: str, value: object):
        self._filters[key] = value
        return self

    def execute(self):
        if self._table.missing_progress_columns and any(
            key in PROGRESS_COLUMNS for key in self._payload
        ):
            raise RuntimeError(
                "PGRST204: Could not find the 'progress_phase' column of 'scraper_runs' in the schema cache"
            )
        if self._filters.get("status") == "running" and self._table.status != "running":
            return MagicMock(data=[])
        self._table.updates.append((self._payload, dict(self._filters)))
        if "status" in self._payload:
            self._table.status = str(self._payload["status"])
        return MagicMock(data=[{"id": self._filters.get("id")}])


class _FakeSelect:
    def __init__(self, table: _FakeScraperTable):
        self._table = table

    def eq(self, *_args, **_kwargs):
        return self

    def limit(self, *_args, **_kwargs):
        return self

    def execute(self):
        self._table.select_calls += 1
        cancelled = (
            self._table.cancel_after is not None
            and self._table.select_calls > self._table.cancel_after
        )
        return MagicMock(data=[{"details": {"cancel_requested": cancelled}}])


class _FakeDB:
    def __init__(self, table: _FakeScraperTable, rpc_rows: list[dict] | None = None):
        self._table = table
        self._rpc_rows = rpc_rows or []

    def table(self, name: str):
        assert name == "scraper_runs"
        return self._table

    def rpc(self, name: str, _params: dict):
        assert name == "claim_next_scraper_run"
        return MagicMock(execute=lambda: MagicMock(data=list(self._rpc_rows)))


def test_progress_percent_honest_bounds():
    assert progress_percent("queued") is None
    assert progress_percent(PHASE_STARTING) is None
    assert progress_percent(PHASE_SCANNING, done=None, total=10) is None
    assert progress_percent(PHASE_SCANNING, done=3, total=0) is None
    assert progress_percent(PHASE_SCANNING, done=-1, total=10) is None
    assert progress_percent(PHASE_SCANNING, done=0, total=17) == 0
    assert progress_percent(PHASE_SCANNING, done=7, total=17) == 39
    assert progress_percent(PHASE_SCANNING, done=17, total=17) == 95
    assert progress_percent(PHASE_SCANNING, done=25, total=17) == 95
    assert progress_percent(PHASE_SAVING) == 97
    assert progress_percent(PHASE_DONE) == 100


def test_format_target_label_uses_platform_display_names():
    assert format_target_label("Glow Beauty", "instagram") == "Glow Beauty · Instagram"
    assert format_target_label("Glow Beauty", "tiktok") == "Glow Beauty · TikTok"
    assert format_target_label("Glow Beauty", "youtube") == "Glow Beauty · YouTube"
    assert format_target_label("Glow Beauty", "facebook") == "Glow Beauty · Facebook"


def test_scraper_progress_throttles_and_stops_after_close():
    now = [100.0]
    table = _FakeScraperTable()
    db = _FakeDB(table)
    writer = ScraperProgress(db, "run-1", interval_sec=2.0, clock=lambda: now[0])

    writer.update(PHASE_STARTING, force=True)
    writer.update(PHASE_SCANNING, done=0, total=3, label="Brand A · Instagram")
    now[0] += 0.5
    writer.update(PHASE_SCANNING, done=1, total=3, label="Brand B · TikTok")
    now[0] += 2.5
    writer.update(PHASE_SCANNING, done=2, total=3, label="Brand C · YouTube")
    writer.update(PHASE_SAVING, done=3, total=3)
    writer.mark_done(done=3, total=3)
    writer.update(PHASE_SCANNING, done=1, total=3, label="Ignored · Instagram", force=True)

    phases = [payload["progress_phase"] for payload, _ in table.updates]
    assert phases == [PHASE_STARTING, PHASE_SCANNING, PHASE_SCANNING, PHASE_SAVING, PHASE_DONE]
    assert all(filters == {"id": "run-1", "status": "running"} for _, filters in table.updates)
    assert writer.closed is True


def test_scraper_progress_disables_on_missing_column():
    table = _FakeScraperTable(missing_progress_columns=True)
    db = _FakeDB(table)
    writer = ScraperProgress(db, "run-1", interval_sec=0.0)

    writer.update(PHASE_STARTING, force=True)
    assert writer.disabled is True
    writer.update(PHASE_SCANNING, done=1, total=2, label="Brand A · Instagram", force=True)
    assert table.updates == []
    assert looks_like_missing_column(
        RuntimeError("column scraper_runs.progress_phase does not exist (42703)")
    )


def test_ingest_all_active_competitors_calls_on_progress_and_respects_cancel():
    targets = [
        {"platform": "instagram", "handle": "brand_a", "name": "Brand A", "is_own": False},
        {"platform": "tiktok", "handle": "brand_b", "name": "Brand B", "is_own": False},
        {"platform": "youtube", "handle": "brand_c", "name": "Brand C", "is_own": False},
    ]
    calls: list[tuple[int, int, str]] = []
    table = _FakeScraperTable()
    db = _FakeDB(table)

    with (
        patch("competitors.ingest_competitor.get_db", return_value=db),
        patch("competitors.ingest_competitor._active_targets", return_value=targets),
        patch("competitors.ingest_competitor.ingest_competitor", return_value={"added": 2, "skipped": False}),
        patch("competitors.ingest_competitor._ping_account_progress"),
    ):
        res = ingest_all_active_competitors(
            batch_run_id="run-1",
            on_progress=lambda d, t, lbl: calls.append((d, t, lbl)),
        )

    assert res["posts_added"] == 6
    assert calls == [
        (0, 3, "Brand A · Instagram"),
        (1, 3, "Brand B · TikTok"),
        (2, 3, "Brand C · YouTube"),
        (3, 3, "Brand C · YouTube"),
    ]

    cancel_table = _FakeScraperTable(cancel_after=1)
    cancel_db = _FakeDB(cancel_table)
    cancel_calls: list[tuple[int, int, str]] = []
    with (
        patch("competitors.ingest_competitor.get_db", return_value=cancel_db),
        patch("competitors.ingest_competitor._active_targets", return_value=targets),
        patch("competitors.ingest_competitor.ingest_competitor", return_value={"added": 1, "skipped": False}),
        patch("competitors.ingest_competitor._ping_account_progress"),
    ):
        cancel_res = ingest_all_active_competitors(
            batch_run_id="run-2",
            on_progress=lambda d, t, lbl: cancel_calls.append((d, t, lbl)),
        )

    assert cancel_res["cancelled"] is True
    assert cancel_res["skipped_targets"] == 2
    assert len(cancel_res["per_target"]) == 1
    assert cancel_calls == [
        (0, 3, "Brand A · Instagram"),
        (1, 3, "Brand B · TikTok"),
    ]


def test_capture_profiles_only_calls_on_progress_and_respects_cancel():
    rows = [
        {"name": "Brand A", "platform": "instagram", "handle": "brand_a"},
        {"name": "Brand B", "platform": "tiktok", "handle": "brand_b"},
    ]
    calls: list[tuple[int, int, str]] = []
    ok_status = PlatformStatus(platform="instagram", kind="profile", status="ok", followers=100)

    with patch("competitors.ad_capture.capture_profile_for_row", return_value=ok_status):
        statuses = capture_profiles_only(
            MagicMock(),
            rows,
            budget=ProfileCostBudget(),
            on_progress=lambda d, t, lbl: calls.append((d, t, lbl)),
        )

    assert len(statuses) == 2
    assert calls == [
        (0, 2, "Brand A · Instagram"),
        (1, 2, "Brand B · TikTok"),
        (2, 2, "Brand B · TikTok"),
    ]

    seen = [0]

    def cancel_after_first() -> bool:
        seen[0] += 1
        return seen[0] > 1

    cancel_calls: list[tuple[int, int, str]] = []
    with patch("competitors.ad_capture.capture_profile_for_row", return_value=ok_status):
        statuses = capture_profiles_only(
            MagicMock(),
            rows,
            budget=ProfileCostBudget(),
            cancel_check=cancel_after_first,
            on_progress=lambda d, t, lbl: cancel_calls.append((d, t, lbl)),
        )

    assert [s.status for s in statuses] == ["ok", "skipped"]
    assert cancel_calls == [
        (0, 2, "Brand A · Instagram"),
        (1, 2, "Brand B · TikTok"),
    ]


def test_runner_final_status_write_succeeds_without_migration_055():
    for run_type in ("competitor_posts", "competitor_profiles"):
        table = _FakeScraperTable(missing_progress_columns=True)
        db = _FakeDB(
            table,
            rpc_rows=[{"id": f"run-{run_type}", "run_type": run_type, "platform": "all", "details": {}}],
        )
        service = WorkerService(persist=False)

        with (
            patch("competitors.ingest_competitor.get_db", return_value=db),
            patch(
                "competitors.ingest_competitor._active_targets",
                return_value=[{"platform": "instagram", "handle": "a", "name": "Brand A", "is_own": False}],
            ),
            patch(
                "competitors.ingest_competitor.ingest_competitor",
                return_value={"added": 1, "skipped": False},
            ),
            patch("competitors.ingest_competitor._ping_account_progress"),
            patch(
                "competitors.ad_capture.active_profile_rows",
                return_value=[{"name": "Brand A", "platform": "instagram", "handle": "a"}],
            ),
            patch(
                "competitors.ad_capture.capture_profile_for_row",
                return_value=PlatformStatus(platform="instagram", kind="profile", status="ok", followers=50),
            ),
        ):
            ran = service._process_pending_scrapers(db, deploy_paused=False)

        assert ran is True
        assert table.status == "success"
        assert len(table.updates) >= 1
        for payload, _ in table.updates:
            assert not any(key in PROGRESS_COLUMNS for key in payload)
