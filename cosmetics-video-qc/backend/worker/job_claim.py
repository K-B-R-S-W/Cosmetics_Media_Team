from __future__ import annotations

import logging
import os
import time
import urllib.request
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Optional
from worker.identity import make_worker_id

logger = logging.getLogger("worker.job_claim")


class JobCancelled(RuntimeError):
    """Raised when a job is no longer owned and running."""


@dataclass
class JobClaim:
    job_id: str
    video_id: str
    target_platforms: list[str]
    worker_id: str
    claimed_at: datetime
    # W8: allow-listed optional QC checks selected for this job, or None.
    optional_checks: list[str] | None = None


def _optional_checks_from(job: dict) -> list[str] | None:
    """The job's optional-check selection, or None when it has none (W8).

    ``options`` is nullable (migration 030), and PostgREST may return it as a dict
    or a JSON string. Anything unreadable is treated as "no selection", which keeps
    the global behaviour rather than failing the job.
    """
    raw = job.get("options")
    if isinstance(raw, str):
        try:
            import json

            raw = json.loads(raw)
        except Exception:
            return None
    if not isinstance(raw, dict):
        return None
    selected = raw.get("optional_checks")
    if not isinstance(selected, list):
        return None
    return [str(value) for value in selected]


class JobClaimManager:
    def __init__(self, worker_id: str | None = None):
        self.worker_id = worker_id or make_worker_id()
        logger.info("Initialized JobClaimManager with worker_id: %s", self.worker_id)

    def generate_claim_query(self) -> str:
        return """
        UPDATE analysis_jobs
        SET 
            status = 'running',
            worker_id = %(worker_id)s,
            heartbeat_at = NOW(),
            started_at = COALESCE(started_at, NOW()),
            current_stage = 'claimed',
            updated_at = NOW()
        WHERE id = (
            SELECT id FROM analysis_jobs
            WHERE status = 'queued'
            ORDER BY created_at ASC
            FOR UPDATE SKIP LOCKED
            LIMIT 1
        )
        RETURNING id, video_id, target_platforms;
        """

    def generate_heartbeat_query(self, job_id: str) -> str:
        return """
        UPDATE analysis_jobs
        SET 
            heartbeat_at = NOW(),
            updated_at = NOW()
        WHERE id = %(job_id)s AND worker_id = %(worker_id)s AND status = 'running';
        """

    def generate_progress_query(self, job_id: str, stage: str, progress_pct: int) -> str:
        return """
        UPDATE analysis_jobs
        SET 
            current_stage = %(stage)s,
            progress_pct = %(progress_pct)s,
            heartbeat_at = NOW(),
            updated_at = NOW()
        WHERE id = %(job_id)s AND worker_id = %(worker_id)s;
        """

    def generate_completion_query(self, job_id: str, status: str = 'completed', error_msg: str | None = None) -> str:
        return """
        UPDATE analysis_jobs
        SET 
            status = %(status)s,
            error_message = %(error_msg)s,
            completed_at = NOW(),
            updated_at = NOW()
        WHERE id = %(job_id)s AND worker_id = %(worker_id)s;
        """

    def claim_next_job(self, db_client=None) -> Optional[JobClaim]:
        from db.client import get_db
        db = db_client or get_db()
        try:
            try:
                rpc_res = db.rpc("claim_next_processing_job", {"p_worker_id": self.worker_id}).execute()
                if rpc_res.data and len(rpc_res.data) > 0:
                    claimed_job = rpc_res.data[0]
                    targets = claimed_job.get("target_platforms") or ["all"]
                    if isinstance(targets, str):
                        import json
                        try:
                            targets = json.loads(targets)
                        except Exception:
                            targets = [targets]
                    return JobClaim(
                        job_id=claimed_job["id"],
                        video_id=claimed_job["video_id"],
                        target_platforms=targets,
                        worker_id=self.worker_id,
                        claimed_at=datetime.now(timezone.utc),
                        # W8: the per-job optional-check selection (migration 030).
                        # Absent or NULL means "no selection". The allow-list is
                        # enforced again in qc_checks.resolve_job_config.
                        optional_checks=_optional_checks_from(claimed_job),
                    )
                elif rpc_res.data is not None and len(rpc_res.data) == 0:
                    return None
            except Exception as rpc_err:
                logger.error("Atomic claim RPC failed; refusing unsafe REST fallback: %s", rpc_err)
                raise
        except Exception as e:
            logger.warning("Error claiming job from queue: %s", e)
            return None

    def begin_reclaim(self, row: dict, db_client=None) -> dict | None:
        from db.client import get_db
        db = db_client or get_db()
        result = db.rpc("begin_reclaim_processing_job", {
            "p_job_id": row["id"], "p_old_worker_id": row.get("worker_id"),
            "p_old_attempts": int(row.get("attempts") or 0), "p_recovery_worker_id": self.worker_id,
        }).execute()
        return result.data[0] if result.data else None

    def adopt_waiting_reclaim(self, row: dict, db_client=None) -> dict | None:
        from db.client import get_db
        db = db_client or get_db()
        result = db.rpc("adopt_waiting_reclaim", {
            "p_job_id": row["id"], "p_old_worker_id": row.get("worker_id"),
            "p_attempts": int(row.get("attempts") or 0), "p_recovery_worker_id": self.worker_id,
        }).execute()
        return result.data[0] if result.data else None

    def finish_reclaim(self, row: dict, db_client=None) -> dict | None:
        from db.client import get_db
        db = db_client or get_db()
        result = db.rpc("finish_reclaim_processing_job", {
            "p_job_id": row["id"], "p_recovery_worker_id": self.worker_id,
            "p_attempts": int(row.get("attempts") or 0),
        }).execute()
        return result.data[0] if result.data else None

    def heartbeat(self, job_id: str, db_client=None) -> None:
        from db.client import get_db
        db = db_client or get_db()
        now_iso = datetime.now(timezone.utc).isoformat()
        try:
            db.table("analysis_jobs").update({
                "heartbeat_at": now_iso,
                "updated_at": now_iso,
            }).eq("id", job_id).eq("worker_id", self.worker_id).eq("status", "running").execute()
            progress_url = os.getenv("HEALTHCHECKS_PROGRESS_URL") or os.getenv("HEALTHCHECK_PROGRESS_URL")
            if progress_url:
                try:
                    urllib.request.urlopen(progress_url, timeout=5).close()
                except Exception as ping_error:
                    logger.warning("Progress healthcheck ping failed: %s", ping_error)
        except Exception as e:
            logger.warning("Failed to send job heartbeat: %s", e)

    def update_progress(self, job_id: str, stage: str, progress_pct: int, db_client=None) -> bool:
        from db.client import get_db
        db = db_client or get_db()
        now_iso = datetime.now(timezone.utc).isoformat()
        result = None
        for attempt in range(3):
            try:
                result = db.table("analysis_jobs").update({
                    "current_stage": stage,
                    "progress_pct": progress_pct,
                    "heartbeat_at": now_iso,
                    "updated_at": now_iso,
                }).eq("id", job_id).eq("worker_id", self.worker_id).eq("status", "running").execute()
                break
            except Exception as exc:
                if attempt == 2:
                    logger.error("Failed to update job progress after 3 attempts: %s", exc)
                    raise
                time.sleep(0.25 * (2 ** attempt))
        if not result or not result.data:
            return False
        progress_url = os.getenv("HEALTHCHECKS_PROGRESS_URL") or os.getenv("HEALTHCHECK_PROGRESS_URL")
        if progress_url:
            try:
                urllib.request.urlopen(progress_url, timeout=5).close()
            except Exception as ping_error:
                logger.warning("Progress healthcheck ping failed: %s", ping_error)
        return True

    def assert_job_running(self, job_id: str, db_client=None) -> None:
        from db.client import get_db
        db = db_client or get_db()
        result = (
            db.table("analysis_jobs")
            .select("status,worker_id")
            .eq("id", job_id)
            .limit(1)
            .execute()
        )
        row = result.data[0] if result.data else None
        if not row or row.get("status") != "running" or row.get("worker_id") != self.worker_id:
            raise JobCancelled(f"Job {job_id} was cancelled or ownership was lost")

    def complete_job(self, job_id: str, status: str = 'completed', error_msg: str | None = None, db_client=None) -> bool:
        from db.client import get_db
        db = db_client or get_db()
        now_iso = datetime.now(timezone.utc).isoformat()
        update_data = {
            "status": status,
            "error_message": error_msg,
            "completed_at": now_iso,
            "updated_at": now_iso,
        }
        if status == "completed":
            update_data["progress_pct"] = 100
            update_data["current_stage"] = "completed"
        elif status == "failed":
            update_data["current_stage"] = "failed"
        try:
            result = db.table("analysis_jobs").update(update_data).eq("id", job_id).eq("worker_id", self.worker_id).eq("status", "running").execute()
            return bool(result.data)
        except Exception as e:
            logger.warning("Failed to complete job: %s", e)
            return False
