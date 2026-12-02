"""The three Trends jobs, as plain functions.

These are called directly by ``trends.cli`` in Phase 1 and by the worker's new
run-type branches after the redeploy. They are ordinary functions on purpose: a
test can call them with a fake database and a fake actor, with no queue, no Fly
wake, and no spend.
"""

from __future__ import annotations

import logging
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timezone
from typing import Any, Callable

from trends import repository
from trends.apify_scan import build_plan, run_scan
from trends.constants import (
    COVER_POOL_WORKERS,
    DEFAULT_MIN_VIEWS,
    DEFAULT_RESULTS_CAP,
    DEFAULT_RESULTS_PER_SEED,
    DEFAULT_SPEND_CAP_USD,
    DEFAULT_WINDOW_DAYS,
    SAVING_BUDGET_SEC,
    cost_per_result_usd as default_cost_per_result_usd,
)
from trends.covers import cache_cover
from trends.normalise import normalise_item
from trends.progress import (
    PHASE_DONE,
    PHASE_SAVING,
    PHASE_SCORING,
    PHASE_STARTING,
    ScanProgress,
)
from trends.scoring import merge_first_seen, score_scan
from trends.video_save import (
    delete_video_object,
    download_video,
    expires_after_play,
    expires_after_shortlist,
)

logger = logging.getLogger("trends.worker")


class TrendsError(RuntimeError):
    """A refusal the API can surface verbatim (never an internal detail)."""


# --------------------------------------------------------------------- scan ---
def run_scan_job(
    db: Any,
    *,
    trend_run_id: str | None = None,
    results_per_seed: int = DEFAULT_RESULTS_PER_SEED,
    results_cap: int = DEFAULT_RESULTS_CAP,
    spend_cap_usd: float = DEFAULT_SPEND_CAP_USD,
    window_days: int = DEFAULT_WINDOW_DAYS,
    min_views: int = DEFAULT_MIN_VIEWS,
    cost_per_result_usd: float | None = None,
    requester: str | None = None,
    caller: Callable[..., list[dict]] | None = None,
    cover_store: Callable[[str, str | None], str | None] | None = None,
    now: datetime | None = None,
) -> dict:
    """One capped scan.

    Two entry points share this function:

    * the web queue passes ``trend_run_id``; the worker ADOPTS that queued row
      (compare-and-set ``queued -> running``) instead of refusing it as a second
      scan and creating a second row;
    * the CLI passes no id and keeps the original behaviour: refuse when any scan
      is already queued or running.
    """
    now = now or datetime.now(timezone.utc)
    adopted = str(trend_run_id) if trend_run_id else None

    if adopted:
        other = repository.active_scan_run(db, exclude_id=adopted)
        if other:
            # Two scans cannot run at once. Ours must not stay queued for ever,
            # so it is closed before the refusal is reported.
            repository.cancel_run(db, adopted, "Another scan was still active.", now=now)
            raise TrendsError(
                "A scan is already running. Wait for it to finish before starting another."
            )
    else:
        active = repository.active_scan_run(db)
        if active:
            raise TrendsError(
                "A scan is already running. Wait for it to finish before starting another."
            )

    try:
        seeds = repository.load_active_seeds(db)
        if not seeds:
            raise TrendsError("No active Trend sources. Turn at least one on in Settings.")

        plan = build_plan(
            [str(seed["term"]) for seed in seeds],
            results_per_seed=results_per_seed,
            results_cap=results_cap,
            spend_cap_usd=spend_cap_usd,
            cost_per_result_usd=(
                cost_per_result_usd
                if cost_per_result_usd is not None
                else default_cost_per_result_usd()
            ),
        )
        if not plan.within_budget():
            raise TrendsError(
                f"The estimated cost (${plan.estimated_cost_usd:.3f}) is above the "
                f"${plan.spend_cap_usd:.2f} spend cap."
            )
    except TrendsError as exc:
        # A queued row the web created must not stay queued after a pre-flight
        # refusal: close it so the next scan is not blocked by it.
        if adopted:
            repository.cancel_run(db, adopted, str(exc), now=now)
        raise

    if adopted:
        run = repository.claim_queued_run(db, adopted, now=now)
        if not run:
            raise TrendsError("This scan is no longer queued. Start a new scan.")
        run_id = str(run.get("id") or adopted)
    else:
        run = repository.create_run(db, {
            "status": "running",
            "seeds": plan.seeds,
            "seed_count": len(plan.seeds),
            "results_per_seed": plan.results_per_seed,
            "results_cap": plan.results_cap,
            "spend_cap_usd": plan.spend_cap_usd,
            "estimated_cost_usd": plan.estimated_cost_usd,
            "started_at": now.isoformat(),
            "requested_by": requester,
        })
        run_id = run.get("id")

    # Best-effort progress: the plan's cap is the "up to N" the bar measures against.
    # The writer swallows every error, disables itself once if migration 054 is not
    # applied, and never writes after the run leaves "running".
    progress = ScanProgress(db, run_id, expected=plan.results_cap)
    progress.update(PHASE_STARTING)

    # The cooperative saving budget is measured from HERE (scan start), not from the
    # start of saving, so collecting time counts against it.
    started_at = time.monotonic()

    try:
        result = run_scan(
            plan,
            caller=caller,
            on_phase=progress.update,
        )
        raw_items = result.get("items") or []
        run_meta = result.get("run_meta") or {}

        progress.update(PHASE_SCORING)

        scored = score_scan(
            (
                row
                for row in (
                    normalise_item(item, found_by=_found_by(item, plan.seeds), now=now)
                    for item in raw_items
                )
                if row
            ),
            now=now,
            window_days=window_days,
            min_views=min_views,
        )

        progress.update(PHASE_SAVING)

        existing = repository.existing_items_by_video_id(
            db, [row["video_id"] for row in scored["items"]]
        )
        # The budget is measured from the scan's own start (captured above), not from
        # saving start: collecting may have used most of the window, and the point of
        # the budget is to stop before the process-level HardDeadline kills the worker
        # mid-save.
        save_total = len(scored["items"])
        if save_total:
            # The saving band moves on real numbers: saved / total reels.
            progress.update(PHASE_SAVING, items=0, expected=save_total, force=True)

        def saving_budget_spent() -> bool:
            return (time.monotonic() - started_at) >= SAVING_BUDGET_SEC

        inserted, refreshed = _persist_items(
            db,
            scored["items"],
            existing,
            cover_store=cover_store,
            deadline=saving_budget_spent,
            on_saved=lambda done, total: progress.update(
                PHASE_SAVING, items=done, expected=total
            ),
        )
        saved_count = inserted + refreshed
        incomplete = saved_count < save_total

        # The terminal phase goes into the SAME update that closes the run, so no
        # progress write can land after the row is no longer running. The writer is
        # then closed, and it refuses every later call.
        final_patch = {
            "status": "succeeded",
            "finished_at": datetime.now(timezone.utc).isoformat(),
            "cost_usd": run_meta.get("cost_usd"),
            "items_found": scored["found"],
            "items_kept": scored["kept"],
            "items_excluded": scored["excluded"],
        }
        if incomplete:
            # No new column: error_msg is written by the failed/cancelled paths too, so
            # a success that stopped early can explain itself in the same field.
            final_patch["error_msg"] = _partial_save_note(saved_count, save_total)
        progress.close()
        final_patch.update(_done_progress_patch(progress, expected=save_total or None))
        repository.update_run(db, run_id, final_patch)
        return {
            "run_id": run_id,
            "found": scored["found"],
            "kept": scored["kept"],
            "excluded": scored["excluded"],
            "excluded_by_reason": scored["excluded_by_reason"],
            "inserted": inserted,
            "refreshed": refreshed,
            "saved": saved_count,
            "saved_total": save_total,
            "stopped_early": incomplete,
            "note": final_patch.get("error_msg"),
            "cost_usd": run_meta.get("cost_usd"),
            "estimated_cost_usd": plan.estimated_cost_usd,
        }
    except TrendsError as exc:
        # A refusal raised AFTER the claim must not leave the row running: nothing
        # else closes a running row for this run, and the page would say "Running"
        # for ever. Compare-and-set so a scan that finished first is never rewritten.
        progress.close()
        if run_id:
            repository.fail_running_run(db, run_id, str(exc))
        raise
    except Exception as exc:  # noqa: BLE001 - record the failure, then re-raise
        # Terminal: no progress write may follow the run leaving "running".
        progress.close()
        repository.update_run(db, run_id, {
            "status": "failed",
            "finished_at": datetime.now(timezone.utc).isoformat(),
            "error_msg": str(exc)[:1000],
        })
        raise


def _partial_save_note(saved: int, total: int) -> str:
    """The run's own explanation when the saving budget stopped it early.

    Written to ``error_msg`` because that field already carries a run's explanation
    and adding a column for one sentence was not justified. The run is still
    ``succeeded``: collecting and scoring completed, and the remaining reels are
    picked up by the next scan (a save is idempotent by video_id).
    """
    return (
        f"Saved {saved} of {total} reels before the time limit. "
        "The rest are picked up by the next scan."
    )


def _done_progress_patch(progress: ScanProgress, *, expected: int | None = None) -> dict:
    """The terminal phase for the run's closing update ({} when it is disabled).

    Built as a patch rather than written through the reporter: the whole point is
    that the last progress value travels WITH the status change, so there can be no
    progress write after the row stops being ``running``.

    ``expected`` is the saving denominator (the reels actually saved), so the finished
    row's own numbers read "112 of 112", not "112 of 120" against the plan's cap.
    """
    if progress.disabled:
        return {}
    patch = {
        "progress_phase": PHASE_DONE,
        "progress_updated_at": datetime.now(timezone.utc).isoformat(),
    }
    denominator = expected if expected is not None else progress.expected
    if denominator is not None:
        patch["progress_expected"] = denominator
    return patch


def _persist_items(
    db: Any,
    items: list[dict],
    existing: dict[str, dict],
    *,
    cover_store=None,
    deadline: Callable[[], bool] | None = None,
    on_saved: Callable[[int, int], None] | None = None,
) -> tuple[int, int]:
    """Write the kept items. Returns (inserted, refreshed).

    Shared by the live scan and the dataset replay so both take the identical path.
    A cover failure never fails the scan; the item is stored without a cover_key.

    COVER DOWNLOADS RUN CONCURRENTLY (bounded pool), the DB WRITES DO NOT. A cover is
    a network fetch with a 10 s ceiling, so doing them one at a time dominated the
    scan: with the full Apify result set now returned, 120 reels at ~1.2 s each could
    not finish inside the worker's hard deadline and the process was SIGKILLed
    mid-save. Covers are fetched/stored by ``COVER_POOL_WORKERS`` threads first, then
    every row is written on THIS thread, so:

      * no Supabase client is used from two threads at once (one client, one thread);
      * the counters are computed in the same order from the same data, so
        inserted/refreshed are byte-identical to the sequential version;
      * a failed cover still yields no ``cover_key`` and never raises.

    ``deadline()`` is an optional cooperative budget: when it returns True the save
    stops between rows and the caller closes the run with the real counts. Anything
    not reached is re-saved by the next scan, because a save is keyed by video_id.

    ``on_saved(done, total)`` is called after each written row for progress.
    """
    total = len(items)
    if total == 0:
        return 0, 0

    store_cover = cover_store or _default_cover_store

    # 1. Covers, concurrently and best-effort. The returned list is index-aligned with
    #    `items`, so the write pass below is unchanged in behaviour and order.
    cover_keys: list[str | None] = [None] * total
    pool_size = min(max(1, int(COVER_POOL_WORKERS)), total)
    if pool_size > 1:
        with ThreadPoolExecutor(max_workers=pool_size, thread_name_prefix="trend-cover") as pool:
            futures = {
                pool.submit(_fetch_cover_key, store_cover, row): index
                for index, row in enumerate(items)
            }
            for future in as_completed(futures):
                index = futures[future]
                try:
                    cover_keys[index] = future.result()
                except Exception as exc:  # noqa: BLE001 - a cover must not fail a scan
                    logger.warning(
                        "Cover skipped for %s: %s",
                        items[index].get("video_id"),
                        type(exc).__name__,
                    )
    else:
        for index, row in enumerate(items):
            cover_keys[index] = _fetch_cover_key(store_cover, row)

    # 2. Writes, on the CALLING thread, in the original order.
    inserted = 0
    refreshed = 0
    saved = 0
    for index, row in enumerate(items):
        if deadline is not None:
            try:
                if deadline():
                    logger.warning(
                        "Saving budget reached: saved %s of %s reels; the rest are left for the next scan",
                        saved,
                        total,
                    )
                    break
            except Exception:  # noqa: BLE001 - a broken clock must not fail a scan
                pass
        row = {key: value for key, value in row.items() if key not in ("video_url", "cover_url")}
        cover_key_value = cover_keys[index]
        if cover_key_value:
            row["cover_key"] = cover_key_value

        current = existing.get(row["video_id"])
        if current:
            repository.update_item(db, row["video_id"], merge_first_seen(current, row))
            refreshed += 1
        else:
            repository.insert_item(db, row)
            inserted += 1
        saved += 1
        if on_saved is not None:
            try:
                on_saved(saved, total)
            except Exception:  # noqa: BLE001 - progress must never fail a scan
                pass
    return inserted, refreshed


def _fetch_cover_key(store_cover: Callable[[str, str | None], str | None], row: dict) -> str | None:
    """One cover, or None. Never raises: the pool relies on that."""
    try:
        return store_cover(row["video_id"], row.get("cover_url"))
    except Exception as exc:  # noqa: BLE001 - a cover must not fail a scan
        logger.warning("Cover skipped for %s: %s", row.get("video_id"), type(exc).__name__)
        return None


def replay_dataset_job(
    db: Any,
    raw_items: list[dict],
    *,
    run_meta: dict | None = None,
    seeds: list[str] | None = None,
    results_cap: int = DEFAULT_RESULTS_CAP,
    window_days: int = DEFAULT_WINDOW_DAYS,
    min_views: int = DEFAULT_MIN_VIEWS,
    requester: str | None = None,
    cover_store: Callable[[str, str | None], str | None] | None = None,
    now: datetime | None = None,
) -> dict:
    """Persist an already-paid Apify dataset through the exact scan path.

    This is the recovery path for a run that succeeded at Apify but failed to
    persist locally: it spends nothing, records the real cost the caller measured,
    and produces the same counters as a live scan. It is never used by the worker.
    """
    now = now or datetime.now(timezone.utc)
    seeds = [str(seed) for seed in (seeds or [])]
    run_meta = dict(run_meta or {})

    if not seeds:
        seeds = [str(seed["term"]) for seed in repository.load_active_seeds(db)]

    run = repository.create_run(db, {
        "status": "running",
        "seeds": seeds,
        "seed_count": len(seeds),
        "results_per_seed": max(1, len(raw_items) // max(1, len(seeds))),
        "results_cap": int(results_cap),
        "spend_cap_usd": float(run_meta.get("spend_cap_usd") or DEFAULT_SPEND_CAP_USD),
        "estimated_cost_usd": float(run_meta.get("estimated_cost_usd") or 0),
        "started_at": now.isoformat(),
        "requested_by": requester,
    })
    run_id = run.get("id")

    try:
        scored = score_scan(
            (
                row
                for row in (
                    normalise_item(item, found_by=_found_by(item, seeds), now=now)
                    for item in raw_items[: int(results_cap)]
                )
                if row
            ),
            now=now,
            window_days=window_days,
            min_views=min_views,
        )
        existing = repository.existing_items_by_video_id(
            db, [row["video_id"] for row in scored["items"]]
        )
        inserted, refreshed = _persist_items(
            db, scored["items"], existing, cover_store=cover_store
        )
        repository.update_run(db, run_id, {
            "status": "succeeded",
            "finished_at": datetime.now(timezone.utc).isoformat(),
            "cost_usd": run_meta.get("cost_usd"),
            "items_found": scored["found"],
            "items_kept": scored["kept"],
            "items_excluded": scored["excluded"],
        })
        return {
            "run_id": run_id,
            "found": scored["found"],
            "kept": scored["kept"],
            "excluded": scored["excluded"],
            "excluded_by_reason": scored["excluded_by_reason"],
            "inserted": inserted,
            "refreshed": refreshed,
            "cost_usd": run_meta.get("cost_usd"),
        }
    except Exception as exc:  # noqa: BLE001 - record, then re-raise
        repository.update_run(db, run_id, {
            "status": "failed",
            "finished_at": datetime.now(timezone.utc).isoformat(),
            "error_msg": str(exc)[:1000],
        })
        raise


def _found_by(item: dict, seeds: list[str]) -> str:
    query = str(item.get("searchQuery") or "").strip()
    if query and query.lower() in {seed.lower() for seed in seeds}:
        return query.lower()
    return seeds[0] if seeds else ""


def _default_cover_store(video_id: str, url: str | None) -> str | None:
    return cache_cover(video_id, url)


# ------------------------------------------------------------- shortlist ---
def shortlist_item(db: Any, video_id: str, *, now: datetime | None = None) -> dict:
    """Mark shortlisted and start the background save.

    The row is set to ``saving`` synchronously so the UI can poll; the download
    itself is the caller's next step (``save_video_job``).
    """
    now = now or datetime.now(timezone.utc)
    row = repository.update_item(db, video_id, {
        "status": "shortlisted",
        "video_status": "saving",
        "shortlisted_at": now.isoformat(),
        "expires_at": expires_after_shortlist(now).isoformat(),
    })
    if row is None:
        raise TrendsError("That video is no longer available.")
    return row


def save_video_job(
    db: Any,
    *,
    video_id: str,
    video_url: str,
    video_caller: Callable[..., Any] | None = None,
    store_bytes: Callable[[bytes, str, str], str | None] | None = None,
    now: datetime | None = None,
) -> dict:
    """Download and store the playable copy, then set ``video_status``."""
    now = now or datetime.now(timezone.utc)
    result = download_video(
        video_url,
        caller=video_caller,
        store_bytes=store_bytes,
        video_id=video_id,
    )
    if not result.get("ok"):
        repository.update_item(db, video_id, {
            "video_status": "failed",
            "updated_at": now.isoformat(),
        })
        return result
    repository.update_item(db, video_id, {
        "video_status": "saved",
        "video_key": result["key"],
        "expires_at": expires_after_shortlist(now).isoformat(),
        "updated_at": now.isoformat(),
    })
    return result


def record_play(db: Any, video_id: str, *, now: datetime | None = None) -> dict | None:
    """One lightweight expiry reset. The caller does not await it before playback."""
    now = now or datetime.now(timezone.utc)
    row = _get_item(db, video_id)
    if row is None:
        return None
    shortlisted_at = _parse(row.get("shortlisted_at")) or now
    return repository.update_item(db, video_id, {
        "last_played_at": now.isoformat(),
        "expires_at": expires_after_play(shortlisted_at, now).isoformat(),
        "updated_at": now.isoformat(),
    })


# ----------------------------------------------------------------- cleanup ---
def cleanup_expired(db: Any, *, now: datetime | None = None) -> dict:
    """Delete expired ``trends/videos/`` objects; never delete a row."""
    now = now or datetime.now(timezone.utc)
    rows = repository.expired_videos(db, now=now)
    deleted = 0
    failed = 0
    for row in rows:
        key = str(row.get("video_key") or "")
        if key and delete_video_object(key):
            deleted += 1
        elif key:
            failed += 1
        repository.update_item(db, str(row.get("video_id")), {
            "video_status": "expired",
            "updated_at": now.isoformat(),
        })
    return {"expired": len(rows), "deleted": deleted, "failed": failed}


def _get_item(db: Any, video_id: str) -> dict | None:
    rows = (
        db.table(repository.ITEMS_TABLE)
        .select("*")
        .eq("video_id", video_id)
        .limit(1)
        .execute()
        .data
        or []
    )
    return rows[0] if rows else None


def _parse(value: Any) -> datetime | None:
    if not value:
        return None
    try:
        parsed = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
    except ValueError:
        return None
    return parsed if parsed.tzinfo else parsed.replace(tzinfo=timezone.utc)


__all__ = [
    "TrendsError",
    "cleanup_expired",
    "record_play",
    "replay_dataset_job",
    "run_scan_job",
    "save_video_job",
    "shortlist_item",
]
