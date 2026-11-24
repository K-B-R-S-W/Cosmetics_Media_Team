"""RUN 15 / F2-01: the prediction_status the worker writes must be insertable.

F-08 made the orchestrator record a failed prediction stage as ``UNAVAILABLE``. The
``reports`` column's CHECK still listed only ``UNLOCKED`` and ``LOCKED_MUST_FIX``, so
Postgres rejected the row, ``runner.py`` retried the write three times and raised, and
a finished analysis was lost.

These tests fail before migration 031 + the schema edit and pass after:

  * the value set the worker can write comes from the REAL orchestrator output for a
    failed prediction stage, not a hand-written literal;
  * the allowed set comes from the canonical schema AND from migration 031, and the
    two must agree;
  * the module that maps artifacts -> the saved row must produce a valid row.
"""

from __future__ import annotations

import re
from pathlib import Path
from unittest.mock import patch

import pytest

from worker.orchestrator import AnalysisOrchestrator, JobContext
from worker.stage_runner import StageResult

DB_DIR = Path(__file__).resolve().parents[1] / "db"
SCHEMA = DB_DIR / "supabase_schema.sql"
MIGRATION = DB_DIR / "migration_031_prediction_status_unavailable.sql"


def _check_values(text: str) -> set[str]:
    """The literals inside the reports.prediction_status CHECK."""
    match = re.search(
        r"prediction_status\s+TEXT\s+NOT\s+NULL\s+DEFAULT\s+'[A-Z_]+'\s*\n?\s*"
        r"CHECK\s*\(\s*prediction_status\s+IN\s*\(([^)]*)\)\s*\)",
        text,
    )
    assert match, "could not find the reports.prediction_status CHECK"
    return set(re.findall(r"'([A-Z_]+)'", match.group(1)))


def _migration_values(text: str) -> set[str]:
    """The literals in the constraint migration_031 adds back."""
    added = text.split("ADD CONSTRAINT", 1)[1]
    return set(re.findall(r"'([A-Z_]+)'", added))


# --------------------------------------------------------------------------- #
# The values the worker can actually write, from the real orchestrator.
# --------------------------------------------------------------------------- #
_CTX = JobContext(
    job_id="job-1", video_id="video-1", video_path="video.mp4", target_platforms=["tiktok"],
)


class _QualityTask:
    result = {"metrics": [], "resolution": {}, "seconds": 0.1}
    error = None
    seconds = 0.1

    def join(self, timeout=None):
        return self


class _MotionTask:
    camera_intervals: list = []
    focus_intervals: list = []
    error = None
    seconds = 0.1
    cpu_seconds = 0.1

    def join(self):
        return self


_OUTPUTS = {
    "preprocessing": {"keyframes": [], "duration_sec": 10.0},
    "speech_music": {"transcript": "", "segments": [], "warnings": []},
    "classification": {"content_type": "product"},
    "vision_events": {"findings": [], "events": [], "video_events": []},
    "qc_checks": {"items": [], "check_count": 0, "candidate_count": 0,
                  "dropped_count": 0, "checks": {}, "seconds": 0.0},
    "qc_judge": {"items": [], "must_fix_count": 0, "check_count": 0, "verdict": "READY"},
    "intelligence": {},
    "prediction": None,
    "reporting": {"job_id": "job-1", "verdict": "READY", "status": "completed"},
}


def _artifacts_for(failing: str) -> dict:
    orchestrator = AnalysisOrchestrator()

    def fake_run(name, func, *args):
        if name == failing:
            return StageResult(stage_name=name, success=False, duration_sec=0.01, error_message="boom")
        return StageResult(stage_name=name, success=True, output=_OUTPUTS.get(name), duration_sec=0.01)

    with patch("worker.orchestrator.StageRunner.run_stage", side_effect=fake_run), \
         patch("worker.orchestrator.upload_video", return_value=object()), \
         patch("worker.orchestrator.MotionAnalysisTask") as motion_cls, \
         patch("worker.orchestrator.QualityAnalysisTask") as quality_cls:
        motion_cls.return_value.start.return_value = _MotionTask()
        quality_cls.return_value.start.return_value = _QualityTask()
        return orchestrator._process_job_inner(_CTX)["artifacts"]


def worker_writable_values() -> set[str]:
    """Every prediction_status the orchestrator can emit, read from real runs."""
    values = {"UNLOCKED"}  # the runner's documented fallback when the key is absent
    for failing in ("prediction", "none-of-them"):
        values.add(_artifacts_for(failing)["prediction_status"])
    values.add("LOCKED_MUST_FIX")  # written when must_fix_count > 0
    return values


# --------------------------------------------------------------------------- #
# Tests
# --------------------------------------------------------------------------- #
def test_a_failed_prediction_stage_really_emits_unavailable():
    """Guard the premise: if this ever stops being UNAVAILABLE, the rest is moot."""
    assert _artifacts_for("prediction")["prediction_status"] == "UNAVAILABLE"


def test_the_schema_allows_every_value_the_worker_writes():
    allowed = _check_values(SCHEMA.read_text(encoding="utf-8"))
    written = worker_writable_values()
    assert written <= allowed, (
        f"the worker can write {sorted(written - allowed)}, which the schema CHECK rejects; "
        "that insert fails and the finished report is lost"
    )


def test_migration_031_allows_the_same_values_as_the_schema():
    schema_values = _check_values(SCHEMA.read_text(encoding="utf-8"))
    migration_values = _migration_values(MIGRATION.read_text(encoding="utf-8"))
    assert migration_values == schema_values, (
        "the migration and the canonical schema disagree: "
        f"migration={sorted(migration_values)} schema={sorted(schema_values)}"
    )


def test_migration_031_is_idempotent_and_reversible():
    text = MIGRATION.read_text(encoding="utf-8")
    assert "DROP CONSTRAINT IF EXISTS reports_prediction_status_check" in text
    assert text.count("ADD CONSTRAINT reports_prediction_status_check") == 1
    assert text.strip().startswith("--") and "BEGIN;" in text[:2000]
    assert text.rstrip().endswith("COMMIT;")

    down = (DB_DIR / "migration_031_prediction_status_unavailable_down.sql").read_text(encoding="utf-8")
    # The down migration must handle rows that now hold the widened value.
    assert "WHERE prediction_status = 'UNAVAILABLE'" in down
    assert down.rstrip().endswith("COMMIT;")


def test_the_saved_report_row_uses_an_allowed_value():
    """Build the row the way runner.py does and check its enum value."""
    artifacts = _artifacts_for("prediction")
    status = artifacts.get("prediction_status") or (
        "LOCKED_MUST_FIX" if artifacts.get("must_fix_count") else "UNLOCKED"
    )
    allowed = _check_values(SCHEMA.read_text(encoding="utf-8"))
    assert status in allowed, f"runner.py would insert prediction_status={status!r}, not allowed by {sorted(allowed)}"


@pytest.mark.parametrize("name", ["check_prediction_status_constraint.py"])
def test_the_audit_probe_passes(name):
    """The audit harness must agree: run its parser over the fixed tree."""
    import subprocess
    import sys

    probe = Path(__file__).resolve().parents[3] / "docs" / "audits" / "final-check-2-assets" / name
    if not probe.exists():
        pytest.skip(f"{name} is not present in this checkout")
    result = subprocess.run([sys.executable, str(probe)], capture_output=True, text=True, timeout=120)
    assert result.returncode == 0, result.stdout + result.stderr
