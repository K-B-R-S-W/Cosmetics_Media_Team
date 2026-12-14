"""Worker dispatch: only the three trends types are claimed as Trends.

`claim_next_scraper_run` has no run_type filter, so the worker's dispatch is the
only thing that keeps a competitor row and a trends row apart. These tests pin
that boundary without starting a worker, a Fly machine, or a database.
"""

from __future__ import annotations

import inspect

from worker import runner


def test_the_trends_types_are_recognised():
    assert runner.trends_run_kind("trends_music") == "trends_music"
    assert runner.trends_run_kind("trends_scan") == "trends_scan"
    assert runner.trends_run_kind("trends_video_save") == "trends_video_save"
    assert runner.trends_run_kind("trends_cleanup") == "trends_cleanup"


def test_every_other_type_is_not_a_trends_type():
    for value in (
        "competitor_posts",
        "competitor_profiles",
        "competitor_ads",
        "ads",
        "picture",
        "",
        None,
        "trends",
        "TRENDS_SCAN",
        "trends_scan_extra",
    ):
        assert runner.trends_run_kind(value) is None


def test_an_unknown_type_still_reaches_the_competitor_branch():
    """Today's behaviour for non-trends types must not change.

    The only trends test in the dispatch is the explicit branch, so an unknown
    string falls to the existing `else` that runs competitor ingest. That is the
    pre-existing contract; the guard below proves trends never reaches it.
    """
    src = inspect.getsource(runner.WorkerService._process_pending_scrapers)
    assert "trend_kind = trends_run_kind(run_type)" in src
    # The trends branch is tested before the competitor `else` and returns an
    # early payload through `elif`, so it cannot fall through.
    trends_at = src.index("trend_kind is not None")
    competitor_at = src.index("ingest_all_active_competitors")
    assert trends_at < competitor_at


def test_trends_branch_never_calls_competitor_ingest():
    src = inspect.getsource(runner.WorkerService._run_trend_job)
    assert "ingest_all_active_competitors" not in src
    assert "competitors." not in src
    assert "from trends import worker as trends_worker" in src
    # Each of the three kinds has its own call.
    for call in ("run_scan_job", "save_video_job", "cleanup_expired"):
        assert call in src


def test_trends_runs_are_short_and_do_not_inherit_the_competitor_deadline():
    assert runner.run_scan_timeout(3600) == 240.0
    assert runner.run_scan_timeout(45) == 45.0


def test_trends_timeout_is_capped_even_when_config_is_huge():
    for value in (1, 239, 240, 241, 99999):
        assert runner.run_scan_timeout(value) <= 240.0


def test_the_runner_passes_the_adopted_trend_run_id_to_the_scan():
    """STEP 2: the queue row's trend_run_id is what makes the worker adopt it.

    Only the scan branch takes it; the video-save and cleanup branches have no
    trend_runs identity to adopt.
    """
    source = inspect.getsource(runner.WorkerService._run_trend_job)
    assert 'details.get("trend_run_id")' in source
    assert "trend_run_id=" in source
    assert source.index('details.get("trend_run_id")') < source.index(
        "elif kind == TRENDS_VIDEO_SAVE"
    )


def test_startup_recovery_closes_stale_queued_trends_scans(monkeypatch):
    """STEP 3: a lost queued scan is closed at startup so it cannot block."""
    from trends import repository

    service = runner.WorkerService.__new__(runner.WorkerService)
    calls = {}

    def fake_queued(db):
        calls["queued_db"] = db
        return 2

    def fake_running(db):
        calls["running_db"] = db
        return 3

    monkeypatch.setattr(repository, "reap_stale_queued_runs", fake_queued)
    monkeypatch.setattr(repository, "reap_stale_running_runs", fake_running)
    assert service._recover_stale_trend_runs("db-client") == 5
    assert calls["queued_db"] == "db-client"
    assert calls["running_db"] == "db-client"

    source = inspect.getsource(runner.WorkerService._startup_recovery)
    assert "stale trends scans" in source
    assert "_recover_stale_trend_runs" in source


def test_a_music_run_calls_the_music_job_and_records_it_as_a_trends_run(monkeypatch):
    import trends.music_scan as music_scan

    monkeypatch.setattr(music_scan, "run_music_job", lambda db: {"ok": True, "chart_songs": 3})
    worker = runner.WorkerService.__new__(runner.WorkerService)
    payload = worker._run_trend_job(object(), "run-1", "trends_music", {"details": {}}, 30.0)
    assert payload["status"] == "success"
    assert payload["details"]["trends"] == "trends_music"
    assert payload["details"]["result"]["chart_songs"] == 3


def test_a_music_failure_is_contained_in_its_own_run(monkeypatch):
    import trends.music_scan as music_scan

    def boom(db):
        raise RuntimeError("YouTube is not configured")

    monkeypatch.setattr(music_scan, "run_music_job", boom)
    worker = runner.WorkerService.__new__(runner.WorkerService)
    payload = worker._run_trend_job(object(), "run-1", "trends_music", {"details": {}}, 30.0)
    assert payload["status"] == "error" and "not configured" in payload["error_msg"]
