"""Queue + runner for the monthly Social Report.

A row in ``social_reports`` is the whole queue: the API inserts ``queued``, the worker
claims it atomically (queued -> running), builds the PDF from real rows, uploads it and
records the key. Failure is recorded on the row; it never raises into the worker loop.
"""

from __future__ import annotations

import logging
import re
from datetime import datetime, timedelta, timezone
from typing import Callable

from export.social_report_data import build_report_data_from_db, valid_month

logger = logging.getLogger("export.social_report_job")

TABLE = "social_reports"
STALE_QUEUED_MINUTES = 45


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _short_error(exc: BaseException) -> str:
    """A short, secret-free reason for the row. Keys and URLs are never copied out."""
    text = f"{type(exc).__name__}: {exc}"
    text = re.sub(r"https?://\S+", "<url>", text)
    text = re.sub(r"(?i)(key|token|secret|password)=\S+", r"\1=<redacted>", text)
    return text[:300]


def queued_reports(db, *, limit: int = 20) -> list[dict]:
    try:
        return (
            db.table(TABLE).select("id,month,status,created_at")
            .eq("status", "queued").order("created_at").limit(limit).execute().data or []
        )
    except Exception:  # noqa: BLE001 - before the migration there is simply no queue
        logger.debug("social_reports queue unreadable", exc_info=True)
        return []


def is_stale(row: dict, now: datetime | None = None) -> bool:
    created = row.get("created_at")
    try:
        stamp = datetime.fromisoformat(str(created).replace("Z", "+00:00"))
    except ValueError:
        return False
    if stamp.tzinfo is None:
        stamp = stamp.replace(tzinfo=timezone.utc)
    return ((now or _now()) - stamp) > timedelta(minutes=STALE_QUEUED_MINUTES)


def has_pending(db) -> bool:
    now = _now()
    return any(not is_stale(row, now) for row in queued_reports(db))


def claim(db, report_id: str) -> bool:
    result = (
        db.table(TABLE)
        .update({"status": "running", "started_at": _now().isoformat()})
        .eq("id", report_id).eq("status", "queued").select("id").execute()
    )
    return bool(getattr(result, "data", None))


def expire_stale(db, report_id: str) -> None:
    try:
        db.table(TABLE).update({
            "status": "failed", "finished_at": _now().isoformat(),
            "error_message": "expired before the worker could run it",
        }).eq("id", report_id).eq("status", "queued").execute()
    except Exception:  # noqa: BLE001
        logger.warning("Could not expire stale social report %s", report_id, exc_info=True)


def recover_interrupted(db) -> int:
    """A worker start means any leftover running report belongs to a dead process."""
    try:
        rows = db.table(TABLE).select("id").eq("status", "running").execute().data or []
        for row in rows:
            db.table(TABLE).update({
                "status": "failed", "finished_at": _now().isoformat(),
                "error_message": "interrupted",
            }).eq("id", row["id"]).eq("status", "running").execute()
        return len(rows)
    except Exception:  # noqa: BLE001
        return 0


def mark_interrupted(db, report_id: str | None) -> None:
    if not report_id:
        return
    try:
        db.table(TABLE).update({
            "status": "failed", "finished_at": _now().isoformat(), "error_message": "interrupted",
        }).eq("id", report_id).eq("status", "running").execute()
    except Exception:  # noqa: BLE001
        logger.warning("Could not mark social report %s interrupted", report_id)


def _delete_stored_pdf(key: str) -> None:
    from storage import s3

    if key and key.startswith("social-reports/") and ".." not in key and s3.is_configured():
        s3.delete(key)


def replace_older_reports(db, report_id: str, month: str, *, delete_pdf: Callable[[str], None] | None = None) -> int:
    """After a NEW report for ``month`` completed, remove the older reports of that same month
    (completed or failed) with their stored PDFs, so each month has exactly one report.

    Never touches another month, never touches a queued/running row, and runs only after the
    replacement succeeded, so a failed rebuild leaves the previous report in place. Best effort:
    a cleanup problem is logged and never fails the new report."""
    remover = delete_pdf or _delete_stored_pdf
    removed = 0
    try:
        old = (
            db.table(TABLE).select("id,pdf_key,status").eq("month", month)
            .in_("status", ["completed", "failed"]).execute().data or []
        )
        for row in old:
            if row["id"] == report_id:
                continue
            try:
                if row.get("pdf_key"):
                    remover(row["pdf_key"])
                db.table(TABLE).delete().eq("id", row["id"]).execute()
                removed += 1
            except Exception:  # noqa: BLE001 - keep the row if its file could not be removed
                logger.warning("Could not replace old social report %s", row.get("id"), exc_info=True)
    except Exception:  # noqa: BLE001
        logger.warning("Could not look up older social reports for %s", month, exc_info=True)
    return removed


def run_report(
    db,
    report_id: str,
    *,
    narrate: Callable[[dict], dict] | None = None,
    render: Callable[[str, dict, dict], str | None] | None = None,
    delete_pdf: Callable[[str], None] | None = None,
) -> str:
    """Build one report. Returns the final status. Never raises."""
    if not claim(db, report_id):
        logger.info("Social report %s was claimed by another worker", report_id)
        return "skipped"
    try:
        row = (db.table(TABLE).select("id,month").eq("id", report_id).limit(1).execute().data or [None])[0]
        month = (row or {}).get("month")
        if not valid_month(month):
            raise ValueError(f"invalid month on report row: {month!r}")

        data = build_report_data_from_db(db, month)
        if narrate is None:
            from agents.social_report import generate_narrative as narrate  # noqa: PLC0415
        narrative = narrate(data)
        if render is None:
            from export.social_report_pdf import render_and_upload_social_report_pdf as render  # noqa: PLC0415
        key = render(report_id, data, narrative)
        if not key:
            raise RuntimeError("PDF storage is not configured")

        db.table(TABLE).update({
            "status": "completed", "pdf_key": key, "model": narrative.get("model"),
            "narrative_status": narrative.get("status"), "finished_at": _now().isoformat(),
            "error_message": None,
        }).eq("id", report_id).execute()
        logger.info("Social report %s completed (%s, narrative=%s)", report_id, month, narrative.get("status"))
        replaced = replace_older_reports(db, report_id, month, delete_pdf=delete_pdf)
        if replaced:
            logger.info("Replaced %s older %s report(s)", replaced, month)
        return "completed"
    except Exception as exc:  # noqa: BLE001 - the row carries the failure
        logger.exception("Social report %s failed", report_id)
        try:
            db.table(TABLE).update({
                "status": "failed", "finished_at": _now().isoformat(),
                "error_message": _short_error(exc),
            }).eq("id", report_id).execute()
        except Exception:  # noqa: BLE001
            logger.warning("Could not record social report failure", exc_info=True)
        return "failed"


def next_report(db) -> dict | None:
    """The oldest fresh queued report. Stale queued rows are failed on the way past."""
    now = _now()
    rows = queued_reports(db)
    for row in rows:
        if is_stale(row, now):
            expire_stale(db, row["id"])
    return next((row for row in rows if not is_stale(row, now)), None)


def process_next(db, *, narrate=None, render=None) -> bool:
    """Run the oldest fresh queued report. True when one was handled."""
    fresh = next_report(db)
    if not fresh:
        return False
    status = run_report(db, fresh["id"], narrate=narrate, render=render)
    return status != "skipped"


__all__ = [
    "has_pending", "process_next", "run_report", "recover_interrupted", "mark_interrupted",
    "queued_reports", "claim", "is_stale", "next_report",
]
