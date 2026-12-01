"""CHECKPOINT 17: ONE worker, one Machine, Product Intel included.

These tests pin the shared-worker contract without starting a process, a Fly
Machine, a database or a scan:

* Product Intel is claimed only when no Analyzer, scraper or check row waits;
* the claim is re-tried after each finished store, so a new upload waits at most
  for the store in flight;
* the store's OWN deadlines are used and the global WORKER_* timeouts are not;
* queued/running Product Intel rows keep the Machine alive;
* SIGTERM finishes the store as Partial through the existing graceful path;
* the runner's reapers never touch product_intel_scan_jobs, and startup recovery
  uses product_intel.worker.recover_stale_jobs;
* the heartbeat key stays `__system_worker_heartbeat` and its payload names the
  kind of work that is running.
"""

from __future__ import annotations

import inspect
import signal
from types import SimpleNamespace
from unittest.mock import MagicMock

import pytest

from product_intel import worker as product_intel_worker
from product_intel.models import ExtractionResult
from tests.product_intel_fake_db import FakeDb
from worker import runner


# --------------------------------------------------------------- helpers ----


def _service() -> runner.WorkerService:
    """A WorkerService with no database, signal or heartbeat side effects."""
    service = runner.WorkerService.__new__(runner.WorkerService)
    service.running = True
    service.active_job_id = None
    service.active_product_intel_job_id = None
    service.active_work = None
    service.claim_manager = SimpleNamespace(worker_id="shared-worker-1")
    service.heartbeat_monitor = SimpleNamespace(start=lambda: None, stop=lambda: None)
    service.system_status = "SYSTEM ONLINE"
    service.worker_state = "systemd active"
    service.model_state = "Active"
    service.status_code = "200 OK"
    service.last_error = None
    service._ping_heartbeat = lambda: None
    return service


@pytest.fixture(autouse=True)
def _clear_product_intel_shutdown():
    """The Product Intel stop flag is module-global; never leak it between tests."""
    product_intel_worker.SHUTDOWN.clear()
    yield
    product_intel_worker.SHUTDOWN.clear()


def _fake_db(rows: dict[str, list[dict]] | None = None):
    """A PostgREST-shaped stand-in that answers each table with its own rows."""
    rows = rows or {}

    def table(name):
        chain = MagicMock()
        for method in ("select", "in_", "eq", "order", "limit"):
            getattr(chain, method).return_value = chain
        chain.execute.return_value = MagicMock(data=list(rows.get(name, [])))
        return chain

    db = MagicMock()
    db.table.side_effect = table
    return db


def _store(is_own: bool = False) -> dict:
    return {
        "id": "s1",
        "domain": "cosmetics.lk" if is_own else "shop1.lk",
        "display_name": "Cosmetics.lk" if is_own else "Shop 1",
        "is_own": is_own,
        "platform": "shopify",
        "extraction_route": "shopify_feed_country_lk" if is_own else "shopify_feed",
        "base_url": "https://u71ajc-11.myshopify.com" if is_own else "https://shop1.lk",
        "feed_origin": "https://u71ajc-11.myshopify.com" if is_own else "https://shop1.lk",
        "brand_source": "vendor",
        "stock_source": "country_lk_feed" if is_own else "feed",
    }


def _scan() -> dict:
    return {
        "id": "scan-1",
        "mode": "full_catalogue",
        "scope": "full_catalogue",
        "status": "queued",
        "stop_requested_at": None,
    }


def _offer() -> dict:
    return {
        "external_product_id": "p1",
        "external_variant_id": "v1",
        "variant_key": "v1",
        "handle": "p1",
        "title": "CeraVe SA Smoothing Cleanser 473ml",
        "brand_raw": "CeraVe",
        "brand_key": "cerave",
        "size_text": "473ml",
        "size_value": 473,
        "size_unit": "ml",
        "source_url": "https://shop1.lk/products/p1",
        "extraction_route": "shopify_feed",
        "stock_state": "in_stock",
        "stock_source": "feed",
        "currency": "LKR",
        "regular_price_text": "15000",
        "original_price_text": "15000",
        "price_lkr": 15000,
        "effective_price_lkr": 15000,
    }


def _product_intel_db(*, job_status: str = "running") -> FakeDb:
    return FakeDb(
        {
            "product_intel_stores": [_store()],
            "product_intel_scans": [_scan()],
            "product_intel_store_scans": [
                {
                    "id": "ss1",
                    "scan_id": "scan-1",
                    "store_id": "s1",
                    "status": "queued",
                    "scope": "full_catalogue",
                }
            ],
            "product_intel_scan_jobs": [
                {
                    "id": "pi-1",
                    "scan_id": "scan-1",
                    "store_id": "s1",
                    "status": job_status,
                    "worker_id": "shared-worker-1",
                    "soft_deadline_sec": 3600,
                    "hard_deadline_sec": 4200,
                }
            ],
            "product_intel_offers": [],
            "product_intel_own_variants": [],
            "product_intel_matches": [],
            "product_intel_events": [],
        }
    )


# ----------------------------------------------------- claim and priority ---


def test_product_intel_jobs_are_drained_one_at_a_time_when_nothing_waits(monkeypatch):
    service = _service()
    db = _fake_db()
    jobs = [{"id": "pi-1"}, {"id": "pi-2"}]
    ran = []

    monkeypatch.setattr(service, "_claim_product_intel_job", lambda _db: jobs.pop(0) if jobs else None)
    monkeypatch.setattr(service, "_run_product_intel_job", lambda _db, job: ran.append(job["id"]))

    assert service._process_product_intel_jobs(db) is True
    # Both stores ran, in order, and the third claim found nothing.
    assert ran == ["pi-1", "pi-2"]


def test_an_analyzer_job_waiting_stops_product_intel_being_claimed(monkeypatch):
    service = _service()
    db = _fake_db({"analysis_jobs": [{"id": "job-1"}]})
    claimed = []
    monkeypatch.setattr(
        service,
        "_claim_product_intel_job",
        lambda _db: claimed.append("claim") or {"id": "pi-1"},
    )
    monkeypatch.setattr(service, "_run_product_intel_job", lambda _db, _job: claimed.append("run"))

    assert service._process_product_intel_jobs(db) is False
    assert claimed == []


def test_the_queue_is_rechecked_after_each_store_so_a_upload_waits_one_store(monkeypatch):
    service = _service()
    other_work = {"value": False}

    def has_other(_db):
        return other_work["value"]

    monkeypatch.setattr(service, "_other_queues_have_work", has_other)
    jobs = [{"id": "pi-1"}, {"id": "pi-2"}]
    ran = []

    def run(_db, job):
        ran.append(job["id"])
        # An Analyzer upload arrives while the first store runs.
        other_work["value"] = True

    monkeypatch.setattr(service, "_claim_product_intel_job", lambda _db: jobs.pop(0))
    monkeypatch.setattr(service, "_run_product_intel_job", run)

    assert service._process_product_intel_jobs(_fake_db()) is True
    assert ran == ["pi-1"], "the second store must wait for the Analyzer job"


def test_the_claim_is_the_product_intel_function_not_the_analyzer_claim():
    from product_intel import repository as product_intel_repository

    source = inspect.getsource(runner.WorkerService._claim_product_intel_job)
    assert "claim_next_job(" in source
    assert "claim_next_product_intel_job" in inspect.getsource(
        product_intel_repository.claim_next_job
    )
    assert "claim_next_scraper_run" not in source
    assert "claim_next_processing_job" not in source


# --------------------------------------------------------- queue presence ---


def test_a_queued_or_running_product_intel_job_counts_as_work():
    service = _service()
    for status in ("queued", "running"):
        db = _fake_db({"product_intel_scan_jobs": [{"id": "pi-1", "status": status}]})
        assert service._product_intel_has_work(db) is True
        assert service._queues_have_work(db) is True


def test_an_empty_product_intel_queue_is_not_work():
    service = _service()
    db = _fake_db(
        {
            "analysis_jobs": [],
            "scraper_runs": [],
            "competitor_check_runs": [],
            "product_intel_scan_jobs": [],
        }
    )
    assert service._product_intel_has_work(db) is False
    assert service._queues_have_work(db) is False


def test_the_gate_keeps_the_machine_alive_for_a_queued_product_intel_job(monkeypatch):
    from worker.idle_exit import IdleExitPolicy

    service = _service()
    db = _fake_db({"product_intel_scan_jobs": [{"id": "pi-1", "status": "queued"}]})
    policy = IdleExitPolicy(60)
    policy.idle_since = 10.0

    messages = []
    monkeypatch.setattr(runner.logger, "info", lambda fmt, *args: messages.append(fmt % args))

    service._keep_alive_for_gate(policy, "the deployment pause gate is on", db=db)

    assert policy.idle_since is None, "the idle window must be reset"
    assert any("Product Intel job is queued or running" in line for line in messages)


# ------------------------------------------------------------- deadlines ----


@pytest.mark.parametrize(
    ("job", "expected"),
    [
        ({}, (3600, 4200)),
        ({"soft_deadline_sec": 3600, "hard_deadline_sec": 4200}, (3600, 4200)),
        ({"soft_deadline_sec": 5400, "hard_deadline_sec": 6000}, (5400, 6000)),
        ({"soft_deadline_sec": 4200, "hard_deadline_sec": 4800}, (4200, 4800)),
        ({"soft_deadline_sec": 2400, "hard_deadline_sec": 3000}, (2400, 3000)),
        ({"soft_deadline_sec": 5400}, (5400, 6000)),
        ({"soft_deadline_sec": "not-a-number"}, (3600, 4200)),
    ],
)
def test_the_deadline_comes_from_the_job_row(job, expected):
    assert runner.product_intel_job_deadlines(job) == expected


def test_the_global_worker_timeouts_never_change_a_store_deadline(monkeypatch):
    monkeypatch.setenv("WORKER_SCRAPER_HARD_TIMEOUT_SEC", "120")
    monkeypatch.setenv("WORKER_JOB_HARD_TIMEOUT_SEC", "60")
    assert runner.product_intel_job_deadlines(
        {"soft_deadline_sec": 5400, "hard_deadline_sec": 6000}
    ) == (5400, 6000)
    assert runner.product_intel_job_deadlines({}) == (3600, 4200)


def test_the_runner_wraps_the_store_in_its_own_hard_deadline(monkeypatch):
    service = _service()
    recorded = {}
    calls = {}

    class RecordingDeadline:
        def __init__(self, seconds, label=None):
            recorded["seconds"] = seconds
            recorded["label"] = label

        def __enter__(self):
            return self

        def __exit__(self, *_exc):
            return False

    class FakeHeartbeat:
        def __init__(self, db, worker_id):
            calls["heartbeat"] = (worker_id, db)

        def start(self):
            calls["started"] = True

        def stop(self):
            calls["stopped"] = True

    def fake_process_job(job_id, worker_id, *, db=None, heartbeat=None):
        calls["job"] = (job_id, worker_id)
        calls["active_work"] = service.active_work
        return True

    monkeypatch.setenv("WORKER_SCRAPER_HARD_TIMEOUT_SEC", "120")
    monkeypatch.setenv("WORKER_JOB_HARD_TIMEOUT_SEC", "60")
    monkeypatch.setattr(runner, "HardDeadline", RecordingDeadline)
    monkeypatch.setattr(product_intel_worker, "ProductIntelHeartbeat", FakeHeartbeat)
    monkeypatch.setattr(product_intel_worker, "process_job", fake_process_job)

    db = _fake_db()
    service._run_product_intel_job(
        db,
        {"id": "pi-1", "store_id": "s1", "soft_deadline_sec": 5400, "hard_deadline_sec": 6000},
    )

    assert recorded["seconds"] == 6000
    assert "product intel pi-1" in recorded["label"]
    assert calls["job"] == ("pi-1", "shared-worker-1")
    assert calls["heartbeat"][0] == "shared-worker-1"
    assert calls["started"] is True and calls["stopped"] is True
    assert calls["active_work"]["kind"] == "product_intel"
    assert calls["active_work"]["hard_timeout_sec"] == 6000
    assert service.active_work is None
    assert service.active_product_intel_job_id is None


# ---------------------------------------------------------------- SIGTERM ---


def test_sigterm_on_a_store_sets_the_graceful_shutdown_flag(monkeypatch):
    service = _service()
    product_intel_worker.SHUTDOWN.clear()
    service.active_work = {"kind": "product_intel", "id": "pi-1"}
    exited = []
    monkeypatch.setattr(service, "_exit_now", lambda code: exited.append(code))

    service._handle_shutdown(signal.SIGTERM, None)

    assert product_intel_worker.SHUTDOWN.is_set(), "the store must stop between requests"
    assert exited == [], "the store must finish, not be killed immediately"
    assert service.running is False
    product_intel_worker.SHUTDOWN.clear()


def test_a_sigterm_store_finishes_partial_and_keeps_the_rows_it_already_has(monkeypatch):
    """The real process_job path, with dispatch stopping exactly as it does on SIGTERM.

    The existing graceful path stops the fetch between requests, marks the store
    and the job Partial, writes the store/job bookkeeping rows and keeps every
    offer that was already stored. It does not delete anything and it never
    leaves a `running` row behind, which is what "no lost rows" means here.
    """
    db = _product_intel_db()
    # An offer from an earlier scan: it must survive the interrupted store.
    db.tables["product_intel_offers"].append(
        {
            "id": "old-offer",
            "store_id": "s1",
            "external_product_id": "old",
            "variant_key": "old",
            "effective_price_lkr": 9900,
            "stock_state": "in_stock",
            "missing_full_scans": 0,
            "first_missing_scan_id": None,
            "extraction_route": "shopify_feed",
        }
    )

    def fake_dispatch(_job, _scan, _store, *, control, db, progress=None):
        # SIGTERM arrives mid-store; the next control check sees it.
        product_intel_worker.SHUTDOWN.set()
        result = ExtractionResult(
            store_domain="shop1.lk",
            route="shopify_feed",
            status="complete",
            scope="full_catalogue",
            offers=[_offer()],
            pages_attempted=1,
            pages_read=1,
            expected_records=1,
            records_read=1,
            price_parse_rate=100.0,
        )
        # This is the real dispatch_extraction final step below, replayed here.
        if control.should_stop() and result.status not in ("blocked", "failed", "partial"):
            result.status = "partial"
            result.add_error(control.reason or "stopped", "Product Intel job stopped")
        assert control.reason == "shutdown"
        return result

    monkeypatch.setattr(product_intel_worker, "dispatch_extraction", fake_dispatch)

    assert product_intel_worker.process_job("pi-1", "shared-worker-1", db=db) is True

    job = db.tables["product_intel_scan_jobs"][0]
    store_scan = db.tables["product_intel_store_scans"][0]
    assert job["status"] == "partial"
    assert job["error_message"] == "Product Intel job stopped"
    assert store_scan["status"] == "partial"
    assert store_scan["errors"][0]["class"] == "shutdown"
    # The earlier offer is still there; nothing was deleted or replaced by null.
    stored = {row["external_product_id"] for row in db.tables["product_intel_offers"]}
    assert "old" in stored
    assert all(str(row.get("status") or "") != "running" for row in db.tables["product_intel_scan_jobs"])


def test_the_real_dispatch_marks_a_stopped_store_partial():
    source = inspect.getsource(product_intel_worker.dispatch_extraction)
    assert 'control.should_stop() and result.status not in ("blocked", "failed", "partial")' in source
    assert 'result.status = "partial"' in source


# --------------------------------------------------------------- recovery ---


def test_the_runner_reapers_never_touch_product_intel_rows():
    for method in (
        runner.WorkerService._recover_stale_jobs,
        runner.WorkerService._reap_stale_scrapers,
    ):
        source = inspect.getsource(method)
        assert "product_intel_scan_jobs" not in source
        assert "product_intel" not in source


def test_startup_recovery_uses_the_product_intel_recoverer(monkeypatch):
    service = _service()
    called = {}

    def fake_recover(*, db=None, stale_after_sec=None):
        called["db"] = db
        return 2

    monkeypatch.setattr(product_intel_worker, "recover_stale_jobs", fake_recover)
    db = _fake_db()
    assert service._recover_stale_product_intel_jobs(db) == 2
    assert called["db"] is db

    source = inspect.getsource(runner.WorkerService._startup_recovery)
    assert "stale product intel jobs" in source
    assert "_recover_stale_product_intel_jobs" in source


def test_a_running_product_intel_row_is_not_closed_by_the_analysis_recovery():
    """The Analysis reclaimer selects analysis_jobs only, so a live store is safe."""
    source = inspect.getsource(runner.WorkerService._recover_stale_jobs)
    assert 'db.table("analysis_jobs")' in source
    assert "product_intel" not in source


# -------------------------------------------------------------- heartbeat ---


def test_the_heartbeat_payload_names_the_running_kind():
    service = _service()
    cases = {
        "job": "analysis",
        "scraper": "scrape",
        "product_intel": "product_intel",
        "competitor_check": "competitor_check",
    }
    for kind, label in cases.items():
        service.active_work = {"kind": kind, "id": "work-1", "started_at": 1.0}
        assert service._heartbeat_payload()["running_job_kind"] == label
    service.active_work = None
    assert service._heartbeat_payload()["running_job_kind"] is None


def test_the_product_intel_job_heartbeat_uses_its_own_row(monkeypatch):
    service = _service()
    service.active_product_intel_job_id = "pi-1"
    calls = {}

    def fake_heartbeat(job_id, worker_id, *, db=None):
        calls["heartbeat"] = (job_id, worker_id)
        return True

    import product_intel.repository as repository

    monkeypatch.setattr(repository, "heartbeat_job", fake_heartbeat)
    monkeypatch.setattr("db.client.get_db", lambda: "db-client")

    service._ping_job_heartbeat()

    assert calls["heartbeat"] == ("pi-1", "shared-worker-1")


def test_the_shared_heartbeat_key_is_still_the_one_the_badge_reads():
    service = _service()
    payload = service._heartbeat_payload()
    assert "running_job_kind" in payload
    assert "active_work" in payload
    source = inspect.getsource(runner.WorkerService._ping_heartbeat)
    assert '"key": "__system_worker_heartbeat"' in source


def test_a_sigterm_stops_the_same_iteration_from_claiming_new_work():
    """The guard must sit before the Analyzer claim, after the inline work."""
    source = inspect.getsource(runner.WorkerService.run_daemon)
    guard_at = source.index("if not self.running:")
    product_intel_at = source.index("_process_product_intel_jobs(")
    claim_at = source.index("claim_next_job(")
    assert product_intel_at < guard_at < claim_at
