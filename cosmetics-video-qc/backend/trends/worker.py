"""The three Trends jobs, as plain functions.

These are called directly by ``trends.cli`` in Phase 1 and by the worker's new
run-type branches after the redeploy. They are ordinary functions on purpose: a
test can call them with a fake database and a fake actor, with no queue, no Fly
wake, and no spend.
"""

from __future__ import annotations

import logging
import threading
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timezone
from typing import Any, Callable

from trends import repository
from trends.apify_scan import build_plan, run_scan
from trends.enrich import enrich_rows
from trends.constants import (
    COVER_POOL_WORKERS,
    DEFAULT_MIN_VIEWS,
    DEFAULT_PLATFORM,
    DEFAULT_RESULTS_CAP,
    DEFAULT_RESULTS_PER_SEED,
    DEFAULT_SPEND_CAP_USD,
    DEFAULT_WINDOW_DAYS,
    FACEBOOK_COST_PER_RESULT_USD,
    FACEBOOK_RESULTS_PER_SEED,
    FACEBOOK_WINDOW_DAYS,
    INSTAGRAM_COST_PER_RESULT_USD,
    INSTAGRAM_RESULTS_CAP,
    INSTAGRAM_RESULTS_PER_SEED,
    TIKTOK_RESULTS_CAP,
    TIKTOK_RESULTS_PER_SEED,
    MIN_ENGAGEMENT,
    SAVE_BATCH_SIZE,
    SAVING_BUDGET_SEC,
    VIDEO_ID_SEPARATOR,
    cost_per_result_usd as default_cost_per_result_usd,
)
from trends.covers import COVER_TIMEOUT_SEC, cache_cover
from trends.normalise import (
    normalise_facebook_item,
    normalise_instagram_item,
    normalise_item,
    normalise_youtube_item,
)
from trends.progress import (
    PHASE_DONE,
    PHASE_SAVING,
    PHASE_SCORING,
    PHASE_STARTING,
    ScanProgress,
)
from trends.scoring import merge_first_seen, score_scan
from trends.social_scan import run_social_scan
from trends.social_video import download_social_video
from trends.youtube_scan import YoutubeKeyMissing, run_youtube_scan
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
    platform: str = DEFAULT_PLATFORM,
    results_per_seed: int = DEFAULT_RESULTS_PER_SEED,
    results_cap: int = DEFAULT_RESULTS_CAP,
    spend_cap_usd: float = DEFAULT_SPEND_CAP_USD,
    window_days: int = DEFAULT_WINDOW_DAYS,
    min_views: int = DEFAULT_MIN_VIEWS,
    cost_per_result_usd: float | None = None,
    requester: str | None = None,
    caller: Callable[..., list[dict]] | None = None,
    youtube_getter: Callable[..., Any] | None = None,
    cover_store: Callable[[str, str | None], str | None] | None = None,
    now: datetime | None = None,
) -> dict:
    """One capped scan of ONE platform (TikTok via Apify, YouTube via the Data API).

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
        seeds = repository.load_active_seeds(db, platform)
        if not seeds:
            raise TrendsError("No active Trend sources. Turn at least one on in Settings.")

        # Per-platform defaults apply only when the caller kept the generic default.
        if platform == "instagram" and results_per_seed == DEFAULT_RESULTS_PER_SEED:
            results_per_seed = INSTAGRAM_RESULTS_PER_SEED
        if platform == "tiktok" and results_per_seed == DEFAULT_RESULTS_PER_SEED:
            results_per_seed = TIKTOK_RESULTS_PER_SEED
        if results_cap == DEFAULT_RESULTS_CAP:
            results_cap = {
                "tiktok": TIKTOK_RESULTS_CAP,
                "instagram": INSTAGRAM_RESULTS_CAP,
            }.get(platform, results_cap)
        if platform == "facebook":
            if results_per_seed == DEFAULT_RESULTS_PER_SEED:
                results_per_seed = FACEBOOK_RESULTS_PER_SEED
            # Facebook search is evergreen, not date-sorted: keep up to a year.
            window_days = max(int(window_days), FACEBOOK_WINDOW_DAYS)
        if platform == "youtube":
            unit_cost = 0.0  # YouTube spends API quota, not dollars.
        elif platform == "instagram":
            unit_cost = INSTAGRAM_COST_PER_RESULT_USD
        elif platform == "facebook":
            unit_cost = FACEBOOK_COST_PER_RESULT_USD
        elif cost_per_result_usd is not None:
            unit_cost = cost_per_result_usd
        else:
            unit_cost = default_cost_per_result_usd()
        plan = build_plan(
            [str(seed["term"]) for seed in seeds],
            results_per_seed=results_per_seed,
            results_cap=results_cap,
            spend_cap_usd=spend_cap_usd,
            cost_per_result_usd=unit_cost,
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
        if platform == "youtube":
            normalise = normalise_youtube_item
            try:
                result = run_youtube_scan(
                    plan,
                    seeds,
                    getter=youtube_getter,
                    now=now,
                    window_days=window_days,
                    on_phase=progress.update,
                )
            except YoutubeKeyMissing as exc:
                raise TrendsError("YouTube is not configured (YOUTUBE_API_KEY).") from exc
        elif platform in ("instagram", "facebook"):
            normalise = (
                normalise_instagram_item if platform == "instagram" else normalise_facebook_item
            )
            result = run_social_scan(
                platform,
                plan,
                caller=caller,
                on_phase=progress.update,
                window_days=window_days,
            )
        else:
            normalise = normalise_item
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
                    normalise(item, found_by=_found_by(item, plan.seeds), now=now)
                    for item in raw_items
                )
                if row
            ),
            now=now,
            window_days=window_days,
            min_views=min_views,
            # Reels with no view count are judged on engagement (Instagram, Facebook).
            min_engagement=MIN_ENGAGEMENT if platform in ("instagram", "facebook") else None,
            keep_unmeasured=platform == "facebook",
        )

        progress.update(PHASE_SAVING)

        existing = repository.existing_items_by_video_id(
            db, [row["video_id"] for row in scored["items"]]
        )
        # Platform, category, region, relevance, velocity and trend score. Low
        # relevance is flagged by the score, never dropped here.
        scored["items"] = enrich_rows(
            scored["items"],
            platform=platform,
            categories=repository.load_categories(db),
            seeds=seeds,
            existing=existing,
            now=now,
            window_days=window_days,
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

        def saving_budget_remaining() -> float:
            return max(0.0, SAVING_BUDGET_SEC - (time.monotonic() - started_at))

        inserted, refreshed = _persist_items(
            db,
            scored["items"],
            existing,
            cover_store=cover_store,
            deadline=saving_budget_spent,
            # Caps each cover wait so one slow fetch cannot overrun the soft deadline.
            remaining=saving_budget_remaining,
            on_saved=lambda done, total: progress.update(
                PHASE_SAVING, items=done, expected=total
            ),
        )
        saved_count = inserted + refreshed
        incomplete = saved_count < save_total
        # Best effort: the next scan reads these to know how much a reel has grown.
        repository.insert_snapshots(db, scored["items"][:saved_count])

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
        # No new column: error_msg is written by the failed/cancelled paths too, so
        # a success that stopped early can explain itself in the same field. A
        # collection deadline note and a saving-budget note are both kept.
        notes = []
        if run_meta.get("note"):
            notes.append(str(run_meta["note"]))
        if incomplete:
            notes.append(_partial_save_note(saved_count, save_total))
        if notes:
            final_patch["error_msg"] = " ".join(notes)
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
            "partial": bool(run_meta.get("partial")),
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
    remaining: Callable[[], float | None] | None = None,
    on_saved: Callable[[int, int], None] | None = None,
) -> tuple[int, int]:
    """Write the kept items in a PIPELINED, chunked pass. Returns (inserted, refreshed).

    Shared by the live scan and the dataset replay so both take the identical path.
    A cover failure never fails the scan; the item is stored without a cover_key.

    WHY CHUNKED (and not "all covers, then all writes"):
    the save used to fetch EVERY cover before writing the first row. With the full
    Apify result set now returned, a slow CDN could spend 120 covers x 10 s / 6
    workers ~= 200 s before one row existed: the soft budget could not stop the cover
    phase, progress sat at 0 the whole time, and a hard kill lost every reel. Now each
    chunk of ``SAVE_BATCH_SIZE`` rows is fetch -> write -> report before the next:

      * ``deadline()`` is checked BEFORE each chunk's covers, so the budget stops the
        COVER phase, not just the write loop;
      * ``remaining()`` caps each cover wait, so one slow fetch cannot run far past the
        soft deadline (and covers are skipped outright once the budget is gone);
      * progress moves from the first chunk instead of jumping at the end;
      * a kill mid-save loses at most the chunk in flight.

    ONE ``ThreadPoolExecutor`` is created for the whole call and reused across chunks
    (thread start-up is not paid per chunk), then shut down in a ``finally`` with
    ``cancel_futures=True`` so nothing outlives the call.

    INVARIANTS, unchanged from the sequential version:
      * covers run on pool threads, DB writes on THIS thread, in the original order -
        so inserted/refreshed and row order are byte-identical, and no Supabase client
        is ever used from two threads;
      * a failed cover yields no ``cover_key`` and never raises.

    ``on_saved(done, total)`` is called after each written row.
    """
    total = len(items)
    if total == 0:
        return 0, 0

    store_cover = cover_store or _default_cover_store
    batch_size = max(1, int(SAVE_BATCH_SIZE))
    pool_size = min(max(1, int(COVER_POOL_WORKERS)), total)

    inserted = 0
    refreshed = 0
    saved = 0

    def budget_spent() -> bool:
        if deadline is None:
            return False
        try:
            return bool(deadline())
        except Exception:  # noqa: BLE001 - a broken clock must not fail a scan
            return False

    def budget_remaining() -> float | None:
        if remaining is None:
            return None
        try:
            return float(remaining())
        except Exception:  # noqa: BLE001 - a broken clock must not fail a scan
            return None

    def fetch_chunk(chunk: list[dict], pool: ThreadPoolExecutor | None, wait_sec: float | None) -> list[str | None]:
        """Covers for one chunk, index-aligned. Best effort, never raises."""
        keys: list[str | None] = [None] * len(chunk)
        if wait_sec is not None and wait_sec <= 0:
            # The budget is gone: do not start a fetch that cannot finish.
            logger.warning("Cover fetch skipped for %s rows: the saving budget is spent", len(chunk))
            return keys
        if pool is None:
            for index, row in enumerate(chunk):
                keys[index] = _fetch_cover_key(store_cover, row, timeout_sec=wait_sec)
            return keys
        futures = {
            # timeout_sec is keyword-only: passing it positionally raised TypeError
            # and silently lost every cover.
            pool.submit(_fetch_cover_key, store_cover, row, timeout_sec=wait_sec): index
            for index, row in enumerate(chunk)
        }
        for future in as_completed(futures):
            index = futures[future]
            try:
                keys[index] = future.result()
            except Exception as exc:  # noqa: BLE001 - a cover must not fail a scan
                logger.warning(
                    "Cover skipped for %s: %s",
                    chunk[index].get("video_id"),
                    type(exc).__name__,
                )
        return keys

    pool: ThreadPoolExecutor | None = None
    try:
        if pool_size > 1:
            pool = ThreadPoolExecutor(
                max_workers=pool_size, thread_name_prefix="trend-cover"
            )

        stop = False
        for start in range(0, total, batch_size):
            if stop:
                break
            chunk = items[start : start + batch_size]

            # 1. The budget is checked BEFORE this chunk's covers, so a slow CDN is
            #    stopped by the budget rather than by the hard kill.
            if budget_spent():
                logger.warning(
                    "Saving budget reached before covers: saved %s of %s reels; "
                    "the rest are left for the next scan",
                    saved,
                    total,
                )
                break

            # 2. Covers for THIS chunk only, capped by what is left of the budget so a
            #    single 10 s fetch cannot overrun the soft deadline by much. While the
            #    budget still exceeds a cover's own timeout no cap is applied at all, so
            #    the happy path pays nothing for it; at zero, covers are skipped.
            wait_sec = budget_remaining()
            if wait_sec is not None and wait_sec >= COVER_TIMEOUT_SEC:
                wait_sec = None
            cover_keys = fetch_chunk(chunk, pool, wait_sec)

            # 3. Writes for THIS chunk, on the calling thread, in the original order.
            for index, row in enumerate(chunk):
                if budget_spent():
                    stop = True
                    break
                row = {
                    key: value for key, value in row.items()
                    if key not in ("video_url", "cover_url")
                }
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

            if stop:
                logger.warning(
                    "Saving budget reached: saved %s of %s reels; the rest are left "
                    "for the next scan",
                    saved,
                    total,
                )
    finally:
        if pool is not None:
            # Nothing may outlive the call: drop queued work and let the running
            # fetches finish on their own (each is already bounded).
            pool.shutdown(wait=False, cancel_futures=True)

    return inserted, refreshed


def _fetch_cover_key(
    store_cover: Callable[[str, str | None], str | None],
    row: dict,
    *,
    timeout_sec: float | None = None,
) -> str | None:
    """One cover, or None. Never raises: the pool relies on that.

    ``timeout_sec`` is the budget left for this fetch. The ``cover_store`` seam takes
    only ``(video_id, url)``, so a cap is applied by running the store behind a short
    wait: a store that overruns is abandoned and this row simply gets no cover. That
    keeps the seam unchanged while making the budget authoritative.

    The bounded wait is only used when a cap is actually supplied; the normal path
    calls the store directly on the pool thread (the store already has its own 10 s
    HTTP timeout), so no extra thread is created per cover.
    """
    try:
        if timeout_sec is None:
            return store_cover(row["video_id"], row.get("cover_url"))
        # A tiny minimum keeps a fast fake/store from being skipped by rounding.
        budget = max(0.05, float(timeout_sec))
        outcome: dict[str, Any] = {}

        def work() -> None:
            try:
                outcome["value"] = store_cover(row["video_id"], row.get("cover_url"))
            except BaseException as exc:  # noqa: BLE001 - re-raised below
                outcome["error"] = exc

        helper = threading.Thread(target=work, name="trend-cover-item", daemon=True)
        helper.start()
        helper.join(budget)
        if helper.is_alive():
            logger.warning(
                "Cover skipped for %s: budget of %.1fs exhausted", row.get("video_id"), budget
            )
            return None
        if "error" in outcome:
            raise outcome["error"]
        return outcome.get("value")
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
    query = str(item.get("searchQuery") or item.get("keyword") or "").strip()
    if not query:
        # Facebook search items carry the term in their search URL (?q=...).
        from urllib.parse import parse_qs, urlparse

        query = (parse_qs(urlparse(str(item.get("facebookUrl") or "")).query).get("q") or [""])[0].strip()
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
    platform = video_id.split(VIDEO_ID_SEPARATOR, 1)[0] if VIDEO_ID_SEPARATOR in video_id else "tiktok"
    if platform == "youtube":
        # YouTube plays from its own embed: nothing to download, store or pay for.
        return {"ok": True, "skipped": "embed", "cost_usd": None}
    if platform in ("instagram", "facebook"):
        result = download_social_video(
            platform, video_url, video_id=video_id, caller=video_caller, store_bytes=store_bytes
        )
        if not result.get("ok") and platform == "facebook":
            # Facebook's links are the least reliable. The shortlist must still work,
            # so a failed save falls back to "open on Facebook" instead of a dead card.
            repository.update_item(db, video_id, {
                "video_status": "link",
                "expires_at": None,
                "updated_at": now.isoformat(),
            })
            return {**result, "fallback": "link"}
    else:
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
