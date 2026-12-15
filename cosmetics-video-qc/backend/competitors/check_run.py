"""competitors/check_run.py — one on-demand progress check (P4.1 A2).

No scheduler and no new queue: the same shape the app already uses for analysis jobs
(a row that a background process claims, and a status route the page polls).

    python -m competitors.check_run --run-id <uuid>     # claimed by the background process
    python -m competitors.check_run --all [--force]     # start and run one check now

A run captures every selected competitor (at most ``MAX_PARALLEL_CAPTURES`` at a time,
one platform failing never aborts the rest), then builds the facts, the ranking and
the single AI verdict, and stores one ``competitor_reports`` row. A competitor checked
within ``CHECK_COOLDOWN_MINUTES`` is refused unless ``force`` is set.
"""

from __future__ import annotations

import argparse
import inspect
import json
import logging
import uuid
from concurrent.futures import FIRST_COMPLETED, ThreadPoolExecutor, wait
from datetime import datetime, timedelta, timezone
from pathlib import Path

from dotenv import load_dotenv

from competitors.ad_capture import ProfileCostBudget, capture_competitor
from competitors.progress import build_facts, facts_hash, rank_competitors
from db.retry import retry_db_call
from config.competitor_check import (
    CHECK_COOLDOWN_MINUTES,
    CHECK_RUN_KIND,
    CHECK_STALE_QUEUE_MINUTES,
    DEFAULT_ADS_PER_COMPETITOR,
    DEFAULT_PROFILE_CALL_EST_COST_USD,
    DEFAULT_PROFILE_COST_CAP_USD,
    MAX_PARALLEL_CAPTURES,
    tiktok_ads_in_check,
    validate_ads_per_competitor,
)
from db.client import get_db

logger = logging.getLogger("competitors.check_run")


def _fresh_db():
    from db.client import get_db
    return get_db()

_env_file = Path(__file__).resolve().parent.parent / ".env"
if _env_file.exists():
    load_dotenv(_env_file)

RUN_ACTIVE_STATES = ("queued", "running")


class CooldownError(RuntimeError):
    """A competitor was checked too recently."""

    def __init__(self, message: str, retry_after_seconds: int):
        super().__init__(message)
        self.retry_after_seconds = retry_after_seconds


class RunAlreadyClaimed(RuntimeError):
    """Another worker claimed the queued check run first; this one must do nothing."""


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _parse(value) -> datetime | None:
    text = str(value or "").strip()
    if not text:
        return None
    try:
        return datetime.fromisoformat(text.replace("Z", "+00:00"))
    except ValueError:
        return None


def recent_runs(db, *, limit: int = 20) -> list[dict]:
    try:
        return (
            db.table("competitor_check_runs")
            .select("id,started_at,finished_at,status,competitor_ids")
            .order("started_at", desc=True)
            .limit(limit)
            .execute()
            .data
            or []
        )
    except Exception as exc:
        logger.warning("Could not read check runs: %s", type(exc).__name__)
        return []


def is_stale_queued_run(row: dict, now: datetime | None = None) -> bool:
    """A queued row that is STRICTLY older than the stale window.

    Exactly CHECK_STALE_QUEUE_MINUTES old is still fresh, matching the frontend
    checkRunBlocksCooldown predicate (now - started > minutes) and cooldown_block.
    Failed rows and post_refresh rows return False; kind is checked by callers.
    """
    if str(row.get("status") or "").lower() != "queued":
        return False
    started = _parse(row.get("started_at"))
    if started is None:
        return False
    current = now or _now()
    return started < current - timedelta(minutes=CHECK_STALE_QUEUE_MINUTES)


def cooldown_block(db, competitor_ids: list[str], *, now: datetime | None = None) -> dict | None:
    """The run that blocks a new check (same competitor, inside the window), if any."""
    now = now or _now()
    window_start = now - timedelta(minutes=CHECK_COOLDOWN_MINUTES)
    wanted = {str(value) for value in competitor_ids}
    for run in recent_runs(db):
        started = _parse(run.get("started_at"))
        if started is None or started < window_start:
            continue
        status = run.get("status")
        if status not in RUN_ACTIVE_STATES + ("completed",):
            continue
        # A queued row that no worker ever claimed must not block a retry forever.
        if is_stale_queued_run(run, now=now):
            continue
        touched = {str(value) for value in (run.get("competitor_ids") or [])}
        if touched & wanted:
            elapsed = (now - started).total_seconds()
            return {
                "run_id": run.get("id"),
                "started_at": run.get("started_at"),
                "retry_after_seconds": max(1, int(CHECK_COOLDOWN_MINUTES * 60 - elapsed)),
            }
    return None


def start_check_run(
    db,
    competitor_ids: list[str],
    *,
    requested_by: str | None = None,
    force: bool = False,
    ads_per_competitor: int | None = DEFAULT_ADS_PER_COMPETITOR,
) -> dict:
    """Create the queued run row. Raises CooldownError when a check is too recent.

    ``ads_per_competitor`` (1-30, default 2) is chosen at click time and stored on the
    run row, so history shows which limit every check used.
    """
    if not competitor_ids:
        raise ValueError("select at least one competitor")
    per_competitor = validate_ads_per_competitor(
        ads_per_competitor, default=DEFAULT_ADS_PER_COMPETITOR
    )
    if not force:
        blocked = cooldown_block(db, competitor_ids)
        if blocked:
            minutes = max(1, blocked["retry_after_seconds"] // 60)
            raise CooldownError(
                f"these competitors were checked about {minutes} minute(s) ago; "
                f"try again in about {minutes} minute(s) or force the check",
                blocked["retry_after_seconds"],
            )
    run_id = str(uuid.uuid4())
    db.table("competitor_check_runs").insert({
        "id": run_id,
        "status": "queued",
        "kind": CHECK_RUN_KIND,
        "requested_by": requested_by or "unknown",
        "competitor_ids": competitor_ids,
        "per_competitor_results": [],
        "ads_per_competitor": per_competitor,
    }).execute()
    return {
        "run_id": run_id,
        "status": "queued",
        "ads_per_competitor": per_competitor,
    }


def claim_run(db, run_id: str) -> bool:
    """queued -> running atomically. False when another process already claimed it."""
    result = (
        db.table("competitor_check_runs")
        .update({
            "status": "running",
            "started_at": _now().isoformat(),
        })
        .eq("id", run_id)
        .eq("status", "queued")
        .select("id")
        .execute()
    )
    return bool(result.data)


def mark_interrupted(db, run_id: str | None) -> None:
    """Best-effort terminal state for a check killed by SIGTERM.

    It filters by id + running status (no kind query), so a post_refresh row can
    never be touched: the caller only passes the active brand-check run id.
    """
    if not run_id:
        return
    try:
        db.table("competitor_check_runs").update({
            "status": "failed",
            "finished_at": _now().isoformat(),
            "error_message": "interrupted",
        }).eq("id", run_id).eq("status", "running").execute()
    except Exception as exc:
        logger.warning("Could not mark check run %s interrupted: %s", run_id, type(exc).__name__)


def expire_stale_queued_run(db, run_id: str) -> bool:
    """queued -> failed for one stale brand check, safe to race with a claimer.

    The guard is id + status='queued' + brand_check kind (NULL/empty tolerated);
    post_refresh rows can never match.
    """
    result = (
        db.table("competitor_check_runs")
        .update({
            "status": "failed",
            "finished_at": _now().isoformat(),
            "error_message": "expired before the worker could run it",
        })
        .eq("id", run_id)
        .eq("status", "queued")
        .or_(f"kind.is.null,kind.eq.,kind.eq.{CHECK_RUN_KIND}")
        .select("id")
        .execute()
    )
    return bool(getattr(result, "data", None))


def recover_interrupted(db) -> int:
    """A worker start means any leftover running brand check belongs to a dead process.

    ``post_refresh`` rows are a different, locally launched job and must never be
    touched by check recovery.
    """
    try:
        rows = (
            db.table("competitor_check_runs")
            .select("id,kind")
            .eq("status", "running")
            .execute()
            .data
            or []
        )
        run_ids = [
            row.get("id")
            for row in rows
            if (row.get("kind") or CHECK_RUN_KIND) == CHECK_RUN_KIND
        ]
        for run_id in run_ids:
            db.table("competitor_check_runs").update({
                "status": "failed",
                "finished_at": _now().isoformat(),
                "error_message": "interrupted",
            }).eq("id", run_id).eq("status", "running").execute()
        return len(run_ids)
    except Exception as exc:
        logger.warning("Could not recover interrupted check runs: %s", type(exc).__name__)
        return 0


def load_competitors(db, competitor_ids: list[str]) -> list[dict]:
    """One entry per brand, carrying every platform row that was selected."""
    rows: list[dict] = []
    for competitor_id in competitor_ids:
        found = (
            db.table("competitors").select("*").eq("id", competitor_id).limit(1).execute().data or []
        )
        rows.extend(found)
    # A brand is checked as a whole: selecting its Facebook row must also bring its
    # Instagram and TikTok rows, otherwise the follower facts would be empty.
    names = {str(row.get("name")) for row in rows if row.get("name")}
    for name in names:
        rows.extend(
            db.table("competitors").select("*").eq("name", name).execute().data or []
        )
    unique: dict[str, dict] = {}
    for row in rows:
        unique[str(row.get("id"))] = row
    rows = list(unique.values())
    brands: dict[str, dict] = {}
    for row in rows:
        name = str(row.get("name") or "")
        entry = brands.setdefault(name, {
            "competitor_id": str(row.get("id")),
            "name": name,
            "platform_rows": [],
            "verified_at": row.get("verified_at"),
            "facebook_page_id": row.get("facebook_page_id"),
            # P20a: our own brands (competitors.is_own) are captured like any other
            # brand. The flag travels with the brand so nothing downstream can silently
            # drop it; there is deliberately no own-account filter in this path.
            "is_own": False,
        })
        if row.get("is_own") is True:
            entry["is_own"] = True
        entry["platform_rows"].append({
            "id": str(row.get("id")),
            "platform": row.get("platform"),
            "handle": row.get("handle"),
            "profile_url": row.get("profile_url"),
        })
        if row.get("platform") == "facebook":
            entry["verified_at"] = row.get("verified_at") or entry["verified_at"]
            entry["facebook_page_id"] = row.get("facebook_page_id") or entry["facebook_page_id"]
    return list(brands.values())


def _check_cancelled(db, run_id: str | None) -> bool:
    if not run_id:
        return False
    try:
        rows = (
            db.table("competitor_check_runs")
            .select("cancel_requested,status")
            .eq("id", run_id)
            .limit(1)
            .execute()
            .data
            or []
        )
        if not rows:
            return False
        row = rows[0]
        return bool(row.get("cancel_requested")) or str(row.get("status") or "").lower() == "cancelled"
    except Exception:
        return False


def _finalize_cancelled(db, run_id: str, results: list[dict]) -> dict:
    cost = round(sum(float(item.get("cost_usd") or 0) for item in results), 6)
    payload = {
        "status": "cancelled",
        "finished_at": _now().isoformat(),
        "per_competitor_results": results,
        "cost_usd": cost,
        "error_message": "Stopped by the user",
    }
    final_status = "cancelled"
    try:
        db.table("competitor_check_runs").update(payload).eq("id", run_id).execute()
    except Exception as exc:
        logger.warning(
            "Falling back to status='failed' for cancelled check run %s: %s",
            run_id,
            type(exc).__name__,
        )
        final_status = "failed"
        db.table("competitor_check_runs").update({
            **payload,
            "status": "failed",
        }).eq("id", run_id).execute()
    return {
        "run_id": run_id,
        "status": final_status,
        "report_id": None,
        "cost_usd": cost,
        "competitors": [item.get("name") for item in results],
    }


def capture_brands(
    db,
    brands: list[dict],
    *,
    on_done=None,
    cancel_check=None,
    ads_per_competitor: int | None = DEFAULT_ADS_PER_COMPETITOR,
    profile_fetch=None,
    profile_budget: ProfileCostBudget | None = None,
    profile_cost_cap_usd: float | None = None,
    profile_call_est_usd: float | None = None,
) -> list[dict]:
    """Capture each brand (max 3 at a time); a failure is recorded, never fatal.

    One ``ProfileCostBudget`` is shared by every brand, so the cap is per check run, not
    per brand. Once it is exhausted the remaining profile rows are skipped with a reason
    while their ad capture still runs.
    """
    per_competitor = validate_ads_per_competitor(
        ads_per_competitor, default=DEFAULT_ADS_PER_COMPETITOR
    )
    budget = profile_budget or ProfileCostBudget(
        cap_usd=(
            profile_cost_cap_usd
            if profile_cost_cap_usd is not None
            else DEFAULT_PROFILE_COST_CAP_USD
        ),
        estimate_usd=(
            profile_call_est_usd
            if profile_call_est_usd is not None
            else DEFAULT_PROFILE_CALL_EST_COST_USD
        ),
    )

    def _is_cancelled() -> bool:
        if cancel_check is None:
            return False
        try:
            return bool(cancel_check())
        except Exception:
            return False

    results: list[dict] = []
    pending = list(brands)
    in_flight: dict = {}
    cancelled = _is_cancelled()

    with ThreadPoolExecutor(max_workers=MAX_PARALLEL_CAPTURES) as pool:
        while (pending and not cancelled) or in_flight:
            while pending and not cancelled and len(in_flight) < MAX_PARALLEL_CAPTURES:
                if _is_cancelled():
                    cancelled = True
                    break
                brand = pending.pop(0)
                future = pool.submit(
                    capture_competitor, brand["competitor_id"], db=db,
                    ads_per_competitor=per_competitor, profile_fetch=profile_fetch,
                    profile_budget=budget,
                )
                in_flight[future] = brand

            if not in_flight:
                break

            done, _ = wait(in_flight.keys(), return_when=FIRST_COMPLETED)
            for future in done:
                brand = in_flight.pop(future)
                try:
                    result = future.result()
                    payload = result.to_dict()
                except Exception as exc:
                    payload = {
                        "capture_id": None,
                        "competitor_name": brand.get("name"),
                        "ads_kept": 0,
                        "ads_dropped": 0,
                        "snapshots": 0,
                        "ads": [],
                        "profiles": [],
                        "errors": [f"{type(exc).__name__}: {exc}"],
                    }
                payload["competitor_id"] = brand["competitor_id"]
                payload["name"] = brand.get("name")
                payload["cost_usd"] = round(
                    sum(float(item.get("cost_usd") or 0) for item in
                        (payload.get("ads") or []) + (payload.get("profiles") or [])),
                    6,
                )
                results.append(payload)
                if on_done is not None:
                    on_done(results)
                if not cancelled and _is_cancelled():
                    cancelled = True
                    for other in list(in_flight):
                        other.cancel()
    return results



def _load_snapshots(db, brands: list[dict]) -> tuple[list[dict], list[dict], dict]:
    """Profile snapshots, ad snapshots and the ad rows they point at."""
    row_ids = [row["id"] for brand in brands for row in brand.get("platform_rows") or []]
    names = [brand.get("name") for brand in brands]
    profile_snapshots: list[dict] = []
    for row_id in row_ids:
        profile_snapshots.extend(
            db.table("competitor_profile_snapshots")
            .select("competitor_id,platform,capture_id,captured_at,followers,following,"
                    "posts_count,likes_total")
            .eq("competitor_id", row_id)
            .execute()
            .data
            or []
        )
    ads: list[dict] = []
    for name in names:
        ads.extend(
            db.table("competitor_ads")
            .select("id,competitor_name,ad_archive_id,start_date,end_date,is_active,"
                    "publisher_platforms,ad_format,cta_text,ad_text,metrics")
            .eq("competitor_name", name)
            .execute()
            .data
            or []
        )
    ads_by_id = {str(ad["id"]): ad for ad in ads}
    ad_snapshots: list[dict] = []
    for ad_id in ads_by_id:
        ad_snapshots.extend(
            db.table("competitor_ad_snapshots")
            .select("ad_id,capture_id,captured_at,is_active,metrics,ads_per_competitor")
            .eq("ad_id", ad_id)
            .execute()
            .data
            or []
        )
    return profile_snapshots, ad_snapshots, ads_by_id


def _previous_facts(db) -> dict | None:
    """The last stored report's facts (with its ranking) for rank movement."""
    try:
        rows = (
            db.table("competitor_reports")
            .select("facts_json")
            .order("created_at", desc=True)
            .limit(1)
            .execute()
            .data
            or []
        )
    except Exception:
        return None
    if not rows:
        return None
    facts = rows[0].get("facts_json")
    return facts if isinstance(facts, dict) else None


def run_check(db, run_id: str, *, allow_ai: bool = True) -> dict:
    """Claim the run, capture, build facts + ranking + verdict, store the report."""
    if not claim_run(db, run_id):
        raise RunAlreadyClaimed(f"run {run_id} is not queued any more")
    run_rows = (
        db.table("competitor_check_runs").select("*").eq("id", run_id).limit(1).execute().data or []
    )
    if not run_rows:
        raise RuntimeError(f"run {run_id} not found")
    competitor_ids = [str(value) for value in run_rows[0].get("competitor_ids") or []]
    per_competitor = validate_ads_per_competitor(
        run_rows[0].get("ads_per_competitor"), default=DEFAULT_ADS_PER_COMPETITOR
    )
    brands = load_competitors(db, competitor_ids)
    # A brand switched off in Settings (Active off, or its Ads switch off) is not captured
    # or reported. Best effort: a scope that cannot be read changes nothing.
    scope = None
    try:
        from competitors.scope import SECTION_ADS, load_scope

        scope = load_scope(db)
        brands = [brand for brand in brands if not scope.is_hidden(brand.get("name"), SECTION_ADS)]
    except Exception:  # noqa: BLE001
        logger.warning("could not read the competitor scope; reporting every brand", exc_info=True)
    if not brands:
        db.table("competitor_check_runs").update({
            "status": "failed",
            "finished_at": _now().isoformat(),
            "error_message": "no competitor rows matched",
        }).eq("id", run_id).execute()
        raise RuntimeError("no competitor rows matched")

    try:
        if _check_cancelled(db, run_id):
            return _finalize_cancelled(db, run_id, [])

        capture_kwargs = {
            "ads_per_competitor": per_competitor,
            # P29: a dropped HTTP/2 DB connection must not abort a paid capture; retry once
            # with a fresh Supabase client.
            "on_done": lambda partial: retry_db_call(
                lambda: db.table("competitor_check_runs").update({
                    "per_competitor_results": partial,
                }).eq("id", run_id).execute(),
                fresh_client=lambda: _fresh_db(),
            ),
        }
        sig = inspect.signature(capture_brands)
        if "cancel_check" in sig.parameters or any(
            p.kind == inspect.Parameter.VAR_KEYWORD for p in sig.parameters.values()
        ):
            capture_kwargs["cancel_check"] = lambda: _check_cancelled(db, run_id)

        results = capture_brands(db, brands, **capture_kwargs)
        if _check_cancelled(db, run_id):
            return _finalize_cancelled(db, run_id, results)

        profile_snapshots, ad_snapshots, ads_by_id = _load_snapshots(db, brands)

        if _check_cancelled(db, run_id):
            return _finalize_cancelled(db, run_id, results)

        # P5 STEP 3d: the TikTok ads step runs after the captures, behind a clear name,
        # and never blocks the report (a failure is recorded, not raised).
        tiktok_status = run_tiktok_ads_step(db)

        if _check_cancelled(db, run_id):
            return _finalize_cancelled(db, run_id, results)

        # P8: the Google Ads Transparency step, behind GOOGLE_ADS_ENABLED (default off).
        google_status = run_google_ads_step(db, competitor_ids)

        if _check_cancelled(db, run_id):
            return _finalize_cancelled(db, run_id, results)

        for item in results:
            item["tiktok_ads"] = tiktok_status
            item["google_ads"] = google_status

        facts = build_facts(
            brands, profile_snapshots, ad_snapshots, ads_by_id, check_run_id=run_id
        )
        if scope is not None:
            # Non-direct brands stay in the report as reference only: never ranked, never
            # part of the verdict. Our own brands are always counted.
            from competitors.scope import SECTION_ADS as _ADS

            for row in facts.get("competitors") or []:
                if not row.get("is_own") and scope.is_reference_only(row.get("name"), _ADS):
                    row["reference_only"] = True
        facts["ranking"] = rank_competitors(facts, _previous_facts(db))
        hash_value = facts_hash(facts)

        from intelligence.ads_verdict import fallback_verdict, generate_verdict

        # A report is never left without verdict text: when AI is disabled the rules
        # verdict is stored and labelled, and a failed call falls back inside
        # generate_verdict (source="rules").
        verdict = generate_verdict(facts, facts_hash_value=hash_value, db=db) if allow_ai else {
            "available": False,
            "verdict": fallback_verdict(facts),
            "source": "rules",
            "model": None,
            "error": "AI disabled",
            "attempts": 0,
        }
        report = db.table("competitor_reports").insert({
            "check_run_id": run_id,
            "facts_json": facts,
            "verdict_json": verdict.get("verdict"),
            "facts_hash": hash_value,
            "model": verdict.get("model"),
            "status": "ready" if verdict.get("available") else "ai_unavailable",
        }).execute().data or []
        report_id = str(report[0]["id"]) if report else None

        if report:
            try:
                from export.competitor_report_pdf import render_and_upload_competitor_report_pdf
                render_and_upload_competitor_report_pdf(db, report[0])
            except Exception as exc:
                logger.warning(
                    "Competitor report PDF upload failed for report %s: %s: %s",
                    report_id,
                    type(exc).__name__,
                    exc,
                )

        cost = round(
            sum(float(item.get("cost_usd") or 0) for item in results)
            + float(tiktok_status.get("cost_usd") or 0.0)
            + float(google_status.get("spend_usd") or 0.0),
            6,
        )
        db.table("competitor_check_runs").update({
            "status": "completed",
            "finished_at": _now().isoformat(),
            "per_competitor_results": results,
            "cost_usd": cost,
        }).eq("id", run_id).execute()
        return {
            "run_id": run_id,
            "report_id": report_id,
            "cost_usd": cost,
            "ads_per_competitor": per_competitor,
            "facts_hash": hash_value,
            "ai": verdict.get("available"),
            "ai_source": verdict.get("source"),
            "ai_error": verdict.get("error"),
            "competitors": [item.get("name") for item in results],
            "tiktok_ads": tiktok_status,
            "google_ads": google_status,
        }
    except Exception as exc:
        db.table("competitor_check_runs").update({
            "status": "failed",
            "finished_at": _now().isoformat(),
            "error_message": f"{type(exc).__name__}: {exc}",
        }).eq("id", run_id).execute()
        raise



def run_tiktok_ads_step(db) -> dict:
    """The "TikTok ads" step: SilentFlow sweep + Adyntel, each behind its own switch.

    Never raises: a provider failure is reported in ``lines`` so the check still completes
    and the report still builds. The SilentFlow actor is only launched when
    ``TIKTOK_ADS_IN_CHECK`` is on (default off, see config/competitor_check.py).
    """
    from competitors import adyntel_tiktok

    lines: list[str] = []
    silentflow: dict = {}
    adyntel: dict = {}
    if tiktok_ads_in_check():
        from competitors import tiktok_ads

        try:
            silentflow = tiktok_ads.sweep_for_check(db)
            lines.append(tiktok_ads.status_line(silentflow))
        except Exception as exc:
            silentflow = {"source": "SilentFlow", "error": f"{type(exc).__name__}: {exc}"}
            lines.append(f"SilentFlow: error ({type(exc).__name__})")
    else:
        silentflow = {
            "source": "SilentFlow",
            "skipped": "TIKTOK_ADS_IN_CHECK is off",
            "cost_usd": 0.0,
        }
        lines.append("SilentFlow: skipped (TIKTOK_ADS_IN_CHECK is off)")
    try:
        if adyntel_tiktok.enabled():
            adyntel = adyntel_tiktok.run(db=db)
        else:
            adyntel = {"source": "Adyntel", "skipped": "ADYNTEL_ENABLED is not 1 or a credential is missing",
                       "credits": 0, "resolved": 0, "not_resolved": 0, "matched": 0}
        lines.append(adyntel_tiktok.status_line(adyntel))
    except Exception as exc:
        adyntel = {"source": "Adyntel", "error": f"{type(exc).__name__}: {exc}"}
        lines.append(f"Adyntel: error ({type(exc).__name__})")
    return {
        "lines": lines,
        "silentflow": silentflow,
        "adyntel": adyntel,
        "cost_usd": round(float(silentflow.get("cost_usd") or 0.0), 6),
    }


def run_google_ads_step(db, competitor_ids: list[str] | None = None) -> dict:
    """The "Google ads" step: Ads Transparency Center sweep, default off."""
    try:
        from competitors import google_ads
        return google_ads.sweep(db, competitor_ids=competitor_ids)
    except Exception as exc:  # noqa: BLE001 - a failed source must not block the report
        return {
            "source": "Google Ads",
            "error": f"{type(exc).__name__}: {exc}",
            "lines": [f"Google ads: failed ({type(exc).__name__})"],
            "competitors_searched": 0,
            "with_ads": 0,
            "spend_usd": 0.0,
        }


def all_competitor_ids(db) -> list[str]:
    """One id per brand (the Facebook row when there is one), for 'select all'."""
    rows = db.table("competitors").select("id,name,platform,is_active").execute().data or []
    chosen: dict[str, dict] = {}
    for row in rows:
        if row.get("is_active") is False:
            continue
        name = str(row.get("name") or "")
        current = chosen.get(name)
        score = 2 if row.get("platform") == "facebook" else (1 if row.get("platform") == "instagram" else 0)
        if current is None or score > current["score"]:
            chosen[name] = {"id": str(row.get("id")), "score": score}
    return [entry["id"] for entry in chosen.values()]


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(prog="python -m competitors.check_run")
    parser.add_argument("--run-id", help="run a queued check row (background process mode)")
    parser.add_argument("--competitors", help="comma-separated competitor ids")
    parser.add_argument("--all", action="store_true", help="every active competitor")
    parser.add_argument("--force", action="store_true", help="ignore the 60 minute cooldown")
    parser.add_argument("--ads-per-competitor", type=int, default=DEFAULT_ADS_PER_COMPETITOR,
                        help="how many of the newest ads to keep per competitor (1-30, default 2)")
    parser.add_argument("--no-ai", action="store_true", help="skip the AI verdict (code facts only)")
    args = parser.parse_args(argv)

    db = get_db()
    if args.run_id:
        result = run_check(db, args.run_id, allow_ai=not args.no_ai)
        print(json.dumps(result, default=str))
        return 0

    if args.all:
        competitor_ids = all_competitor_ids(db)
    elif args.competitors:
        competitor_ids = [value.strip() for value in args.competitors.split(",") if value.strip()]
    else:
        parser.error("--run-id, --competitors or --all is required")

    try:
        started = start_check_run(
            db, competitor_ids, requested_by="cli", force=args.force,
            ads_per_competitor=args.ads_per_competitor,
        )
    except CooldownError as exc:
        print(json.dumps({"status": "refused", "error": str(exc),
                          "retry_after_seconds": exc.retry_after_seconds}))
        return 2
    print(json.dumps({"status": "started", **started}))
    result = run_check(db, started["run_id"], allow_ai=not args.no_ai)
    print(json.dumps(result, default=str))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

