"""Run the real worker loop against an in-memory fake queue.

This helper is executed by ``test_worker_loop_fake_queue.py`` as a subprocess so the
idle exit is a real process exit code. It never opens a database and never calls a
model: ``_process_claim_lifecycle`` is replaced with a fake that marks the in-memory
job completed.
"""
from __future__ import annotations

import argparse
import sys
from pathlib import Path
from types import SimpleNamespace

BACKEND = Path(__file__).resolve().parents[1]
if str(BACKEND) not in sys.path:
    sys.path.insert(0, str(BACKEND))

import db.client as db_client  # noqa: E402
import worker.runner as runner  # noqa: E402
from config.competitor_check import CHECK_RUN_KIND, POST_REFRESH_KIND  # noqa: E402
from worker.job_claim import JobClaimManager  # noqa: E402

ALLOWED_KINDS = {CHECK_RUN_KIND, POST_REFRESH_KIND}


class FakeResult:
    def __init__(self, data=None):
        self.data = data or []


class FakeRpc:
    def __init__(self, result):
        self.result = result

    def execute(self):
        return self.result


class FakeQuery:
    def __init__(self, db, table):
        self.db = db
        self.table = table
        self.operation = None
        self.filters = []
        self.payload = {}

    def _matches(self, row):
        for column, value in self.filters:
            if column in ("id", "worker_id", "status") and row.get(column) != value:
                return False
        return True

    def select(self, *_args):
        self.operation = "select"
        return self

    def update(self, payload):
        if "kind" in payload and payload["kind"] not in ALLOWED_KINDS:
            raise ValueError("competitor_check_runs_kind_check")
        self.operation = "update"
        self.payload = payload
        return self

    def in_(self, column, values):
        self.filters.append((column, values))
        return self

    def eq(self, column, value):
        self.filters.append((column, value))
        return self

    def limit(self, _count):
        return self

    def order(self, *_args, **_kwargs):
        return self

    def execute(self):
        if self.operation == "update":
            if self.table == "scraper_runs":
                for run in self.db.scraper_runs:
                    if self._matches(run):
                        run.update(self.payload)
                        return FakeResult([run])
            return FakeResult([])
        if self.operation != "select":
            raise AssertionError(f"unexpected {self.operation} on {self.table}")
        if self.table == "analysis_jobs":
            statuses = []
            for column, value in self.filters:
                if column == "status":
                    statuses = value if isinstance(value, list) else [value]
            rows = [{"id": job["id"]} for job in self.db.jobs if job["status"] in statuses]
            return FakeResult(rows[:1])
        if self.table == "scraper_runs":
            statuses = []
            for column, value in self.filters:
                if column == "status":
                    statuses = value if isinstance(value, list) else [value]
            rows = [{"id": run["id"]} for run in self.db.scraper_runs if run["status"] in statuses]
            return FakeResult(rows[:1])
        if self.table == "product_intel_scan_jobs":
            statuses = []
            for column, value in self.filters:
                if column == "status":
                    statuses = value if isinstance(value, list) else [value]
            rows = [
                {"id": job["id"]}
                for job in self.db.product_intel_jobs
                if job["status"] in statuses
            ]
            return FakeResult(rows[:1])
        return FakeResult([])


class FakeDb:
    def __init__(self, clock, scraper_mode=False, product_intel_mode=False):
        self.clock = clock
        self.jobs = [
            {"id": "job-1", "video_id": "video-1", "status": "queued", "target_platforms": []},
        ]
        self.scraper_runs = []
        self.product_intel_jobs = []
        if scraper_mode:
            self.jobs = []
            self.scraper_runs.append({
                "id": "run-1",
                "platform": "all",
                "run_type": "competitor_posts",
                "status": "queued",
                "details": {"days": 7},
            })
        if product_intel_mode:
            # CHECKPOINT 17: one shared worker, one Product Intel queue.
            self.jobs = []
            self.scraper_runs = []
            self.product_intel_jobs.append({
                "id": "pi-1",
                "scan_id": "scan-1",
                "store_id": "store-1",
                "status": "queued",
                "soft_deadline_sec": 5400,
                "hard_deadline_sec": 6000,
            })
        self.second_at = None
        self.second_enqueued = False

    def table(self, name):
        return FakeQuery(self, name)

    def rpc(self, name, params=None):
        params = params or {}
        if name == "claim_next_processing_job":
            for job in self.jobs:
                if job["status"] == "queued":
                    job["status"] = "running"
                    job["worker_id"] = params.get("p_worker_id")
                    return FakeRpc(FakeResult([{
                        "id": job["id"],
                        "video_id": job["video_id"],
                        "target_platforms": job.get("target_platforms") or [],
                    }]))
            return FakeRpc(FakeResult([]))
        if name == "claim_next_scraper_run":
            for run in self.scraper_runs:
                if run["status"] == "queued":
                    run["status"] = "running"
                    run["worker_id"] = params.get("p_worker_id")
                    return FakeRpc(FakeResult([{
                        "id": run["id"],
                        "platform": run.get("platform") or "all",
                        "run_type": run.get("run_type") or "competitor_posts",
                        "details": run.get("details") or {},
                    }]))
            return FakeRpc(FakeResult([]))
        if name == "claim_next_product_intel_job":
            for job in self.product_intel_jobs:
                if job["status"] == "queued":
                    job["status"] = "running"
                    job["worker_id"] = params.get("p_worker_id")
                    return FakeRpc(FakeResult([dict(job)]))
            return FakeRpc(FakeResult([]))
        return FakeRpc(FakeResult([]))

    def complete(self, job_id):
        for job in self.jobs:
            if job["id"] == job_id:
                job["status"] = "completed"

    def schedule_second(self, mono):
        self.second_at = mono + 0.005

    def enqueue_second_if_due(self, mono):
        if self.second_at is not None and not self.second_enqueued and mono >= self.second_at:
            self.jobs.append({
                "id": "job-2",
                "video_id": "video-2",
                "status": "queued",
                "target_platforms": [],
            })
            self.second_enqueued = True


class FakeClock:
    def __init__(self):
        self.mono = 0.0
        self.sleeps = 0
        self.callbacks = []

    def monotonic(self):
        return self.mono

    def sleep(self, seconds):
        self.mono += float(seconds)
        self.sleeps += 1
        for callback in list(self.callbacks):
            callback(self.mono)


def main(argv=None) -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--idle-exit", type=float, default=0.02)
    parser.add_argument("--second-during-grace", action="store_true")
    parser.add_argument("--stop-after-sleeps", type=int, default=0)
    parser.add_argument("--scraper-run", action="store_true")
    parser.add_argument("--product-intel-run", action="store_true")
    args = parser.parse_args(argv)

    clock = FakeClock()
    db = FakeDb(
        clock,
        scraper_mode=args.scraper_run,
        product_intel_mode=args.product_intel_run,
    )
    work = {"last_sleep": 0}

    def fake_lifecycle(_service, db_arg, claim):
        db_arg.complete(claim.job_id)
        work["last_sleep"] = clock.sleeps
        print(f"PROCESSED {claim.job_id}", flush=True)
        if args.second_during_grace and claim.job_id == "job-1" and db.second_at is None:
            db.schedule_second(clock.mono)

    def fake_ingest(**_kwargs):
        work["last_sleep"] = clock.sleeps
        print("PROCESSED scraper run-1", flush=True)
        return {"posts_added": 1, "ads_added": 0, "errors": [], "per_target": []}

    def fake_product_intel(_service, db_arg, job):
        # Only the claim and the loop are under test here; process_job itself is
        # covered by tests/test_runner_product_intel.py.
        for row in db_arg.product_intel_jobs:
            if row["id"] == job["id"]:
                row["status"] = "complete"
        work["last_sleep"] = clock.sleeps
        print(f"PROCESSED {job['id']}", flush=True)

    runner.WorkerService._process_claim_lifecycle = fake_lifecycle
    runner.WorkerService._run_product_intel_job = fake_product_intel
    import competitors.ingest_competitor as ingest_module
    ingest_module.ingest_all_active_competitors = fake_ingest
    runner.time.time = lambda: 1000.0
    runner.time.monotonic = clock.monotonic
    runner.time.sleep = clock.sleep
    # RUN 16: run_daemon() starts with log_media_tools(), which really executes
    # `ffmpeg -version` / `ffprobe -version`. With time.sleep replaced above, the
    # POSIX subprocess wait loop (Popen.wait(timeout) polls with time.sleep) feeds the
    # child's real wall time into this fake clock, so SLEEPS/LAST_POLL assertions move.
    # The startup check itself is covered by tests/media_tools_guard.py and
    # tests/test_media_tools*.py; this harness is about the loop, not the binaries.
    runner.log_media_tools = lambda: []
    db_client.get_db = lambda: db

    import config.api_keys as api_keys
    api_keys.GEMINI_KEY.reload_key = lambda: None

    service = runner.WorkerService.__new__(runner.WorkerService)
    service.poll_interval_sec = 0.001
    service.persist = False
    service.idle_exit_sec = args.idle_exit
    service.running = True
    service.active_job_id = None
    service.claim_manager = JobClaimManager(worker_id="fake-worker")
    service.cost_router = SimpleNamespace(
        budget_status=lambda: SimpleNamespace(blocked=False, message=None)
    )
    service.heartbeat_monitor = SimpleNamespace(start=lambda: None, stop=lambda: None)
    service._ping_heartbeat = lambda: None
    service._deploy_paused = lambda _db: False
    service._recover_stale_jobs = lambda *_args, **_kwargs: None
    service._reap_stale_scrapers = lambda *_args, **_kwargs: None
    service.runtime_config = SimpleNamespace(
        job_hard_timeout_sec=1800,
        scraper_hard_timeout_sec=1800,
    )

    if args.stop_after_sleeps:
        def stop_after(_mono):
            if clock.sleeps >= args.stop_after_sleeps:
                service.running = False
        clock.callbacks.append(stop_after)
    elif args.second_during_grace:
        clock.callbacks.append(db.enqueue_second_if_due)

    code = service.run_daemon()
    print(f"LAST_POLL {service.last_poll_at}", flush=True)
    print(f"SLEEPS {clock.sleeps}", flush=True)
    print(f"SLEEPS_AFTER_LAST {clock.sleeps - work['last_sleep']}", flush=True)
    print(f"EXIT {code}", flush=True)
    return code


if __name__ == "__main__":
    raise SystemExit(main())
