from __future__ import annotations

import argparse
import dataclasses
import logging
import os
import signal
import sys
import time
import json
import re
import uuid
import socket
import tempfile
import urllib.request
import ntpath
import posixpath
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal
from enum import Enum
from pathlib import Path
from typing import Any
from urllib.parse import urlparse

_backend_root = str(Path(__file__).resolve().parent.parent)
if _backend_root not in sys.path:
    sys.path.insert(0, _backend_root)

# Load backend/.env before importing the pipeline modules: several of them read
# FFMPEG_PATH / FFPROBE_PATH at import time, and the ffmpeg installed inside the
# MAIN conda environment is broken (section 4 environment notes).
from dotenv import load_dotenv  # noqa: E402

load_dotenv(Path(_backend_root) / ".env")

from config.competitor_check import CHECK_RUN_KIND  # noqa: E402
from config.env_numbers import env_float  # noqa: E402
from db.resilience import is_transient_error, with_retries  # noqa: E402

from worker.cost_router import CostRouter  # noqa: E402
from worker.heartbeat import HeartbeatMonitor  # noqa: E402
from worker.idle_exit import IdleExitPolicy  # noqa: E402
from worker.idle_backoff import IdlePollBackoff  # noqa: E402
from worker.job_claim import JobCancelled, JobClaimManager  # noqa: E402
from worker.deploy_gate import is_pause_value  # noqa: E402
from worker.orchestrator import AnalysisOrchestrator, JobContext  # noqa: E402
from worker.cleanup import cleanup_job_artifacts  # noqa: E402
from worker.identity import local_worker_is_alive, parse_worker_id  # noqa: E402
from worker.hard_deadline import HardDeadline  # noqa: E402
from worker.runtime_config import RuntimeConfig  # noqa: E402


def worker_kind_from_env() -> str:
    """Who runs this process: an explicit WORKER_KIND wins, then Fly markers."""
    explicit = (os.getenv("WORKER_KIND") or "").strip().lower()
    if explicit in ("local", "fly"):
        return explicit
    fly_markers = ("FLY_APP_NAME", "FLY_MACHINE_ID", "FLY_ALLOC_ID")
    return "fly" if any(os.getenv(name) for name in fly_markers) else "local"


def supabase_project_ref() -> str:
    """The Supabase project ref (a hostname label, never a key) for startup logs."""
    raw = (os.getenv("SUPABASE_URL") or os.getenv("NEXT_PUBLIC_SUPABASE_URL") or "").strip()
    try:
        host = urlparse(raw).hostname or ""
    except ValueError:
        return "unknown"
    if host.endswith(".supabase.co"):
        return host.split(".", 1)[0]
    return host or "unknown"
from storage import s3 as storage  # noqa: E402
from preprocessor.issue_gate import approved_issues, count_by_severity  # noqa: E402
from preprocessor.media_tools import log_media_tools  # noqa: E402
from preprocessor.recheck_compare import load_recheck_base  # noqa: E402

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] (%(name)s) %(message)s"
)
logger = logging.getLogger("worker.runner")


def _json_default(value: Any) -> Any:
    if dataclasses.is_dataclass(value) and not isinstance(value, type):
        return dataclasses.asdict(value)
    if isinstance(value, (datetime, date)):
        return value.isoformat()
    if isinstance(value, (set, tuple)):
        return list(value)
    if isinstance(value, Path):
        return value.as_posix()
    if isinstance(value, uuid.UUID):
        return str(value)
    if isinstance(value, Decimal):
        return float(value)
    if isinstance(value, Enum):
        return value.value
    if hasattr(value, "tolist") and callable(value.tolist):
        return value.tolist()
    raise TypeError(f"Unsupported report value type: {type(value).__name__}")


def to_json_safe(value: Any) -> Any:
    """Return a strict JSON-safe copy suitable for Supabase JSONB writes."""
    return json.loads(json.dumps(value, default=_json_default, allow_nan=False))


def _is_absolute_path_string(val: str) -> bool:
    if not isinstance(val, str):
        return False
    val_strip = val.strip()
    if not val_strip:
        return False
    if re.match(r"^[a-zA-Z]:[\\/]", val_strip) or val_strip.startswith("\\\\"):
        return True
    if val_strip.startswith("/") and not val_strip.startswith("//"):
        return True
    return False


def _idle_exit_sec_from_env() -> float:
    raw = os.getenv("WORKER_IDLE_EXIT_SEC")
    if raw is None or not raw.strip():
        return 0.0
    try:
        value = float(raw)
    except ValueError:
        logger.warning("WORKER_IDLE_EXIT_SEC is not a number; idle exit is disabled")
        return 0.0
    if value < 0:
        logger.warning("WORKER_IDLE_EXIT_SEC must not be negative; idle exit is disabled")
        return 0.0
    return value


def _scrape_days_from_details(details: Any) -> int | None:
    if not isinstance(details, dict):
        return None
    try:
        days = int(details.get("days"))
    except (TypeError, ValueError):
        return None
    return days if days > 0 else None


def _profile_per_target(rows: list[dict[str, Any]], statuses: list[Any]) -> list[dict[str, Any]]:
    """Banner-shaped per-target rows for a profiles-only run (no URLs)."""
    per_target: list[dict[str, Any]] = []
    for index, row in enumerate(rows):
        status = statuses[index] if index < len(statuses) else None
        state = getattr(status, "status", "skipped")
        platform = str(getattr(status, "platform", None) or row.get("platform") or "").strip().lower()
        message = getattr(status, "message", None)
        per_target.append({
            "competitor": str(row.get("name") or ""),
            "platform": platform,
            "kind": "profile",
            "status": state,
            "followers": getattr(status, "followers", None),
            "posts_added": 0,
            "ads_added": 0,
            "skipped": state == "skipped",
            "error": message if state == "error" else None,
            "reason": message if state in ("empty", "skipped") else None,
            "cost_usd": getattr(status, "cost_usd", None),
        })
    return per_target


def _profile_stopped_reason(per_target: list[dict[str, Any]]) -> str | None:
    for item in per_target:
        if item.get("status") == "skipped" and "quota/credit" in str(item.get("reason") or "").lower():
            return "apify_credit_exhausted"
    return None


def _profile_payload(per_target: list[dict[str, Any]], budget: Any) -> dict[str, Any]:
    errors = [item for item in per_target if item.get("status") == "error"]
    skipped = [item for item in per_target if item.get("status") == "skipped"]
    ok = [item for item in per_target if item.get("status") == "ok"]
    stopped = _profile_stopped_reason(per_target)
    cancelled = any(
        "scan was stopped" in str(item.get("reason") or "").lower() for item in skipped
    )
    if stopped:
        status = "partial"
    elif errors:
        status = "partial" if ok else "error"
    elif skipped:
        status = "partial"
    else:
        status = "success"
    messages = [str(item.get("error") or item.get("reason") or "") for item in errors[:3]]
    return {
        "posts_added": 0,
        "status": status,
        "error_msg": "; ".join(messages) or None,
        "finished_at": datetime.now(timezone.utc).isoformat(),
        "details": {
            "per_target": per_target,
            "kind": "profiles",
            "cost_usd": round(float(getattr(budget, "spent_usd", 0.0) or 0.0), 6),
            "profile_cap_usd": getattr(budget, "cap_usd", None),
            "profile_call_est_usd": getattr(budget, "estimate_usd", None),
            "skipped_targets": len(skipped),
            "stopped_reason": stopped,
            "cancelled": cancelled,
        },
    }


def _path_basename(val: str) -> str:
    """The final path segment, independent of the OS running the worker."""
    stripped = val.strip()
    if re.match(r"^[a-zA-Z]:[\\/]", stripped) or stripped.startswith("\\\\"):
        return ntpath.basename(stripped)
    return posixpath.basename(stripped)


def _local_video_filename(video_id: str, filename: Any) -> str:
    raw = str(filename or "")
    base = raw.replace("\\", "/").rsplit("/", 1)[-1]
    raw_stem, raw_suffix = posixpath.splitext(base)
    suffix = raw_suffix if re.fullmatch(r"\.[A-Za-z0-9]{1,8}", raw_suffix) else ".mp4"
    stem = re.sub(r'[\x00-\x1f\x7f<>:"/\\|?*]', "_", raw_stem)
    stem = re.sub(r"\s+", " ", stem).strip(" ._-")
    stem = stem.encode("utf-8")[:80].decode("utf-8", errors="ignore").strip(" ._-")
    return f"{video_id}_{stem}{suffix}" if stem else f"{video_id}{suffix}"


def _sanitize_paths_recursive(data: Any) -> Any:
    if isinstance(data, dict):
        return {k: _sanitize_paths_recursive(v) for k, v in data.items()}
    if isinstance(data, list):
        return [_sanitize_paths_recursive(item) for item in data]
    if isinstance(data, str) and _is_absolute_path_string(data):
        return _path_basename(data)
    return data


# --------------------------------------------------------------------------- #
# Trends run types                                                             #
#                                                                              #
# The claim RPC returns the oldest queued row of ANY run_type, so dispatch is  #
# the only place that decides what a row means. Keeping the mapping in a pure  #
# function means a test can prove an unrecognised type never reaches the       #
# competitor ingest, without starting a worker.                                #
# --------------------------------------------------------------------------- #
TRENDS_SCAN = "trends_scan"
TRENDS_VIDEO_SAVE = "trends_video_save"
TRENDS_CLEANUP = "trends_cleanup"
TRENDS_MUSIC = "trends_music"

TRENDS_RUN_TYPES = (TRENDS_SCAN, TRENDS_VIDEO_SAVE, TRENDS_CLEANUP, TRENDS_MUSIC)


def trends_run_kind(run_type: Any) -> str | None:
    """The Trends job a run_type selects, or None when it is not a Trends type."""
    value = str(run_type or "").strip()
    return value if value in TRENDS_RUN_TYPES else None


def _trends_scan_platform(value: Any) -> str:
    """The platform a queued scan is for; anything not scannable falls back to TikTok."""
    from trends.constants import DEFAULT_PLATFORM, SCANNABLE_PLATFORMS

    platform = str(value or "").strip().lower()
    return platform if platform in SCANNABLE_PLATFORMS else DEFAULT_PLATFORM


def _trends_hard_kill_cleanup(db: Any, trend_run_id: str | None, job_id: Any):
    """A callback that closes a hard-killed Trends scan and its queue row.

    Called from HardDeadline just before SIGKILL, on a ~3 s budget. It must never
    raise (the deadline still has to end the process) and must be honest about what
    it closed, so the next worker's startup recovery is not fighting a stale row.

    The writes are the SAME compare-and-set closers the orphan-scan work uses, so a
    scan that finished a moment earlier is never overwritten.
    """

    def cleanup() -> None:
        from trends import repository as trends_repository

        message = "Scan timed out while saving"
        try:
            result = trends_repository.close_run_and_job(
                db,
                str(trend_run_id) if trend_run_id else "",
                str(job_id) if job_id else None,
                message,
            )
        except Exception:  # noqa: BLE001 - the process is about to die anyway
            logger.warning("Trends hard-kill cleanup failed", exc_info=True)
            return
        logger.warning(
            "Trends hard-kill cleanup for run %s: run_closed=%s job_closed=%s (%s)",
            trend_run_id,
            result.get("run_closed"),
            result.get("job_closed"),
            message,
        )

    return cleanup


def run_scan_timeout(base_sec: float) -> float:
    """A Trends job is short; never inherit a long competitor deadline.

    The cap is ``trends.constants.SCAN_HARD_TIMEOUT_SEC`` so the stale-run rule in
    ``trends.repository`` (deadline + margin) measures from the same number.
    """
    from trends.constants import SCAN_HARD_TIMEOUT_SEC

    return min(float(base_sec), float(SCAN_HARD_TIMEOUT_SEC))


# --------------------------------------------------------------------------- #
# Product Intel                                                                #
#                                                                              #
# There is ONE worker and ONE Fly Machine. Product Intel store scans are       #
# claimed from product_intel_scan_jobs by THIS loop, only when no Analyzer,   #
# scraper or competitor-check row is waiting, and they run one store at a     #
# time in-process. The deadlines come from the job row (written by the        #
# enqueue path), never from WORKER_JOB_HARD_TIMEOUT_SEC or                    #
# WORKER_SCRAPER_HARD_TIMEOUT_SEC, so the existing work keeps its timing.     #
# --------------------------------------------------------------------------- #
PRODUCT_INTEL_DEFAULT_SOFT_DEADLINE_SEC = 3600
PRODUCT_INTEL_DEFAULT_HARD_MARGIN_SEC = 600

# The heartbeat's label for the kind of work that is running. `active_work.kind`
# is the internal label; this is the plain word the payload and the badge use.
JOB_KIND_LABELS = {
    "job": "analysis",
    "scraper": "scrape",
    "competitor_check": "competitor_check",
    "social_report": "social_report",
    "product_intel": "product_intel",
    "prediction_checkpoint": "prediction_checkpoint",
}


# Above the check's own 420 s read deadline, so it can finish as Partial first.
PRICE_CHECK_HARD_TIMEOUT_SEC = 600


def product_intel_job_deadlines(job: dict[str, Any]) -> tuple[int, int]:
    """The deadlines stored on the job row, with the documented defaults.

    watsans full catalogue is 9000/9600, brand-scoped 4200/4800 and tracked
    2400/3000; every other store is 3600/4200. The global worker timeouts are
    never read here.
    """
    try:
        soft = int(job.get("soft_deadline_sec") or 0)
    except (TypeError, ValueError):
        soft = 0
    if soft <= 0:
        soft = PRODUCT_INTEL_DEFAULT_SOFT_DEADLINE_SEC
    try:
        hard = int(job.get("hard_deadline_sec") or 0)
    except (TypeError, ValueError):
        hard = 0
    if hard <= soft:
        hard = soft + PRODUCT_INTEL_DEFAULT_HARD_MARGIN_SEC
    return soft, hard


def running_job_kind(active_work: Any) -> str | None:
    """analysis | scrape | product_intel | competitor_check, or None when idle."""
    work = active_work if isinstance(active_work, dict) else {}
    return JOB_KIND_LABELS.get(str(work.get("kind") or ""))


class WorkerService:
    def __init__(self, poll_interval_sec: float = 3.0, persist: bool = True):
        self.poll_interval_sec = poll_interval_sec
        self.persist = persist
        self.idle_exit_sec = _idle_exit_sec_from_env()
        self.runtime_config = RuntimeConfig.from_env()
        self.claim_manager = JobClaimManager()
        self.cost_router = CostRouter()
        self.orchestrator = AnalysisOrchestrator(cost_router=self.cost_router)
        self.running = True
        self.active_job_id: str | None = None
        # The Product Intel store job this process is running, if any. It is a
        # separate id because its heartbeat lives on product_intel_scan_jobs,
        # not on analysis_jobs.
        self.active_product_intel_job_id: str | None = None

        self.heartbeat_file = Path(_backend_root) / "data" / "worker_heartbeat.json"
        self.heartbeat_file.parent.mkdir(parents=True, exist_ok=True)
        self.system_status = "SYSTEM ONLINE"
        self.worker_state = "systemd active"
        self.model_state = "Active"
        self.status_code = "200 OK"
        self.last_error = None
        # Updated by the MAIN loop, never by the heartbeat thread: a fresh
        # heartbeat with an old last_poll_at means the poll loop is wedged.
        self.last_poll_at: float | None = None
        self.last_job_finished_at: float | None = None
        self.last_job_status: str | None = None
        self.consecutive_degraded_or_failed_jobs = 0
        # A long inline job/scrape stops the main loop from marking new polls;
        # the heartbeat reports this so health does not call a busy worker dead.
        self.active_work: dict[str, Any] | None = None
        # Resilience state: a transient DB blip is tolerated; 10 continuous
        # minutes makes the process exit visibly. The clock is injectable in tests.
        self._clock = time.monotonic
        self._db_failure_since: float | None = None
        self._interrupted_checks_recovered = False
        self.job_hard_timeout_sec = self.runtime_config.job_hard_timeout_sec
        # An idle pass costs ~9 queries; at 3 s that is ~260k a day from a worker
        # with no work. This spaces empty passes out to WORKER_MAX_IDLE_POLL_SEC
        # and resets the moment any queue has work, so nothing waits longer than
        # one backoff step. The idle exit is still measured in real seconds.
        self.poll_backoff = IdlePollBackoff(
            base_interval_sec=self.poll_interval_sec,
            max_interval_sec=env_float("WORKER_MAX_IDLE_POLL_SEC", 30.0, minimum=self.poll_interval_sec),
        )
        # The deploy pause gate is one settings read per pass. It is cached for
        # this long so an idle pass does not re-read a setting that changes only
        # during a deploy. A cached PAUSED value still lets work be claimed for
        # no longer than the TTL, which is far inside the gate's own purpose.
        self._deploy_paused_cache: tuple[float, bool] | None = None
        self._deploy_pause_ttl_sec = env_float("WORKER_DEPLOY_PAUSE_TTL_SEC", 30.0, minimum=0.0)
        self.host = socket.gethostname()
        self.worker_kind = worker_kind_from_env()
        self.heartbeat_monitor = HeartbeatMonitor(self._ping_heartbeat, interval_sec=60.0)

        signal.signal(signal.SIGINT, self._handle_shutdown)
        signal.signal(signal.SIGTERM, self._handle_shutdown)

    def _heartbeat_payload(self) -> dict[str, Any]:
        return {
            "system_status": self.system_status,
            "worker": self.worker_state,
            "model": self.model_state,
            "status": self.status_code,
            "error": self.last_error,
            "timestamp": time.time(),
            "worker_id": self.claim_manager.worker_id,
            "last_poll_at": getattr(self, "last_poll_at", None),
            "last_job_finished_at": getattr(self, "last_job_finished_at", None),
            "last_job_status": getattr(self, "last_job_status", None),
            "consecutive_degraded_or_failed_jobs": getattr(
                self, "consecutive_degraded_or_failed_jobs", 0
            ),
            "active_work": getattr(self, "active_work", None),
            # WHICH kind of work is running, in plain words: analysis | scrape |
            # product_intel | competitor_check, or None when idle. A Product
            # Intel store scan keeps writing THIS key, so the sidebar badge
            # stays alive for the whole 90-minute scan.
            "running_job_kind": running_job_kind(getattr(self, "active_work", None)),
            "job_hard_timeout_sec": getattr(self, "job_hard_timeout_sec", None),
            "host": getattr(self, "host", socket.gethostname()),
            "worker_kind": getattr(self, "worker_kind", worker_kind_from_env()),
            # RUN 4 / Step 2: the idle-exit marker. The health badge shows Standby
            # immediately for a deliberate stop, and still shows offline when a
            # stale heartbeat has no marker (a real death).
            "clean_exit": bool(getattr(self, "clean_exit", False)),
            "exited_at": getattr(self, "exited_at", None),
        }

    def _mark_poll(self) -> None:
        """Call once per MAIN loop iteration (the heartbeat thread never does)."""
        self.last_poll_at = time.time()

    def _record_job_outcome(self, status: str) -> None:
        normalized = str(status or "").strip().lower()
        self.last_job_status = normalized
        self.last_job_finished_at = time.time()
        if normalized in ("degraded", "failed", "error"):
            self.consecutive_degraded_or_failed_jobs = int(
                getattr(self, "consecutive_degraded_or_failed_jobs", 0)
            ) + 1
        elif normalized in ("completed", "ok"):
            self.consecutive_degraded_or_failed_jobs = 0
        self._ping_heartbeat()

    def _ping_heartbeat(self) -> None:
        payload = self._heartbeat_payload()
        tmp_file = self.heartbeat_file.with_suffix(".tmp")
        try:
            with open(tmp_file, "w", encoding="utf-8") as f:
                json.dump(payload, f, indent=2)
            tmp_file.replace(self.heartbeat_file)
        except Exception as e:
            logger.warning("Failed to write local heartbeat file: %s", e)

        try:
            from db.client import get_db
            db = get_db()
            iso_now = datetime.now(timezone.utc).isoformat()
            db.table("settings").upsert({
                "key": "__system_worker_heartbeat",
                "value": payload,
                "description": "EC2 Background Worker heartbeat and system state",
                "updated_at": iso_now,
            }, on_conflict="key").execute()
        except Exception as e:
            logger.warning("Failed to write Supabase heartbeat: %s", e)
        self._ping_job_heartbeat()
        healthcheck_url = os.getenv("HEALTHCHECKS_PROCESS_URL") or os.getenv("HEALTHCHECK_PROCESS_URL")
        if healthcheck_url:
            try:
                urllib.request.urlopen(healthcheck_url, timeout=5).close()
            except Exception as e:
                logger.warning("Process healthcheck ping failed: %s", e)

    def _mark_clean_standby(self) -> None:
        """Write the final heartbeat that says "stopped on purpose" (Step 2).

        The health badge must not show an outage for a deliberate idle exit. It
        still shows offline when a stale heartbeat has no such marker, which is the
        only way a real crash can be told apart from a clean stop.
        """
        self.clean_exit = True
        self.exited_at = time.time()
        self.system_status = "SYSTEM STANDBY"
        self.worker_state = "standby"
        self.status_code = "200 OK"
        self.last_error = None
        try:
            self._ping_heartbeat()
        except Exception as exc:  # a heartbeat must never block a clean exit
            logger.warning("Could not write the clean-exit heartbeat: %s", exc)

    def _ping_job_heartbeat(self) -> None:
        """Refresh ``analysis_jobs.heartbeat_at`` for the running job (W2).

        ``ClaimManager.heartbeat`` had no caller, so a silent stage (OCR, vision)
        wrote nothing between progress updates and its row could look stale. This
        runs on the existing 60 s heartbeat thread, so a running job costs one
        single-row UPDATE per minute and nothing new is polled.

        A failure is logged and swallowed: a heartbeat must never disturb a job.
        """
        job_id = getattr(self, "active_job_id", None)
        if job_id:
            try:
                self.claim_manager.heartbeat(job_id)
            except Exception as e:
                logger.warning("Failed to refresh job heartbeat for %s: %s", job_id, e)
        # A Product Intel store scan has its own heartbeat row. Stamping it from
        # the same 60 s thread keeps a 90-minute watsans job from looking stale
        # to product_intel.worker.recover_stale_jobs.
        product_intel_job_id = getattr(self, "active_product_intel_job_id", None)
        if product_intel_job_id:
            try:
                from db.client import get_db
                from product_intel import repository as product_intel_repo

                product_intel_repo.heartbeat_job(
                    product_intel_job_id, self.claim_manager.worker_id, db=get_db()
                )
            except Exception as e:
                logger.warning(
                    "Failed to refresh the Product Intel job heartbeat for %s: %s",
                    product_intel_job_id,
                    e,
                )

    def set_error(self, status_code: str, error_msg: str, model_state: str = "Active") -> None:
        self.system_status = "SYSTEM OFFLINE"
        self.status_code = status_code
        self.model_state = model_state
        self.last_error = error_msg
        self._ping_heartbeat()

    def clear_error(self) -> None:
        self.system_status = "SYSTEM ONLINE"
        self.status_code = "200 OK"
        self.model_state = "Active"
        self.last_error = None
        self._ping_heartbeat()

    def _handle_shutdown(self, signum: int, frame: Any) -> None:
        logger.info("Received termination signal %d. Shutting down worker gracefully...", signum)
        self.running = False
        self.system_status = "SYSTEM OFFLINE"
        self.worker_state = "stopped"
        self.model_state = "Inactive"
        self.status_code = "Error 503"
        self.last_error = "Worker stopped"
        active = self.active_work or {}
        # A Product Intel store scan must finish as Partial through the worker's
        # existing graceful path, not be killed mid-write. Setting the worker's
        # shutdown flag makes JobControl stop between requests; process_job then
        # persists the observed rows and marks the store Partial.
        if active.get("kind") == "product_intel":
            try:
                from product_intel.worker import SHUTDOWN as PRODUCT_INTEL_SHUTDOWN

                PRODUCT_INTEL_SHUTDOWN.set()
                logger.warning(
                    "SIGTERM: Product Intel job %s will finish as Partial before the worker exits",
                    active.get("id"),
                )
            except Exception as exc:  # noqa: BLE001 - shutdown must still proceed
                logger.warning("SIGTERM: could not stop the Product Intel job gracefully: %s", exc)
            self._ping_heartbeat()
            self.heartbeat_monitor.stop()
            return
        # active_work.kind is a heartbeat label, NOT a competitor_check_runs.kind
        # value; the database kind is CHECK_RUN_KIND ("brand_check").
        if active.get("kind") == "social_report":
            try:
                from db.client import get_db
                from export.social_report_job import mark_interrupted as mark_report_interrupted

                mark_report_interrupted(get_db(), active.get("id"))
            except Exception as exc:  # noqa: BLE001 - shutdown must still be prompt
                logger.warning("SIGTERM: could not mark social report interrupted: %s", exc)
            self._ping_heartbeat()
            self.heartbeat_monitor.stop()
            self._exit_now(143)
            return
        if active.get("kind") == "competitor_check":
            try:
                from db.client import get_db
                from competitors.check_run import mark_interrupted

                mark_interrupted(get_db(), active.get("id"))
                logger.warning(
                    "SIGTERM: competitor check %s marked interrupted; exiting without waiting for the capture",
                    active.get("id"),
                )
            except Exception as exc:  # noqa: BLE001 - shutdown must still be prompt
                logger.warning("SIGTERM: could not mark competitor check interrupted: %s", exc)
            self._ping_heartbeat()
            self.heartbeat_monitor.stop()
            self._exit_now(143)
            return
        self._ping_heartbeat()
        self.heartbeat_monitor.stop()

    def _exit_now(self, code: int) -> None:
        os._exit(code)

    def _save_results_to_supabase(
        self,
        video_id: str,
        job_id: str,
        video_path: Path,
        platforms: list[str],
        result_data: dict[str, Any],
    ) -> None:
        result_data = to_json_safe(result_data)
        # P3.3 A4 instrumentation: the persistence block runs outside the job
        # timer, so the harness needs its seconds to account for the wall clock.
        write_started = time.perf_counter()
        from db.client import get_db
        db = get_db()
        def write(operation, label: str):
            last_error = None
            for attempt in range(3):
                try:
                    return operation().execute()
                except Exception as exc:
                    last_error = exc
                    if attempt < 2:
                        time.sleep(0.5 * (2 ** attempt))
            raise RuntimeError(f"Failed to save {label} after 3 attempts") from last_error

        existing_filename = None
        try:
            existing_rows = (
                db.table("videos")
                .select("filename")
                .eq("id", video_id)
                .limit(1)
                .execute()
                .data
                or []
            )
            candidate = (
                existing_rows[0].get("filename")
                if existing_rows and isinstance(existing_rows[0], dict)
                else None
            )
            if isinstance(candidate, str) and candidate.strip():
                existing_filename = candidate
        except Exception:
            existing_filename = None

        write(lambda: db.table("videos").upsert({
                "id": video_id,
                "filename": existing_filename or video_path.name,
                "file_path": str(video_path.resolve()),
            }, on_conflict="id"), "video")

        artifacts = result_data.get("artifacts", {})
        rep = artifacts.get("report", {})
        # P5 Part 1: the history counts read the issues through the issue gate, so a
        # finding that is not a registered, enabled, measured QC check is not counted.
        items = approved_issues(artifacts)
        gate_counts = count_by_severity(items)
        must_fix_count = gate_counts["MUST_FIX"]
        recommended_count = gate_counts["RECOMMENDED"]
        strategic_count = gate_counts["STRATEGIC"]

        if must_fix_count > 0:
            verdict = "NEEDS_FIXES"
        elif recommended_count > 0:
            verdict = "STRATEGIC_REVIEW"
        else:
            verdict = "READY"

        # RUN 11 / F-08: an explicit status from the orchestrator always wins. The
        # fallback only fills in a MISSING value; it must not turn a failed
        # prediction ("UNAVAILABLE") back into "UNLOCKED".
        prediction_status = artifacts.get("prediction_status") or (
            "LOCKED_MUST_FIX" if must_fix_count > 0 else "UNLOCKED"
        )
        summary_text = rep.get("summary") or "Analysis completed."
        is_real_uuid_job = not job_id.startswith("single-")

        plat = platforms[0] if platforms else "all"
        sanitized_report_json = _sanitize_paths_recursive(result_data)
        report_row = {
                "id": str(uuid.uuid4()),
                "video_id": video_id,
                "platform": plat,
                "verdict": verdict,
                "must_fix_count": must_fix_count,
                "recommended_count": recommended_count,
                "strategic_count": strategic_count,
                "prediction_status": prediction_status,
                "status": str(result_data.get("status") or "completed"),
                "executive_summary": summary_text,
                "full_report_json": sanitized_report_json,
            }
        if is_real_uuid_job:
            report_row["job_id"] = job_id
        # P4.3: the rendered PDF goes to object storage at reports/<video_id>.pdf and
        # its key is saved with the report. A failure adds a "pdf_unavailable"
        # warning (never a *_failure type) and must not fail or degrade the job.
        pdf_key = self._export_pdf_artifact(video_id, job_id, video_path, sanitized_report_json, db)
        if pdf_key:
            report_row["pdf_key"] = pdf_key
        write(lambda: db.table("reports").insert(report_row), "report")

        for f in items:
            sev = str(f.get("severity", "RECOMMENDED")).upper()
            if sev not in ("MUST_FIX", "RECOMMENDED", "STRATEGIC"):
                sev = "RECOMMENDED"
            cat = str(f.get("category", "visual")).lower()
            if cat not in ("visual", "audio", "brand", "content", "music"):
                cat = "visual"

            finding_row = {
                "id": str(uuid.uuid4()),
                "video_id": video_id,
                "platform": plat,
                "severity": sev,
                "category": cat,
                "title": str(f.get("title", "Finding")),
                "description": str(f.get("description", "")),
                "timestamp_start": f.get("timestamp_start"),
                "timestamp_end": f.get("timestamp_end"),
                "recommendation": str(f.get("recommendation", "")),
            }
            # Omit confidence when None or outside [0.0, 1.0] so DB default (1.0) applies until migration 019 drops NOT NULL in PR-07.
            conf_val = f.get("confidence")
            if conf_val is not None:
                try:
                    conf_float = float(conf_val)
                    if 0.0 <= conf_float <= 1.0:
                        finding_row["confidence"] = round(conf_float, 3)
                except (ValueError, TypeError):
                    pass
            if is_real_uuid_job:
                finding_row["job_id"] = job_id
            write(lambda row=finding_row: db.table("findings").insert(row), "finding")

        logger.info(
            "Supabase writes: seconds=%.2f rows=%d",
            time.perf_counter() - write_started,
            2 + len(items),
        )

    def _export_pdf_artifact(
        self,
        video_id: str,
        job_id: str,
        video_path: Path,
        report_json: dict[str, Any],
        db: Any,
    ) -> str | None:
        """Render the report PDF, upload it, return its key (None when unavailable).

        P4.3: this runs after the report content is final, so a failure here can only
        add the ``pdf_unavailable`` warning — it never changes the job status.
        """
        started = time.perf_counter()
        try:
            from export import export_pdf

            cost_usd = None
            if not job_id.startswith("single-"):
                cost_usd = export_pdf.job_cost_usd(job_id, db)
            if cost_usd is None:
                # A single-video harness run has no UUID job row, so nothing reaches
                # usage_events; the same CostRouter the stages wrote to still knows it.
                cost_usd = round(self.cost_router.total_cost_for_job(job_id), 6) or None
            with tempfile.TemporaryDirectory(prefix="report_pdf_") as tmp_dir:
                local_pdf = Path(tmp_dir) / f"{video_id}.pdf"
                export_pdf.build_report_pdf(
                    report_json,
                    local_pdf,
                    filename=video_path.name,
                    created_at=datetime.now(timezone.utc).isoformat(),
                    status=report_json.get("status"),
                    cost_usd=cost_usd,
                    video_id=video_id,
                    job_id=job_id,
                )
                key = storage.upload_file(
                    local_pdf, export_pdf.report_pdf_key(video_id), export_pdf.PDF_CONTENT_TYPE
                )
                pdf_bytes = local_pdf.stat().st_size
            logger.info(
                "Report PDF uploaded: seconds=%.2f bytes=%d",
                time.perf_counter() - started,
                pdf_bytes,
            )
            return key
        except Exception as exc:
            logger.warning("Report PDF unavailable (%s): %s", type(exc).__name__, exc)
            artifacts = report_json.setdefault("artifacts", {})
            if isinstance(artifacts, dict):
                artifacts.setdefault("warnings", []).append({
                    "agent": "export",
                    "stage": "pdf",
                    "warning_type": "pdf_unavailable",
                    "message": f"PDF export was not generated ({type(exc).__name__}).",
                    "timestamp": datetime.now(timezone.utc).isoformat(),
                })
            return None

    def _deploy_paused(self, db: Any) -> bool:
        """Whether the deploy pause gate is on, cached for a short TTL.

        The gate is one `settings` read on every poll pass. It changes only
        while a deploy is running, so re-reading it every 3 s on an idle worker
        is pure egress. The cached value is honoured for at most
        WORKER_DEPLOY_PAUSE_TTL_SEC (30 s), which cannot let a paused worker
        claim work meaningfully late: a deploy that needs the worker idle waits
        one TTL, and the worker holds no job across a pause because it checks
        the gate again before every claim batch.

        An unreachable database is NOT cached: that path raises so the loop's
        10-minute unreachable rule still sees a sustained outage.
        """
        # `getattr` rather than attribute access: a WorkerService built without
        # __init__ (a test harness, a recovery CLI) must still answer correctly,
        # and "no cache configured" is exactly the un-cached behaviour.
        ttl = getattr(self, "_deploy_pause_ttl_sec", 0.0)
        clock = getattr(self, "_clock", None)
        if ttl <= 0 or clock is None:
            return self._read_deploy_paused(db)
        now = clock()
        cached = getattr(self, "_deploy_paused_cache", None)
        if cached is not None and (now - cached[0]) < ttl:
            return cached[1]
        paused = self._read_deploy_paused(db)
        self._deploy_paused_cache = (now, paused)
        return paused

    def _read_deploy_paused(self, db: Any) -> bool:
        """The un-cached gate read, shared by the cached and bare paths."""
        try:
            result = db.table("settings").select("value").eq("key", "__system_deploy_paused").maybe_single().execute()
            # maybe_single() returns None when the row is absent (a fresh database that
            # has never been through a deploy drain). No row means not paused.
            value = (getattr(result, "data", None) or {}).get("value")
            return is_pause_value(value)
        except Exception as exc:
            if is_transient_error(exc):
                # Let the loop's 10-minute unreachable rule see the sustained outage.
                raise
            logger.error("Unable to read deploy pause setting; pausing claims: %s", exc)
            return True

    def _recover_stale_jobs(self, db: Any, *, allow_idle_cutoff: bool) -> None:
        runtime_config = getattr(self, "runtime_config", None) or RuntimeConfig.from_env()
        cutoff_sec = runtime_config.reclaim_after_sec
        cutoff = (datetime.now(timezone.utc) - timedelta(seconds=cutoff_sec)).isoformat()
        rows = db.table("analysis_jobs").select("id,video_id,status,current_stage,worker_id,attempts,started_at,heartbeat_at").in_("status", ["running", "waiting"]).execute().data or []
        for row in rows:
            heartbeat = row.get("heartbeat_at") or row.get("started_at")
            stale_by_time = bool(heartbeat and str(heartbeat) < cutoff)
            if row["status"] == "waiting" and row.get("current_stage") == "reclaim_cleanup":
                if not stale_by_time:
                    continue
                owned = self.claim_manager.adopt_waiting_reclaim(row, db_client=db)
            else:
                alive = local_worker_is_alive(str(row.get("worker_id") or ""), row.get("started_at"))
                parsed = parse_worker_id(str(row.get("worker_id") or ""))
                belongs_to_other_host = bool(parsed and parsed[0] != socket.gethostname())
                exact_idle_owner = row.get("worker_id") == self.claim_manager.worker_id and self.active_job_id is None
                provably_orphaned = alive is False or exact_idle_owner
                uncheckable_stale = alive is None and not belongs_to_other_host and allow_idle_cutoff and stale_by_time
                if belongs_to_other_host or (not provably_orphaned and not uncheckable_stale):
                    continue
                owned = self.claim_manager.begin_reclaim(row, db_client=db)
            if not owned:
                continue
            cleanup_job_artifacts(db, str(owned["id"]), str(owned["video_id"]))
            self.claim_manager.finish_reclaim(owned, db_client=db)

    def _reap_stale_scrapers(self, db: Any) -> None:
        runtime_config = getattr(self, "runtime_config", None) or RuntimeConfig.from_env()
        timeout = runtime_config.scraper_hard_timeout_sec
        threshold = max(2700, timeout + 300)
        cutoff = (datetime.now(timezone.utc) - timedelta(seconds=threshold)).isoformat()
        rows = db.table("scraper_runs").select("id,status,worker_id,started_at,run_type,details").in_("status", ["queued", "running"]).execute().data or []
        for row in rows:
            owner = str(row.get("worker_id") or "")
            parsed = parse_worker_id(owner)
            stale = bool(row.get("started_at") and str(row["started_at"]) < cutoff)
            if row.get("status") == "queued" and not owner:
                should_close = stale
            elif parsed and parsed[0] != socket.gethostname():
                continue
            elif parsed:
                alive = local_worker_is_alive(owner, row.get("started_at"))
                should_close = alive is False or (alive is None and stale)
            else:
                should_close = stale
            if not should_close:
                continue
            query = db.table("scraper_runs").update({
                "status": "error",
                "error_msg": "Confirmed dead or timed-out worker ownership",
                "finished_at": datetime.now(timezone.utc).isoformat(),
            }).eq("id", row["id"]).eq("status", row["status"])
            query = query.eq("worker_id", owner) if owner else query.is_("worker_id", "null")
            closed = query.execute().data or []
            if closed:
                # A Trends scan is TWO rows. Closing the queue row alone leaves its
                # trend_runs row "running", which is what kept the page saying
                # "Running" and Find New Reels disabled after the incident.
                # Every non-Trends run type is untouched here.
                self._fail_linked_trend_run(db, row)

    def _fail_linked_trend_run(self, db: Any, queue_row: dict[str, Any]) -> bool:
        """Close the trend_runs row a just-closed Trends queue row points at.

        The queue row's own close is already a compare-and-set, so reaching here
        means this worker really was gone. The trend run is closed with its own
        compare-and-set (status="running"), so a scan that finished first wins.
        """
        if str(queue_row.get("run_type") or "") != TRENDS_SCAN:
            return False
        details = queue_row.get("details")
        trend_run_id = details.get("trend_run_id") if isinstance(details, dict) else None
        if not trend_run_id:
            return False

        from trends.repository import fail_running_run

        return fail_running_run(db, str(trend_run_id))

    def _recover_interrupted_checks(self, db: Any) -> None:
        from competitors.check_run import recover_interrupted

        count = recover_interrupted(db)
        if count:
            logger.warning("Marked %s interrupted competitor check run(s) as failed", count)

    def _process_pending_check_runs(self, db: Any) -> bool:
        from competitors.check_run import (
            RunAlreadyClaimed,
            is_stale_queued_run,
            run_check,
        )

        rows = self._retry_db(
            lambda client: client.table("competitor_check_runs")
            .select("id,kind,status,started_at")
            .eq("status", "queued")
            .order("started_at")
            .limit(50)
            .execute()
        )
        from db.client import get_db
        db = get_db()
        rows = getattr(rows, "data", None) or []
        now = datetime.now(timezone.utc)
        brand_rows = [
            row for row in rows
            if str(row.get("kind") or CHECK_RUN_KIND) == CHECK_RUN_KIND
        ]
        stale_rows = [row for row in brand_rows if is_stale_queued_run(row, now=now)]
        if stale_rows:
            for row in stale_rows:
                self._expire_stale_check_run(db, row.get("id"))
                db = get_db()
            logger.warning(
                "Expired %d stale queued competitor check run(s); they were never claimed",
                len(stale_rows),
            )

        run_id = next(
            (row.get("id") for row in brand_rows if row not in stale_rows),
            None,
        )
        if not run_id:
            return False

        timeout = getattr(self.runtime_config, "competitor_check_hard_timeout_sec", 3600)
        self.active_work = {
            # Heartbeat kind label, not the database kind (see _handle_shutdown).
            "kind": "competitor_check",
            "id": run_id,
            "started_at": time.time(),
            "hard_timeout_sec": timeout,
        }
        try:
            try:
                with HardDeadline(timeout, label=f"competitor_check {run_id}"):
                    run_check(db, run_id, allow_ai=True)
            except RunAlreadyClaimed:
                logger.info("Competitor check %s was claimed by another worker", run_id)
                return False
            except Exception as exc:
                logger.exception("Error processing competitor check %s: %s", run_id, exc)
                return True
            logger.info("Finished competitor check run %s", run_id)
            return True
        finally:
            self.active_work = None

    def _recover_interrupted_social_reports(self, db: Any) -> None:
        from export.social_report_job import recover_interrupted

        count = recover_interrupted(db)
        if count:
            logger.warning("Marked %s interrupted social report(s) as failed", count)

    def _process_pending_social_reports(self, db: Any) -> bool:
        """Build one queued monthly Social Report. Never raises into the loop."""
        from export import social_report_job

        try:
            row = social_report_job.next_report(db)
        except Exception:  # noqa: BLE001 - a missing table is an empty queue
            logger.debug("Could not read the social report queue", exc_info=True)
            return False
        if not row:
            return False
        timeout = 900
        self.active_work = {
            "kind": "social_report",
            "id": row["id"],
            "started_at": time.time(),
            "hard_timeout_sec": timeout,
        }
        try:
            with HardDeadline(timeout, label=f"social_report {row['id']}"):
                return social_report_job.run_report(db, row["id"]) != "skipped"
        except Exception:  # noqa: BLE001 - a report never kills the worker
            logger.exception("Error processing social report %s", row["id"])
            return True
        finally:
            self.active_work = None

    def _product_intel_has_work(self, db: Any) -> bool:
        """A queued or running Product Intel store job exists."""
        rows = (
            db.table("product_intel_scan_jobs")
            .select("id")
            .in_("status", ["queued", "running"])
            .limit(1)
            .execute()
            .data
            or []
        )
        return bool(rows) or self._product_intel_check_queued(db)

    def _product_intel_check_queued(self, db: Any) -> bool:
        """A one-product "Check price" is waiting. Never raises: before migration
        062 is applied there is simply no such queue."""
        try:
            rows = (
                db.table("product_intel_checks")
                .select("id")
                .eq("status", "queued")
                .limit(1)
                .execute()
                .data
            )
        except Exception:  # noqa: BLE001 - a missing table is an empty queue
            logger.debug("Could not read the price check queue", exc_info=True)
            return False
        return isinstance(rows, list) and bool(rows)

    def _run_product_intel_check(self, db: Any) -> bool:
        """Run one queued price check. A person is waiting, so it goes first."""
        if not self._product_intel_check_queued(db):
            return False
        from product_intel import checks as product_intel_checks

        self.active_work = {
            "kind": "product_intel",
            "id": "price-check",
            "started_at": time.time(),
            "hard_timeout_sec": PRICE_CHECK_HARD_TIMEOUT_SEC,
        }
        try:
            with HardDeadline(PRICE_CHECK_HARD_TIMEOUT_SEC, label="product intel price check"):
                return product_intel_checks.process_next_check(
                    self.claim_manager.worker_id, db=db
                )
        except Exception:  # noqa: BLE001 - a check never kills the worker
            logger.exception("Could not run a Product Intel price check")
            return False
        finally:
            self.active_work = None
            self._mark_poll()
            self._ping_heartbeat()

    def _other_queues_have_work(self, db: Any) -> bool:
        """Analyzer, scraper and competitor-check work: everything but Product Intel."""
        jobs = (
            db.table("analysis_jobs")
            .select("id")
            .in_("status", ["queued", "waiting"])
            .limit(1)
            .execute()
            .data
            or []
        )
        if jobs:
            return True
        runs = (
            db.table("scraper_runs")
            .select("id")
            .eq("status", "queued")
            .limit(1)
            .execute()
            .data
            or []
        )
        if runs:
            return True
        checks = (
            db.table("competitor_check_runs")
            .select("id,kind,status,started_at")
            .in_("status", ["queued", "running"])
            .limit(50)
            .execute()
            .data
            or []
        )
        from competitors.check_run import is_stale_queued_run

        for row in checks:
            if str(row.get("kind") or CHECK_RUN_KIND) != CHECK_RUN_KIND:
                continue
            if str(row.get("status") or "").lower() == "queued" and is_stale_queued_run(row):
                continue
            return True
        try:
            from export.social_report_job import has_pending as social_reports_pending

            if social_reports_pending(db):
                return True
        except Exception:  # noqa: BLE001 - optional queue
            logger.debug("Could not read the social report queue", exc_info=True)
        return False

    def _prediction_checkpoints_have_work(self, db: Any) -> bool:
        from prediction.checkpoint_jobs import (
            has_claimable_checkpoint_jobs,
            is_checkpoint_worker_enabled,
        )

        if not is_checkpoint_worker_enabled():
            return False
        return has_claimable_checkpoint_jobs(db)

    def _process_prediction_checkpoint_job(
        self,
        db: Any,
        *,
        deploy_paused: bool = False,
    ) -> bool:
        from prediction.checkpoint_jobs import (
            is_checkpoint_worker_enabled,
            process_one_checkpoint_job,
        )

        if deploy_paused or not self.running or not is_checkpoint_worker_enabled():
            return False

        self.active_work = {
            "kind": "prediction_checkpoint",
            "id": None,
            "started_at": datetime.now(timezone.utc).isoformat(),
        }
        try:
            res = process_one_checkpoint_job(db, self.claim_manager.worker_id)
            return bool(res.get("did_work"))
        except Exception as exc:  # noqa: BLE001 - never crash the daemon loop
            logger.error("Prediction checkpoint job pass failed: %s", exc)
            return False
        finally:
            self.active_work = None

    def _queues_have_work(self, db: Any) -> bool:
        """Any queue at all, Product Intel included, so idle exit waits for it."""
        if self._other_queues_have_work(db):
            return True
        if self._product_intel_has_work(db):
            return True
        return self._prediction_checkpoints_have_work(db)

    def _keep_alive_for_gate(self, idle_policy: IdleExitPolicy, reason: str, db: Any = None) -> None:
        if db is not None:
            try:
                if self._product_intel_has_work(db):
                    logger.info(
                        "Idle exit suppressed: a Product Intel job is queued or running"
                    )
            except Exception as exc:  # noqa: BLE001 - a gate must not break on a read
                logger.warning("Could not read the Product Intel queue: %s", exc)
        if idle_policy.enabled and idle_policy.idle_since is not None:
            logger.info("Idle exit suppressed: %s", reason)
        idle_policy.reset()

    def _claim_product_intel_job(self, db: Any) -> dict[str, Any] | None:
        """Claim one store job through the Product Intel claim function.

        The table, the claim function and process_job are unchanged; the shared
        worker simply calls them. No Fly machine id, token or process group is
        involved.
        """
        from product_intel import repository as product_intel_repo

        return product_intel_repo.claim_next_job(self.claim_manager.worker_id, db=db)

    def _run_product_intel_job(self, db: Any, job: dict[str, Any]) -> None:
        """Run one store in-process under the job's OWN deadlines."""
        from product_intel import worker as product_intel_worker

        job_id = str(job.get("id") or "")
        worker_id = self.claim_manager.worker_id
        soft, hard = product_intel_job_deadlines(job)
        self.active_work = {
            # Heartbeat label; the plain word in the payload is "product_intel".
            "kind": "product_intel",
            "id": job_id,
            "started_at": time.time(),
            "hard_timeout_sec": hard,
            "soft_deadline_sec": soft,
            "store_id": job.get("store_id"),
        }
        self.active_product_intel_job_id = job_id
        heartbeat = product_intel_worker.ProductIntelHeartbeat(db, worker_id)
        logger.info(
            "Picking up Product Intel store job %s (soft %ss, hard %ss)",
            job_id,
            soft,
            hard,
        )
        try:
            heartbeat.start()
            # The soft deadline stops the store as Partial between requests; the
            # hard one is the process-level backstop for a wedged request.
            with HardDeadline(hard, label=f"product intel {job_id}"):
                product_intel_worker.process_job(
                    job_id, worker_id, db=db, heartbeat=heartbeat
                )
        except Exception:  # noqa: BLE001 - one store never kills the worker
            logger.exception("Product Intel store job %s failed", job_id)
        finally:
            try:
                heartbeat.stop()
            except Exception:  # noqa: BLE001 - cleanup must never mask a result
                logger.warning("Could not stop the Product Intel heartbeat", exc_info=True)
            self.active_product_intel_job_id = None
            self.active_work = None
            # The store ran inline in the poll loop, so last_poll_at is the time
            # the job started. Mark a poll BEFORE the final heartbeat: otherwise
            # that first idle heartbeat looks fresh while last_poll_at is minutes
            # old, and the badge says "poll_loop_stalled" right after a good scan.
            self._mark_poll()
            self._ping_heartbeat()

    def _process_product_intel_jobs(self, db: Any, limit: int | None = None) -> bool:
        """Drain Product Intel stores while nothing else is waiting.

        Called after the scraper, check and analysis claims. Each iteration
        re-checks the other queues FIRST, so an Analyzer upload that arrives
        during a store waits at most for that one store and is picked up on the
        next pass of the main loop.
        """
        ran = False
        while self.running:
            if limit is not None and ran >= limit:
                break
            try:
                if self._other_queues_have_work(db):
                    break
                if self._run_product_intel_check(db):
                    ran = True
                    continue
                job = self._claim_product_intel_job(db)
            except Exception:  # noqa: BLE001 - retry on the next poll
                logger.exception("Could not claim a Product Intel job")
                break
            if not job:
                break
            self._run_product_intel_job(db, job)
            ran = True
        return ran

    def _resolve_video_file(self, db: Any, video_row: dict[str, Any], video_id: str) -> Path | None:
        v_path = video_row.get("file_path")
        storage_path = video_row.get("storage_path") or (v_path if v_path and not Path(v_path).is_absolute() else None)

        if v_path and Path(v_path).exists() and Path(v_path).is_file():
            return Path(v_path)

        if storage_path:
            clean_storage_path = str(storage_path).replace("\\", "/").lstrip("/")
            # Legacy rows written while videos lived in the Supabase "videos" bucket
            # still carry that prefix; object keys themselves do not.
            if clean_storage_path.startswith("videos/"):
                clean_storage_path = clean_storage_path[len("videos/"):]

            downloads_dir = Path(os.getenv("WORKER_DATA_DIR", str(Path(_backend_root) / "data"))) / "downloads"
            downloads_dir.mkdir(parents=True, exist_ok=True)
            target_path = downloads_dir / _local_video_filename(video_id, video_row.get("filename"))

            if target_path.exists() and target_path.stat().st_size > 0:
                return target_path

            try:
                logger.info(
                    "Downloading video %s from object storage ('%s')...", video_id, clean_storage_path
                )
                storage.download_file(clean_storage_path, target_path)

                if target_path.exists() and target_path.stat().st_size > 0:
                    logger.info("Successfully downloaded video to %s (%d bytes)", target_path, target_path.stat().st_size)
                    return target_path
            except Exception as e:
                logger.error("Failed to download video from object storage: %s", e)
                raise RuntimeError(
                    f"Could not download the video from object storage ({type(e).__name__}: {e})"
                ) from e

        return None

    def _run_trend_job(self, db: Any, run_id: Any, kind: str, job: dict, timeout: float) -> dict:
        """Run one Trends job and shape the scraper_runs update payload.

        Trends rows record the real Apify cost and never touch competitor tables.
        An exception here only fails this run; it cannot be mistaken for ingest.
        """
        from trends import worker as trends_worker

        details = job.get("details") if isinstance(job.get("details"), dict) else {}
        started_at = datetime.now(timezone.utc).isoformat()
        # HARD-KILL CLEANUP (Trends scans only).
        #
        # The Trends job is hard-killed at its deadline. On Fly the Machine's restart
        # policy is "no", so nothing restarts this process and the run row would stay
        # "running" until the age-based reaper (deadline + 300 s) closed it, leaving the
        # banner stuck. This callback runs in the ~3 s before the SIGKILL and closes
        # BOTH rows by compare-and-set, so the page clears immediately.
        cleanup = None
        if kind == TRENDS_SCAN:
            trend_run_id = str(details.get("trend_run_id") or "") or None
            cleanup = _trends_hard_kill_cleanup(db, trend_run_id, run_id)
        try:
            with HardDeadline(timeout, label=f"trends {kind} {run_id}", on_timeout=cleanup):
                if kind == TRENDS_SCAN:
                    result = trends_worker.run_scan_job(
                        db,
                        # The web queue row (details.trend_run_id) names the
                        # trend_runs row the page created; the worker adopts it
                        # instead of refusing it and creating a second one.
                        trend_run_id=(str(details.get("trend_run_id") or "") or None),
                        # An unknown or missing platform is a TikTok scan, which is
                        # what every job queued before multi-platform Trends means.
                        platform=_trends_scan_platform(details.get("platform")),
                        results_per_seed=int(details.get("results_per_seed") or 15),
                        results_cap=int(details.get("results_cap") or 120),
                        spend_cap_usd=float(details.get("spend_cap_usd") or 1.0),
                        window_days=int(details.get("window_days") or 14),
                        min_views=int(details.get("min_views") or 5000),
                        requester=details.get("requested_by"),
                    )
                elif kind == TRENDS_VIDEO_SAVE:
                    result = trends_worker.save_video_job(
                        db,
                        video_id=str(details.get("video_id") or ""),
                        video_url=str(details.get("video_url") or ""),
                    )
                elif kind == TRENDS_MUSIC:
                    # View-only music chart refresh (YouTube free quota, no Apify).
                    from trends import music_scan

                    result = music_scan.run_music_job(db)
                else:
                    result = trends_worker.cleanup_expired(db)
            ok = not (kind == TRENDS_VIDEO_SAVE and not result.get("ok"))
            return {
                "status": "success" if ok else "error",
                "error_msg": None if ok else str(result.get("reason") or "video save failed"),
                "finished_at": datetime.now(timezone.utc).isoformat(),
                "details": {"trends": kind, "result": to_json_safe(result)},
            }
        except Exception as exc:  # noqa: BLE001 - a trends failure is contained here
            logger.exception("Trends %s run %s failed", kind, run_id)
            return {
                "status": "error",
                "error_msg": str(exc)[:1000],
                "finished_at": datetime.now(timezone.utc).isoformat(),
                "details": {"trends": kind, "started_at": started_at},
            }

    def _process_pending_scrapers(self, db: Any, deploy_paused: bool | None = None) -> bool:
        run_id = None
        try:
            paused = self._deploy_paused(db) if deploy_paused is None else deploy_paused
            if paused:
                logger.info("Deployment pause observed before scraper claim")
                return False
            claim_result = db.rpc(
                "claim_next_scraper_run", {"p_worker_id": self.claim_manager.worker_id}
            ).execute()
            if not claim_result.data:
                return False
            job = claim_result.data[0]
            run_id = job.get("id")
            self.active_work = {
                "kind": "scraper",
                "id": run_id,
                "started_at": time.time(),
                "hard_timeout_sec": self.runtime_config.scraper_hard_timeout_sec,
            }
            run_type = job.get("run_type") or "competitor_posts"
            platform = job.get("platform") or "all"
            logger.info("Picking up queued scraper run %s (type=%s, platform=%s)", run_id, run_type, platform)
            scraper_timeout = self.runtime_config.scraper_hard_timeout_sec
            trend_kind = trends_run_kind(run_type)
            if trend_kind is not None:
                # Trends is a separate, explicit branch: an unknown or trends type
                # must never fall through to the competitor ingest below.
                payload = self._run_trend_job(db, run_id, trend_kind, job, run_scan_timeout(scraper_timeout))
            elif run_type == "competitor_profiles":
                from competitors.ad_capture import (
                    PROFILE_BATCH_CALL_EST_COST_USD,
                    PROFILE_BATCH_COST_CAP_USD,
                    ProfileCostBudget,
                    active_profile_rows,
                    capture_profiles_only,
                )
                from competitors.ingest_competitor import _cancel_requested
                from competitors.scan_progress import PHASE_SAVING, PHASE_STARTING, ScraperProgress

                progress = ScraperProgress(db, run_id)
                progress.update(PHASE_STARTING, force=True)
                profile_rows = active_profile_rows(db)
                budget = ProfileCostBudget(
                    cap_usd=PROFILE_BATCH_COST_CAP_USD,
                    estimate_usd=PROFILE_BATCH_CALL_EST_COST_USD,
                )
                try:
                    with HardDeadline(scraper_timeout, label=f"scraper {run_id}"):
                        statuses = capture_profiles_only(
                            db,
                            profile_rows,
                            budget=budget,
                            cancel_check=lambda: _cancel_requested(db, run_id),
                            on_progress=progress,
                        )
                    done_count = sum(1 for item in statuses if getattr(item, "status", None) != "skipped")
                    progress.update(PHASE_SAVING, done=done_count, total=len(profile_rows), force=True)
                    progress.mark_done(done=done_count, total=len(profile_rows))
                finally:
                    progress.close()
                payload = _profile_payload(_profile_per_target(profile_rows, statuses), budget)
            else:
                from competitors.ingest_competitor import ingest_all_active_competitors
                from competitors.scan_progress import PHASE_STARTING, ScraperProgress

                progress = ScraperProgress(db, run_id)
                progress.update(PHASE_STARTING, force=True)
                include_ads = (run_type == "competitor_ads" or run_type == "ads")
                raw_details = job.get("details") if isinstance(job.get("details"), dict) else {}
                include_posts = raw_details.get("include_posts", True) is not False
                try:
                    with HardDeadline(scraper_timeout, label=f"scraper {run_id}"):
                        res = ingest_all_active_competitors(
                            n=int(os.getenv("COMPETITOR_POSTS_PER_ACCOUNT", "30")),
                            force=True,
                            include_ads=include_ads,
                            include_posts=include_posts,
                            worker_id=self.claim_manager.worker_id,
                            batch_run_id=run_id,
                            days=_scrape_days_from_details(job.get("details")),
                            on_progress=progress,
                        )
                finally:
                    progress.close()

                total_added = res.get("posts_added", 0) + res.get("ads_added", 0)
                status = "success" if not res.get("errors") else ("partial" if total_added > 0 else "error")
                err_msg = "; ".join(res.get("errors", [])[:3]) if res.get("errors") else None

                payload = {
                    "posts_added": total_added,
                    "status": status,
                    "error_msg": err_msg,
                    "finished_at": datetime.now(timezone.utc).isoformat(),
                    "details": {"per_target": res.get("per_target", [])},
                }
            try:
                db.table("scraper_runs").update(payload).eq("id", run_id).eq("worker_id", self.claim_manager.worker_id).execute()
            except Exception:
                payload.pop("details", None)
                db.table("scraper_runs").update(payload).eq("id", run_id).eq("worker_id", self.claim_manager.worker_id).execute()
            logger.info("Finished scraper run %s with status %s", run_id, payload.get("status"))
            return True
        except Exception as e:
            logger.exception("Error processing queued scraper: %s", e)
            if run_id:
                try:
                    db.table("scraper_runs").update({
                        "status": "error", "error_msg": str(e),
                        "finished_at": datetime.now(timezone.utc).isoformat(),
                    }).eq("id", run_id).eq("worker_id", self.claim_manager.worker_id).eq("status", "running").execute()
                except Exception as update_error:
                    logger.error("Failed to persist scraper error for %s: %s", run_id, update_error)
            return bool(run_id)
        finally:
            self.active_work = None

    def _process_claim_lifecycle(self, db: Any, claim: Any) -> None:
        """Run the complete post-claim lifecycle under one hard deadline."""
        local_path = None
        succeeded = False
        self.active_work = {
            "kind": "job",
            "id": claim.job_id,
            "started_at": time.time(),
            "hard_timeout_sec": self.job_hard_timeout_sec,
        }
        try:
            v_res = db.table("videos").select("*").eq("id", claim.video_id).limit(1).execute()
            if not v_res.data:
                raise RuntimeError("Video record not found")
            local_path = self._resolve_video_file(db, v_res.data[0], claim.video_id)
            if not local_path or not local_path.exists():
                raise RuntimeError("Video file missing locally and in cloud storage")
            # A fixed version (V2, V3...) is compared with the one before it.
            recheck_base = load_recheck_base(db, v_res.data[0])
            ctx = JobContext(
                job_id=claim.job_id,
                video_id=claim.video_id,
                video_path=str(local_path.resolve()),
                target_platforms=claim.target_platforms,
                cost_router=self.cost_router,
                claim_manager=self.claim_manager,
                db_client=db,
                optional_checks=getattr(claim, "optional_checks", None),
                recheck_base=recheck_base,
            )
            result = self.orchestrator.process_job(ctx)
            if result.get("status") not in ("completed", "degraded"):
                raise RuntimeError(result.get("error", "Analysis failed"))
            self.claim_manager.assert_job_running(claim.job_id, db_client=db)
            self._save_results_to_supabase(
                claim.video_id, claim.job_id, local_path, claim.target_platforms, result
            )
            if not self.claim_manager.complete_job(claim.job_id, status="completed", db_client=db):
                raise RuntimeError("Lost job ownership before completion")
            succeeded = True
            self.clear_error()
            self._record_job_outcome(result.get("status", "completed"))
        except JobCancelled:
            logger.info("Job %s cancellation observed; discarding generated artifacts", claim.job_id)
            self._record_job_outcome("cancelled")
        except Exception as job_error:
            logger.exception("Job %s failed", claim.job_id)
            self.claim_manager.complete_job(
                claim.job_id, status="failed", error_msg=str(job_error), db_client=db
            )
            self._record_job_outcome("failed")
        finally:
            self.active_work = None
            may_delete_database_artifacts = False
            if not succeeded:
                try:
                    owner_row = db.table("analysis_jobs").select("worker_id").eq(
                        "id", claim.job_id
                    ).limit(1).execute().data or []
                    may_delete_database_artifacts = bool(
                        owner_row and owner_row[0].get("worker_id") == self.claim_manager.worker_id
                    )
                except Exception as ownership_error:
                    logger.warning(
                        "Could not verify cleanup ownership for %s: %s",
                        claim.job_id,
                        ownership_error,
                    )
            cleanup_job_artifacts(
                db,
                claim.job_id,
                claim.video_id,
                local_path,
                database=may_delete_database_artifacts,
            )

    def run_single(
        self,
        video_path: str,
        platforms: list[str],
        output_json: str | None = None,
        qc_ai_findings: str | None = None,
    ) -> dict:
        path = Path(video_path)
        if not path.exists():
            raise FileNotFoundError(f"Video file not found: {video_path}")

        job_id = f"single-{int(time.time())}"
        v_id = str(uuid.uuid4())
        ctx = JobContext(
            job_id=job_id,
            video_id=v_id,
            video_path=str(path.resolve()),
            target_platforms=platforms,
            cost_router=self.cost_router,
            qc_ai_findings=qc_ai_findings,
            # Offline run: there is no claimed analysis_jobs row, so progress
            # reporting must not write the synthetic job id into a UUID column.
            claim_manager=None,
        )
        logger.info("Running single video analysis for %s", video_path)
        try:
            res = self.orchestrator.process_job(ctx)
            if self.persist:
                self._save_results_to_supabase(v_id, job_id, path, platforms, res)
            else:
                logger.info("Persistence disabled (--no-persist): no database rows written")

            if output_json:
                out_p = Path(output_json)
                out_p.parent.mkdir(parents=True, exist_ok=True)
                with open(out_p, "w", encoding="utf-8") as f:
                    # to_json_safe keeps dataclasses/Enums as real JSON values;
                    # default=str would stringify them and lose the structure.
                    json.dump(to_json_safe(res), f, indent=2)
            return res
        except Exception:
            cleanup_job_artifacts(None, job_id, v_id, path, database=False)
            raise

    def _retry_db(self, operation):
        """Retry a read/idempotent write through the shared client."""
        from db.client import get_db, reset_db_client

        return with_retries(operation, get_client=get_db, reset_client=reset_db_client)

    def _recover_stale_product_intel_jobs(self, db: Any) -> int:
        """Close Product Intel jobs whose worker died, in the worker's own terms.

        The Product Intel recoverer is reused as-is; the Analyzer recoverers
        above never read product_intel_scan_jobs.
        """
        from product_intel import worker as product_intel_worker

        count = product_intel_worker.recover_stale_jobs(db=db)
        if count:
            logger.warning("Marked %s stale Product Intel job(s) as failed", count)
        return count

    def _recover_stale_trend_runs(self, db: Any) -> int:
        """Close Trends scans no worker can finish, queued or running.

        * a queued ``trend_runs`` row with no live ``scraper_runs`` row is a lost
          enqueue; after 15 minutes it must not keep blocking the next scan;
        * a running row whose worker was killed (a Machine stop, a deploy, the
          240 s HardDeadline) is failed here, and a still-running queue row older
          than the deadline is closed with it.
        """
        from trends.repository import reap_stale_queued_runs, reap_stale_running_runs

        queued = reap_stale_queued_runs(db)
        if queued:
            logger.warning("Closed %s stale queued Trends scan(s)", queued)
        running = reap_stale_running_runs(db)
        if running:
            logger.warning(
                "Closed %s stale running Trends scan(s) whose worker stopped", running
            )
        return queued + running

    def _startup_recovery(self, db):
        """Run the startup recoveries; exhaustion must not kill the worker."""
        recoveries = (
            ("stale jobs", lambda client: self._recover_stale_jobs(client, allow_idle_cutoff=False)),
            ("stale scrapers", self._reap_stale_scrapers),
            ("interrupted checks", self._recover_interrupted_checks),
            ("interrupted social reports", self._recover_interrupted_social_reports),
            ("stale product intel jobs", self._recover_stale_product_intel_jobs),
            ("stale trends scans", self._recover_stale_trend_runs),
        )
        for name, recovery in recoveries:
            try:
                self._retry_db(recovery)
                from db.client import get_db
                db = get_db()
                if name == "interrupted checks":
                    self._interrupted_checks_recovered = True
            except Exception as exc:  # noqa: BLE001 - continue into the loop
                logger.error(
                    "Startup recovery (%s) failed after retries: %s; continuing",
                    name,
                    type(exc).__name__,
                )
        return db

    def _maybe_recover_interrupted_checks(self, db):
        """Retry the startup-only check recovery each loop until it succeeds once."""
        if self._interrupted_checks_recovered:
            return db
        try:
            self._retry_db(self._recover_interrupted_checks)
            from db.client import get_db
            db = get_db()
            self._interrupted_checks_recovered = True
        except Exception as exc:  # noqa: BLE001 - keep polling
            logger.error(
                "Interrupted-check recovery failed after retries: %s; will retry",
                type(exc).__name__,
            )
        return db

    def _note_db_failure(self, exc: BaseException) -> bool:
        """Track continuous transient DB failure; True means the 10-min limit hit."""
        if not is_transient_error(exc):
            self._db_failure_since = None
            return False
        now = self._clock()
        if self._db_failure_since is None:
            self._db_failure_since = now
            return False
        return now - self._db_failure_since >= 600.0

    def _db_ok(self) -> None:
        self._db_failure_since = None

    def _expire_stale_check_run(self, db, run_id: str) -> None:
        from competitors.check_run import expire_stale_queued_run

        self._retry_db(lambda client: expire_stale_queued_run(client, run_id))

    def run_daemon(self, once: bool = False) -> int:
        self._mark_poll()
        self._ping_heartbeat()
        self.heartbeat_monitor.start()
        logger.info(
            "Worker daemon started (worker_id=%s, kind=%s, project=%s, git_sha=%s). Polling queue every %.1fs...",
            self.claim_manager.worker_id,
            getattr(self, "worker_kind", "unknown"),
            supabase_project_ref(),
            (os.getenv("GIT_SHA") or "unknown").strip() or "unknown",
            self.poll_interval_sec,
        )
        log_media_tools()
        from db.client import get_db
        db = get_db()
        db = self._startup_recovery(db)
        _last_key_reload = 0.0
        _last_recovery = 0.0
        _budget_blocked_logged = False
        idle_policy = IdleExitPolicy(self.idle_exit_sec)
        try:
            while self.running:
                try:
                    self._mark_poll()
                    if time.time() - _last_key_reload > 60.0:
                        try:
                            from config.api_keys import GEMINI_KEY
                            GEMINI_KEY.reload_key()
                            _last_key_reload = time.time()
                        except Exception as k_err:
                            logger.warning("Periodic key reload failed: %s", k_err)

                    db = self._maybe_recover_interrupted_checks(db)

                    if time.time() - _last_recovery > 60.0:
                        self._retry_db(
                            lambda client: self._recover_stale_jobs(client, allow_idle_cutoff=True),
                        )
                        from db.client import get_db
                        db = get_db()
                        self._retry_db(self._reap_stale_scrapers)
                        db = get_db()
                        _last_recovery = time.time()

                    # One read per cycle: the gate cannot flip between the scraper
                    # and job claims in the same iteration.
                    deploy_paused = self._retry_db(self._deploy_paused)
                    from db.client import get_db
                    db = get_db()
                    if deploy_paused:
                        self._db_ok()
                        self._keep_alive_for_gate(
                            idle_policy, "the deployment pause gate is on", db=db
                        )
                        if once:
                            break
                        time.sleep(self.poll_backoff.on_idle())
                        continue

                    did_scraper = self._process_pending_scrapers(db, deploy_paused=deploy_paused)
                    if did_scraper and idle_policy.enabled:
                        idle_policy.reset()

                    did_check = self._process_pending_check_runs(db)
                    if did_check and idle_policy.enabled:
                        idle_policy.reset()

                    did_social_report = self._process_pending_social_reports(db)
                    if did_social_report and idle_policy.enabled:
                        idle_policy.reset()

                    # Product Intel runs LAST: the claims above always win, and
                    # this only claims when their queues are empty. It re-checks
                    # after every finished store, so an Analyzer upload waits at
                    # most for the store already in flight.
                    did_product_intel = self._process_product_intel_jobs(
                        db, limit=1 if once else None
                    )
                    if did_product_intel and idle_policy.enabled:
                        idle_policy.reset()

                    # A SIGTERM during inline work of ANY kind must not let this
                    # same iteration claim an Analyzer job afterwards. The store
                    # in flight has already finished (as Partial for Product
                    # Intel); this only stops taking new work.
                    if not self.running:
                        break

                    budget = self.cost_router.budget_status()
                    claim = None
                    if budget.blocked:
                        if not _budget_blocked_logged:
                            logger.error("%s", budget.message)
                            _budget_blocked_logged = True
                        self._keep_alive_for_gate(
                            idle_policy, "the daily budget gate is blocking", db=db
                        )
                        did_checkpoint = False
                        if (
                            self.running
                            and not deploy_paused
                            and not did_scraper
                            and not did_check
                            and not did_product_intel
                        ):
                            did_checkpoint = self._process_prediction_checkpoint_job(
                                db, deploy_paused=deploy_paused
                            )
                            if did_checkpoint and idle_policy.enabled:
                                idle_policy.reset()
                        self._db_ok()
                        if once:
                            break
                        if did_checkpoint:
                            self.poll_backoff.on_work()
                            time.sleep(self.poll_interval_sec)
                        else:
                            time.sleep(self.poll_backoff.on_idle())
                        continue
                    _budget_blocked_logged = False

                    claim = self.claim_manager.claim_next_job(db_client=db)
                    if claim:
                        self.active_job_id = claim.job_id
                        logger.info("Claimed job %s for video %s", claim.job_id, claim.video_id)
                        try:
                            with HardDeadline(self.runtime_config.job_hard_timeout_sec, label=f"job {claim.job_id}"):
                                self._process_claim_lifecycle(db, claim)
                        finally:
                            self.active_job_id = None
                            if idle_policy.enabled:
                                idle_policy.reset()

                    did_checkpoint = False
                    if (
                        self.running
                        and not deploy_paused
                        and not did_scraper
                        and not did_check
                        and not did_product_intel
                        and not claim
                    ):
                        did_checkpoint = self._process_prediction_checkpoint_job(
                            db, deploy_paused=deploy_paused
                        )
                        if did_checkpoint and idle_policy.enabled:
                            idle_policy.reset()

                    # Did this pass do ANY work? If not, the next wait is a
                    # backoff step rather than the flat poll interval: an idle
                    # pass is ~9 queries, so at 3 s a worker with nothing to do
                    # issued ~260k queries a day. Work resets the backoff to the
                    # base interval immediately, so a queue that fills is still
                    # picked up within one step.
                    did_work = bool(
                        did_scraper or did_check or did_product_intel or claim or did_checkpoint
                    )

                    if idle_policy.enabled:
                        queue_empty = not self._retry_db(self._queues_have_work)
                        from db.client import get_db
                        db = get_db()
                        if idle_policy.observe(
                            time.monotonic(),
                            queue_empty=queue_empty,
                            active_job=self.active_job_id is not None,
                        ):
                            if self._retry_db(self._queues_have_work):
                                db = get_db()
                                idle_policy.reset()
                            else:
                                logger.info(
                                    "Idle exit: all queues (analysis, scrapers, checks, "
                                    "product intel) empty for %.1fs; stopping the worker.",
                                    self.idle_exit_sec,
                                )
                                self._mark_clean_standby()
                                break
                    self._db_ok()
                    if once:
                        break
                    if did_work:
                        wait = self.poll_backoff.on_work()
                    else:
                        wait = self.poll_backoff.on_idle()
                    time.sleep(wait)
                except Exception as e:
                    logger.exception("Error in daemon loop: %s", e)
                    self.set_error("Error 500", str(e))
                    if self._note_db_failure(e):
                        logger.error(
                            "Database unreachable for 10 continuous minutes; exiting with code 1"
                        )
                        return 1
                    time.sleep(self.poll_interval_sec)
        finally:
            self.system_status = "SYSTEM OFFLINE"
            self.worker_state = "stopped"
            self.model_state = "Inactive"
            self.status_code = "Error 503"
            self._ping_heartbeat()
            self.heartbeat_monitor.stop()
            logger.info("Worker daemon stopped cleanly.")
        return 0


def main():
    parser = argparse.ArgumentParser(description="Cosmetics Video Analyzer Background Worker")
    parser.add_argument("--single-video", type=str, help="Run single video analysis locally")
    parser.add_argument("--platforms", type=str, default="all", help="Target platforms comma-separated")
    parser.add_argument(
        "--poll-interval",
        type=float,
        # RUN 15 / F2-11: a blank WORKER_POLL_INTERVAL_SEC used to raise here and the
        # worker would not start. env_float falls back to the documented 3 s.
        default=env_float("WORKER_POLL_INTERVAL_SEC", 3.0, minimum=0.001),
        help="Poll interval in seconds",
    )
    parser.add_argument("--output-json", type=str, help="Path to write full output report JSON")
    parser.add_argument(
        "--qc-ai-findings",
        choices=("on", "off"),
        default=None,
        help="Pin the AI-finders state for this run (the golden harness passes off)",
    )
    parser.add_argument(
        "--no-persist",
        action="store_true",
        help="Use the in-memory no-op database sink: read and write no database rows.",
    )
    parser.add_argument(
        "--once",
        action="store_true",
        help="Run one daemon pass (claim at most one scraper and one job), then exit.",
    )
    args = parser.parse_args()

    if args.no_persist:
        from db.client import use_noop_client
        use_noop_client()
        print("Persistence disabled: no database rows will be written.")
    else:
        from company_guard import enforce as enforce_company

        enforce_company()  # refuses to run against another company's database

    service = WorkerService(poll_interval_sec=args.poll_interval, persist=not args.no_persist)
    if args.single_video:
        platforms = [p.strip() for p in args.platforms.split(",")]
        res = service.run_single(
            args.single_video,
            platforms,
            output_json=args.output_json,
            qc_ai_findings=args.qc_ai_findings,
        )
        print("Analysis finished:", res["status"])
    else:
        sys.exit(service.run_daemon(once=args.once))


if __name__ == "__main__":
    main()
