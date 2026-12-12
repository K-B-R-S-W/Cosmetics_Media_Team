"""
competitors/apify_client.py — Phase 13 Multi-Account Pool & Competitor/Ad Scraping

Manages Apify client instances across a 12-account token pool (2 accounts per workload)
with dynamic failover, live targeted .env parsing (for long-running scheduler daemons),
and normalized ingestion for:
  - Organic Posts: Instagram, TikTok, YouTube (streamers/youtube-scraper)
  - Ad Intelligence: Meta Ads (Facebook/Instagram), TikTok Ads (Library & Creative Center)
  - Profile Stats: Dedicated Reserve pool for follower counts
"""

import json
import logging
import os
import re
import threading
import uuid
import time as _time
from datetime import date, datetime, time, timedelta, timezone
from pathlib import Path
from typing import Callable
from dotenv import load_dotenv
from config.env_numbers import env_int
from config.provider_settings import resolve_provider_values
from competitors.post_identity import external_id

_backend_root = Path(__file__).resolve().parent.parent
_env_file = _backend_root / ".env"
if _env_file.exists():
    load_dotenv(_env_file)

logger = logging.getLogger("competitors.apify")

APIFY_ACTORS = {
    "instagram":          "nH2AHrwxeTRJoN5hX",
    "tiktok":             "clockworks/tiktok-scraper",
    "youtube":            "streamers/youtube-scraper",
    "facebook":           "apify/facebook-reels-scraper",
    "facebook_fallback":  "apify/facebook-posts-scraper",
    "meta_ads":           "apify/facebook-ads-scraper",
    "tiktok_ads":         "brilliant_gum/tiktok-ads-library-scraper",
    "facebook_pages":     "apify/facebook-pages-scraper",
    "reserve":            "apify/instagram-profile-scraper",
    "profile_reserve":    "apify/instagram-profile-scraper",
}

INSTAGRAM_PROFILE_ACTOR = "apify/instagram-profile-scraper"

# P15: the actors the watchlist refresh uses to re-read KNOWN post URLs. These are separate
# from APIFY_ACTORS, so no existing scan changes behaviour. Each is env-overridable.
REFRESH_ACTORS = {
    "instagram": "patient_discovery/instagram-reel-analytics-by-url",
    "facebook": "chronometrica/facebook-metrics-scraper",
    "tiktok": "clockworks/tiktok-scraper",
}
REFRESH_ACTOR_ENV = {
    "instagram": "POST_REFRESH_ACTOR_INSTAGRAM",
    "facebook": "POST_REFRESH_ACTOR_FACEBOOK",
    "tiktok": "POST_REFRESH_ACTOR_TIKTOK",
}


def refresh_actor_for(platform: str) -> str:
    """The refresh actor id for a platform: env override, else the documented default."""
    key = str(platform or "").lower()
    if key not in REFRESH_ACTORS:
        raise ValueError(f"No refresh actor configured for platform {platform}")
    override = str(os.getenv(REFRESH_ACTOR_ENV[key], "") or "").strip()
    return override or REFRESH_ACTORS[key]


def _parse_env_file(filepath: Path) -> dict[str, str]:
    """Reads key-value pairs directly from .env on disk without mutating os.environ.
    Ensures long-running scheduler daemons receive updated tokens in real time."""
    if not filepath.exists():
        return {}
    env_map = {}
    try:
        content = filepath.read_text(encoding="utf-8")
        for line in content.splitlines():
            line = line.strip()
            if not line or line.startswith("#"):
                continue
            if "=" in line:
                k, v = line.split("=", 1)
                env_map[k.strip()] = v.strip().strip("'\"")
    except Exception:
        pass
    return env_map


def _get_tokens(workload: str) -> tuple[str, str]:
    """Resolve primary and fallback tokens through the shared runtime resolver."""
    w_key = workload.upper()
    slot1_name = f"APIFY_API_TOKEN_{w_key}_1"
    slot2_name = f"APIFY_API_TOKEN_{w_key}_2"
    base_name = f"APIFY_API_TOKEN_{w_key}"
    names = [slot1_name, slot2_name, base_name]
    if workload == "facebook":
        # P6 STEP 1c: the organic Facebook actor uses the same Apify account as the
        # Facebook Pages actor, and the environment only defines the *_PAGES key.
        names.extend([
            "APIFY_API_TOKEN_FACEBOOK_PAGES_1",
            "APIFY_API_TOKEN_FACEBOOK_PAGES_2",
            "APIFY_API_TOKEN_FACEBOOK_PAGES",
            # Old Settings names, kept as aliases for rows saved before the rename.
            "APIFY_API_TOKEN_FACEBOOK_1",
            "APIFY_API_TOKEN_FACEBOOK_2",
        ])
    if workload in ("profile_reserve", "reserve"):
        names.extend([
            "APIFY_API_TOKEN_RESERVE_1",
            "APIFY_API_TOKEN_RESERVE_2",
            "APIFY_API_TOKEN_INSTAGRAM_1",
            "APIFY_API_TOKEN_INSTAGRAM_2",
            "APIFY_API_TOKEN_INSTAGRAM",
        ])
    resolved = resolve_provider_values(names, force=True)
    slot1 = resolved[slot1_name] or resolved[base_name]
    slot2 = resolved[slot2_name]

    if not slot1 and workload == "facebook":
        slot1 = (
            resolved.get("APIFY_API_TOKEN_FACEBOOK_PAGES_1")
            or resolved.get("APIFY_API_TOKEN_FACEBOOK_PAGES")
            or resolved.get("APIFY_API_TOKEN_FACEBOOK_1")
            or ""
        )
        slot2 = (
            resolved.get("APIFY_API_TOKEN_FACEBOOK_PAGES_2")
            or resolved.get("APIFY_API_TOKEN_FACEBOOK_2")
            or ""
        )

    # Workload alias fallbacks
    if not slot1 and workload in ("profile_reserve", "reserve"):
        slot1 = resolved["APIFY_API_TOKEN_RESERVE_1"]
        slot2 = resolved["APIFY_API_TOKEN_RESERVE_2"]
        if not slot1:
            slot1 = resolved["APIFY_API_TOKEN_INSTAGRAM_1"]
        if not slot1:
            slot1 = resolved["APIFY_API_TOKEN_INSTAGRAM"]

    return slot1.strip(), slot2.strip()


# P18: an Apify call must never hang forever. Before this, one stalled HTTP response
# blocked the whole scan (the client's own default `timeout_long` is 360s and the run poll
# has no overall deadline). These are the hard ceilings; env-overridable for ops.
# RUN 11b: a blank .env line means "use the default", not "crash at import".
APIFY_HTTP_TIMEOUT_SEC = env_int("APIFY_HTTP_TIMEOUT_SEC", 60, minimum=1)
APIFY_MAX_RETRIES = env_int("APIFY_MAX_RETRIES", 3, minimum=0)
APIFY_WAIT_TIMEOUT_SEC = env_int("APIFY_WAIT_TIMEOUT_SEC", 60, minimum=1)
APIFY_RUN_DEADLINE_SEC = env_int("APIFY_RUN_DEADLINE_SEC", 600, minimum=1)


class ApifyStallError(RuntimeError):
    """An Apify run or dataset fetch exceeded its hard deadline.

    Carries no token and no URL: only the actor, the phase and the seconds waited, so the
    caller can record a failure and move on to the next account.
    """

    def __init__(self, actor_id: str, phase: str, seconds: float):
        self.actor_id = actor_id
        self.phase = phase
        self.seconds = seconds
        super().__init__(
            f"Apify call stalled: actor={actor_id} phase={phase} after {seconds:.0f}s"
        )


def _run_with_deadline(fn, deadline_sec: int, actor_id: str, phase: str):
    """Run ``fn`` in a worker thread and give up after ``deadline_sec``.

    Python cannot cancel a blocked socket read, so the worker is a daemon thread: on a
    deadline the caller raises ApifyStallError and leaves the thread to die with the
    process instead of hanging the scan.
    """
    outcome: dict = {}

    def work():
        try:
            outcome["value"] = fn()
        except BaseException as exc:  # noqa: BLE001 - re-raised in the caller thread
            outcome["error"] = exc

    worker = threading.Thread(target=work, name=f"apify-{phase}", daemon=True)
    worker.start()
    worker.join(deadline_sec)
    if worker.is_alive():
        raise ApifyStallError(actor_id, phase, deadline_sec)
    if "error" in outcome:
        raise outcome["error"]
    return outcome.get("value")


def _get_client_for_token(token: str):
    if not token:
        raise ValueError("Apify API token is empty.")
    try:
        from apify_client import ApifyClient
    except ImportError:
        raise ImportError("apify-client required: pip install apify-client")
    # P18: bound every HTTP call. apify-client 3.x takes timedeltas (max_retries is kw-only
    # and there is no `timeout_secs`), apify-client 2.x takes plain seconds, and some 1.x
    # builds take neither, so each older signature is tried before the bare client.
    bounded = dict(
        max_retries=APIFY_MAX_RETRIES,
        timeout_short=timedelta(seconds=APIFY_HTTP_TIMEOUT_SEC),
        timeout_medium=timedelta(seconds=APIFY_HTTP_TIMEOUT_SEC),
        timeout_long=timedelta(seconds=max(APIFY_HTTP_TIMEOUT_SEC, 60)),
        timeout_max=timedelta(seconds=max(APIFY_HTTP_TIMEOUT_SEC, 60)),
    )
    try:
        return ApifyClient(token, **bounded)
    except TypeError:
        pass
    try:
        return ApifyClient(
            token,
            max_retries=APIFY_MAX_RETRIES,
            timeout_secs=APIFY_HTTP_TIMEOUT_SEC,
        )
    except TypeError:
        return ApifyClient(token)



_APIFY_QUOTA_MARKERS = (
    "not enough remaining usage",
    "monthly usage included in the free plan",
    "usage included in the free plan",
    "not enough usage",
    "insufficient credit",
    "credit exhausted",
    "quota exceeded",
    "usage limit exceeded",
    "monthly usage",
)


def is_apify_quota_error(error_or_text: object) -> bool:
    """True for the Apify credit/usage exhaustion errors the account has hit.

    ``ApifyApiError`` exposes ``status_code`` and puts the API message in ``str()``;
    by the time the ingest loop sees it, only the message text may remain.
    """
    status = getattr(error_or_text, "status_code", None) or getattr(error_or_text, "status", None)
    text = str(error_or_text or "").lower()
    if status == 402:
        return True
    return any(marker in text for marker in _APIFY_QUOTA_MARKERS)


def _field(obj, attribute: str, key: str):
    """Read one field from an apify-client model or a plain dict."""
    value = getattr(obj, attribute, None)
    if value is None and isinstance(obj, dict):
        value = obj.get(key)
    return value


def _charged_event_cost(detail) -> float | None:
    """The pay-per-event total Apify reports for a run, or None.

    ``usage_total_usd`` can still be 0.0 at call time while the charged events are
    already final, so the event counts and their prices are the reliable total.
    """
    counts = _field(detail, "charged_event_counts", "chargedEventCounts")
    pricing = _field(detail, "pricing_info", "pricingInfo")
    per_event = _field(pricing, "pricing_per_event", "pricingPerEvent")
    events = _field(per_event, "actor_charge_events", "actorChargeEvents")
    if not isinstance(counts, dict) or not isinstance(events, dict):
        return None
    total = 0.0
    for name, count in counts.items():
        price = _field(events.get(name), "event_price_usd", "eventPriceUsd")
        try:
            total += float(count) * float(price)
        except (TypeError, ValueError):
            continue
    return total or None


def _call_actor_with_failover(
    workload: str,
    actor_id: str,
    run_input: dict,
    run_meta: dict | None = None,
) -> list[dict]:
    """Executes an Apify actor with automatic failover from Slot 1 to Slot 2
    upon encountering rate limits (429), auth issues (401/403), or quota exhaustion.

    ``run_meta`` (optional) is filled with the slot used, the item count and the
    run cost when Apify reports one (never a made-up 0).
    """
    slot1, slot2 = _get_tokens(workload)
    if not slot1 and not slot2:
        raise ValueError(f"No Apify token configured for workload: {workload}. Check Settings -> API Keys.")

    tokens_to_try = []
    if slot1:
        tokens_to_try.append(("Slot 1", slot1))
    if slot2 and slot2 != slot1:
        tokens_to_try.append(("Slot 2", slot2))

    last_error = None
    for slot_name, token in tokens_to_try:
        try:
            client = _get_client_for_token(token)
            print(f"  [Apify] Running {actor_id} ({workload} via {slot_name})...")
            started = _time.monotonic()
            # P18: the actor call and the dataset fetch each run under a hard deadline, so a
            # stalled response raises ApifyStallError instead of blocking the scan forever.
            run = _run_with_deadline(
                lambda: client.actor(actor_id).call(
                    run_input=run_input,
                    wait_duration=timedelta(seconds=APIFY_WAIT_TIMEOUT_SEC),
                ),
                APIFY_RUN_DEADLINE_SEC,
                actor_id,
                "actor-call",
            )
            dataset_id = getattr(run, "default_dataset_id", None) or (
                run.get("defaultDatasetId") if isinstance(run, dict) else None
            )
            if run_meta is not None:
                run_id = getattr(run, "id", None) or (
                    run.get("id") if isinstance(run, dict) else None
                )
                run_meta["slot"] = slot_name
                run_meta["workload"] = workload
                run_meta["actor_id"] = actor_id
                run_meta["run_id"] = run_id
                cost = getattr(run, "usage_total_usd", None)
                if cost is None and isinstance(run, dict):
                    cost = run.get("usageTotalUsd")
                # P18: the actor-call response does not always carry usage; read the run
                # detail so every actor run's cost reaches the check's recorded total.
                # A pay-per-event actor can return 0.0 at call time (compute only) while
                # the final run detail carries the event charges, so always prefer the
                # larger detail value instead of only filling a missing one.
                detail = None
                if run_id:
                    try:
                        detail = client.run(run_id).get()
                        detail_cost = getattr(detail, "usage_total_usd", None)
                        if detail_cost is None and isinstance(detail, dict):
                            detail_cost = detail.get("usageTotalUsd")
                        event_cost = _charged_event_cost(detail)
                        if event_cost is not None and (
                            detail_cost is None or event_cost > detail_cost
                        ):
                            detail_cost = event_cost
                        if detail_cost is not None and (
                            cost is None or float(detail_cost) > float(cost)
                        ):
                            cost = detail_cost
                    except Exception:
                        pass
                run_meta["cost_usd"] = cost
                run_meta["elapsed_sec"] = round(_time.monotonic() - started, 1)
                raw_started = getattr(run, "started_at", None) or (
                    run.get("startedAt") if isinstance(run, dict) else None
                )
                raw_finished = getattr(run, "finished_at", None) or (
                    run.get("finishedAt") if isinstance(run, dict) else None
                )
                if raw_started is None and detail is not None:
                    raw_started = getattr(detail, "started_at", None) or (
                        detail.get("startedAt") if isinstance(detail, dict) else None
                    )
                if raw_finished is None and detail is not None:
                    raw_finished = getattr(detail, "finished_at", None) or (
                        detail.get("finishedAt") if isinstance(detail, dict) else None
                    )
                for meta_key, raw_ts in (("started_at", raw_started), ("finished_at", raw_finished)):
                    if isinstance(raw_ts, datetime):
                        ts_utc = raw_ts.astimezone(timezone.utc) if raw_ts.tzinfo else raw_ts.replace(tzinfo=timezone.utc)
                        run_meta[meta_key] = ts_utc.isoformat().replace("+00:00", "Z")
                    elif isinstance(raw_ts, str) and raw_ts.strip():
                        run_meta[meta_key] = raw_ts.strip()
                    else:
                        run_meta[meta_key] = None
            if dataset_id:
                items = _run_with_deadline(
                    lambda: list(client.dataset(dataset_id).iterate_items()),
                    APIFY_RUN_DEADLINE_SEC,
                    actor_id,
                    "dataset-fetch",
                )
                if run_meta is not None:
                    run_meta["items"] = len(items)
                return items
            if run_meta is not None:
                run_meta["items"] = 0
            return []
        except Exception as e:
            last_error = e
            err_str = str(e).lower()
            status_code = getattr(e, "status_code", None) or getattr(e, "status", None)
            is_failover_err = (
                status_code in (401, 402, 403, 429)
                or any(k in err_str for k in ("rate limit", "compute units", "usage limit", "quota", "unauthorized", "forbidden"))
            )
            if is_failover_err and slot_name == "Slot 1" and len(tokens_to_try) > 1:
                print(f"  [Apify Failover] Slot 1 for '{workload}' encountered {e}. Retrying seamlessly with Slot 2...")
                continue
            else:
                raise e

    if last_error:
        raise last_error
    return []


def _call_actor_with_progress(
    workload: str,
    actor_id: str,
    run_input: dict,
    run_meta: dict | None = None,
    *,
    poll_interval_sec: float = 3.0,
    run_deadline_sec: int | None = None,
    dataset_deadline_sec: int | None = None,
    expected_items: int | None = None,
    on_progress: Callable[[int], None] | None = None,
) -> list[dict]:
    """Start an Apify run asynchronously, poll it, then read the dataset.

    This exists for Trends ONLY: the banner needs a real item count while the run is
    collecting, which a single blocking ``actor().call()`` cannot provide.
    ``_call_actor_with_failover`` is untouched, so no competitor path changes.

    Differences from ``_call_actor_with_failover`` that matter:

    * ``client.actor(id).start()`` instead of ``.call()``, so the caller keeps control
      of the wait. ``APIFY_WAIT_TIMEOUT_SEC`` (60 s) is not used at all here.
    * The run is polled every ``poll_interval_sec`` for its status and the dataset is
      polled for its real ``item_count``; ``on_progress`` receives that count.
    * The final dataset read happens ONLY after a TERMINAL status
      (SUCCEEDED / FAILED / ABORTED / TIMED-OUT). ``call(wait_duration=60)`` could
      return a still-RUNNING run whose dataset holds partial items; this path cannot.
    * On an exceeded deadline the Apify run is ABORTED, then the items already
      written into its dataset are read. A partial set is returned with
      ``run_meta["partial"] = True`` and a note; ``ApifyStallError`` is raised only
      when nothing was collected, so a slow run never spends forever and never
      discards paid results.
    * Failover uses the SAME Slot 1 -> Slot 2 token pair and the SAME error classes as
      ``_call_actor_with_failover`` (see ``_is_failover_error``).

    ``run_meta`` is filled exactly as before (slot, workload, actor_id, run_id,
    cost_usd including the charged-event logic, elapsed_sec, items).
    """
    from trends.constants import TRENDS_RUN_DEADLINE_SEC

    slot1, slot2 = _get_tokens(workload)
    if not slot1 and not slot2:
        raise ValueError(f"No Apify token configured for workload: {workload}. Check Settings -> API Keys.")

    tokens_to_try = []
    if slot1:
        tokens_to_try.append(("Slot 1", slot1))
    if slot2 and slot2 != slot1:
        tokens_to_try.append(("Slot 2", slot2))

    deadline = int(run_deadline_sec or TRENDS_RUN_DEADLINE_SEC)
    dataset_deadline = int(dataset_deadline_sec or APIFY_RUN_DEADLINE_SEC)
    interval = max(0.5, float(poll_interval_sec))

    last_error = None
    for slot_name, token in tokens_to_try:
        client = None
        run_client = None
        dataset_id = None
        try:
            client = _get_client_for_token(token)
            print(f"  [Apify] Starting {actor_id} ({workload} via {slot_name})...")
            started = _time.monotonic()

            # 1. Start. Bounded by its own request deadline so a stalled POST cannot
            #    block the scan; the run itself then proceeds on Apify's side.
            run = _run_with_deadline(
                lambda: client.actor(actor_id).start(run_input=run_input),
                APIFY_RUN_DEADLINE_SEC,
                actor_id,
                "actor-start",
            )
            run_id = getattr(run, "id", None) or (run.get("id") if isinstance(run, dict) else None)
            dataset_id = getattr(run, "default_dataset_id", None) or (
                run.get("defaultDatasetId") if isinstance(run, dict) else None
            )

            if run_meta is not None:
                run_meta["slot"] = slot_name
                run_meta["workload"] = workload
                run_meta["actor_id"] = actor_id
                run_meta["run_id"] = run_id

            if not run_id or not dataset_id:
                raise RuntimeError(f"Apify did not return a run for {actor_id}")

            run_client = client.run(run_id)

            # 2. Poll to a TERMINAL status. This is the guarantee the old blocking
            #    call lacked: no dataset is read while the run is still going.
            final = _poll_run_until_terminal(
                client,
                run_client,
                dataset_id,
                actor_id=actor_id,
                interval=interval,
                deadline_sec=deadline,
                started=started,
                on_progress=on_progress,
            )

            # 3. Terminal: record cost from the FINAL run detail (usage_total_usd can
            #    be 0.0 at start time for pay-per-event actors, so the charged events
            #    are preferred when larger - the same rule as the blocking path).
            if run_meta is not None:
                cost = getattr(final, "usage_total_usd", None)
                if cost is None and isinstance(final, dict):
                    cost = final.get("usageTotalUsd")
                event_cost = _charged_event_cost(final)
                if event_cost is not None and (cost is None or event_cost > cost):
                    cost = event_cost
                run_meta["cost_usd"] = cost
                run_meta["elapsed_sec"] = round(_time.monotonic() - started, 1)

            status = _run_status(final)
            if status in ("FAILED", "ABORTED", "TIMED-OUT"):
                # A terminal-but-unsuccessful run is a real failure: the dataset may
                # hold a partial set that must NOT be stored as a successful scan.
                raise RuntimeError(
                    f"Apify run {run_id} ended {status}"
                    + (f": {_run_status_message(final)}" if _run_status_message(final) else "")
                )

            # 4. The dataset is only read now, and finishes what the poll counted.
            items = _run_with_deadline(
                lambda: list(client.dataset(dataset_id).iterate_items()),
                dataset_deadline,
                actor_id,
                "dataset-fetch",
            )
            if on_progress is not None:
                try:
                    on_progress(len(items))
                except Exception:
                    pass
            if run_meta is not None:
                run_meta["items"] = len(items)
            return items
        except Exception as e:
            last_error = e
            # A run that will not finish must not keep spending: abort before the
            # failover decision, so Slot 2 does not run alongside Slot 1. Then keep
            # whatever the abort left in the dataset. Those items were paid for and
            # a 120-reel scan can easily have collected most of them before the
            # deadline; only a genuinely empty dataset is a stall.
            if isinstance(e, ApifyStallError):
                if run_client is not None:
                    _abort_run_quietly(run_client, actor_id)
                if client is not None and dataset_id:
                    try:
                        items = _run_with_deadline(
                            lambda: list(client.dataset(dataset_id).iterate_items()),
                            dataset_deadline,
                            actor_id,
                            "dataset-partial",
                        )
                    except Exception:  # noqa: BLE001 - the stall is the real error
                        items = []
                    if items:
                        expected = int(expected_items or len(items))
                        if on_progress is not None:
                            try:
                                on_progress(len(items))
                            except Exception:
                                pass
                        if run_meta is not None:
                            run_meta["items"] = len(items)
                            run_meta["partial"] = True
                            run_meta["note"] = (
                                f"Collected {len(items)} of {expected} reels "
                                "before the time limit"
                            )
                        logger.warning(
                            "Apify run for %s hit its deadline; kept %d of %d "
                            "collected items",
                            actor_id,
                            len(items),
                            expected,
                        )
                        return items
            if (
                _is_failover_error(e)
                and slot_name == "Slot 1"
                and len(tokens_to_try) > 1
            ):
                print(f"  [Apify Failover] Slot 1 for '{workload}' encountered {e}. Retrying seamlessly with Slot 2...")
                continue
            raise e

    if last_error:
        raise last_error
    return []


def _run_status(run) -> str:
    value = getattr(run, "status", None)
    if value is None and isinstance(run, dict):
        value = run.get("status")
    return str(value or "").upper().replace("_", "-")


def _run_status_message(run) -> str | None:
    value = getattr(run, "status_message", None)
    if value is None and isinstance(run, dict):
        value = run.get("statusMessage")
    text = str(value or "").strip()
    return text or None


TERMINAL_RUN_STATUSES = ("SUCCEEDED", "FAILED", "ABORTED", "TIMED-OUT")


def _poll_run_until_terminal(
    client,
    run_client,
    dataset_id: str,
    *,
    actor_id: str,
    interval: float,
    deadline_sec: int,
    started: float,
    on_progress=None,
):
    """Poll the run until a terminal status; raise ApifyStallError past the deadline."""
    last = None
    while True:
        last = _run_with_deadline(
            lambda: run_client.get(),
            APIFY_RUN_DEADLINE_SEC,
            actor_id,
            "run-poll",
        )
        if _run_status(last) in TERMINAL_RUN_STATUSES:
            return last

        # The REAL collected count, from the dataset the run is writing into.
        # Best-effort: a failed statistics read must never end the poll.
        if on_progress is not None:
            try:
                info = _run_with_deadline(
                    lambda: client.dataset(dataset_id).get(),
                    APIFY_HTTP_TIMEOUT_SEC,
                    actor_id,
                    "dataset-poll",
                )
                count = getattr(info, "item_count", None)
                if count is None and isinstance(info, dict):
                    count = info.get("itemCount")
                if count is not None:
                    on_progress(int(count))
            except Exception:
                pass

        if _time.monotonic() - started > deadline_sec:
            raise ApifyStallError(actor_id, "run-poll", deadline_sec)
        _time.sleep(interval)


def _abort_run_quietly(run_client, actor_id: str) -> None:
    """Stop a run that will not be used. Never raises, never prints a token."""
    try:
        _run_with_deadline(lambda: run_client.abort(), APIFY_HTTP_TIMEOUT_SEC, actor_id, "run-abort")
        print(f"  [Apify] Aborted the stalled run for {actor_id} so it stops spending.")
    except Exception as exc:  # noqa: BLE001 - an abort failure is not the scan's error
        print(f"  [Apify] Could not abort the stalled run for {actor_id}: {type(exc).__name__}")


def _is_failover_error(error: BaseException) -> bool:
    """The Slot 1 -> Slot 2 trigger, identical to ``_call_actor_with_failover``."""
    status_code = getattr(error, "status_code", None) or getattr(error, "status", None)
    err_str = str(error).lower()
    return bool(
        status_code in (401, 402, 403, 429)
        or any(k in err_str for k in ("rate limit", "compute units", "usage limit", "quota", "unauthorized", "forbidden"))
    )


def _parse_duration_to_seconds(raw) -> int | None:
    if raw is None:
        return None
    if isinstance(raw, (int, float)):
        return int(raw)
    raw_str = str(raw).strip()
    if not raw_str:
        return None

    if raw_str.startswith("PT"):
        hours = re.search(r"(\d+)H", raw_str)
        mins = re.search(r"(\d+)M", raw_str)
        secs = re.search(r"(\d+)S", raw_str)
        total = 0
        if hours:
            total += int(hours.group(1)) * 3600
        if mins:
            total += int(mins.group(1)) * 60
        if secs:
            total += int(secs.group(1))
        return total if total > 0 else None

    if ":" in raw_str:
        parts = raw_str.split(":")
        try:
            if len(parts) == 2:
                return int(parts[0]) * 60 + int(parts[1])
            if len(parts) == 3:
                return int(parts[0]) * 3600 + int(parts[1]) * 60 + int(parts[2])
        except ValueError:
            pass

    try:
        return int(float(raw_str))
    except (ValueError, TypeError):
        return None


def _first_present(item: dict, keys: tuple[str, ...]):
    """The first key that is actually present, so a real 0 is not skipped."""
    if not isinstance(item, dict):
        return None
    for key in keys:
        if key in item and item.get(key) is not None:
            return item.get(key)
    return None


def _count_or_none(value) -> int | None:
    """A public count as an int, or None when it is missing or negative (P6 STEP 1b).

    Instagram sends -1 for hidden likes and disabled comments. A missing count is
    unknown, not zero, so both become None; a real 0 stays 0.
    """
    if value is None or isinstance(value, bool):
        return None
    try:
        number = int(value)
    except (TypeError, ValueError):
        try:
            number = int(float(value))
        except (TypeError, ValueError):
            return None
    return number if number >= 0 else None


def _canonical_post_url(url: str) -> str:
    """P9 STEP 3c: one URL per post, or a re-scan cannot match the stored row.

    The Facebook Reels actor returns the same reel as ``facebook.com/reel/<id>/`` on one
    run and ``www.facebook.com/reel/<id>/`` (no trailing slash) on the next. Keyed by the
    exact string, that wrote a second row: the 67 in-window Facebook reels with no media
    were all these duplicates. Only Facebook is touched; other platforms keep their URL.
    """
    text = str(url or "").strip()
    if not text:
        return text
    lowered = text.lower()
    if "facebook.com/" not in lowered:
        return text
    text = re.sub(r"^https?://(?:www\.|m\.|web\.)?facebook\.com", "https://www.facebook.com", text, flags=re.I)
    if "?" in text:
        text = text.split("?", 1)[0]
    return text.rstrip("/") + "/"

def _http_urls(values) -> list[str]:
    """Ordered, de-duplicated http(s) URLs from a list of strings/objects."""
    out: list[str] = []
    for value in values or []:
        if isinstance(value, dict):
            value = value.get("url") or value.get("src") or value.get("uri")
        text = str(value or "").strip()
        if text.startswith("http") and text not in out:
            out.append(text)
    return out


def _caption_hashtags(caption) -> list[str]:
    return [tag.strip("#") for tag in str(caption or "").split() if tag.startswith("#")]


def _normalize_instagram(item: dict, competitor_name: str) -> dict:
    timestamp = item.get("timestamp")
    type_raw = str(item.get("type") or "")
    product_type = str(item.get("productType") or "")
    images = _http_urls(item.get("images") or [])
    child_images = _http_urls([
        child.get("displayUrl") for child in (item.get("childPosts") or []) if isinstance(child, dict)
    ])
    ordered = images or child_images
    is_video = type_raw == "Video" or product_type == "clips" or bool(item.get("videoUrl")) or bool(item.get("isVideo"))
    if type_raw == "Sidecar" or product_type == "carousel_container" or len(ordered) > 1:
        media_type = "carousel"
    elif is_video:
        media_type = "reel"
    elif type_raw == "Image" or item.get("displayUrl"):
        media_type = "photo"
    else:
        media_type = "post"
    thumbnail = item.get("displayUrl") or (ordered[0] if ordered else None)
    media_urls = ordered if media_type in ("carousel", "photo") else []
    if media_type == "photo" and not media_urls and thumbnail:
        media_urls = [thumbnail]
    duration = _parse_duration_to_seconds(item.get("videoDuration"))
    if media_type in ("photo", "carousel", "post"):
        duration = None
    caption = str(item.get("caption") or "")
    tags = [str(tag).strip("#") for tag in (item.get("hashtags") or []) if str(tag).strip("#")]
    for tag in _caption_hashtags(caption):
        if tag not in tags:
            tags.append(tag)
    # W7: keep the platform's own identifier so a re-fetch maps onto the same row.
    # The uuid stays as the local primary key for rows without one.
    source_id = external_id("instagram", item)
    return {
        "id": str(uuid.uuid4()),
        "external_id": source_id,
        "platform": "instagram",
        "competitor_name": competitor_name,
        "post_url": item.get("url") or f"https://www.instagram.com/p/{item.get('shortCode', '')}/",
        "post_date": str(timestamp or "")[:10],
        "posted_at": timestamp or None,
        # The classifier owns content_type; the media tile uses media_type.
        "content_type": None,
        "media_type": media_type,
        "thumbnail_url": thumbnail,
        "media_urls": media_urls,
        "preview_cache_key": None,
        "preview_cache_url": None,
        "duration_seconds": duration,
        "views": _count_or_none(_first_present(item, ("videoViewCount", "videoPlayCount", "viewsCount", "playCount"))),
        "likes": _count_or_none(item.get("likesCount")),
        "comments": _count_or_none(item.get("commentsCount")),
        "shares": None,
        "saves": None,
        "caption": caption[:500],
        "hashtags": json.dumps(tags),
    }


def _parse_tiktok_timestamp(item: dict) -> str | None:
    iso = item.get("createTimeISO")
    if iso:
        return str(iso)
    raw = item.get("createTime")
    if raw is None:
        return None
    try:
        return datetime.fromtimestamp(int(raw), tz=timezone.utc).isoformat()
    except (ValueError, TypeError, OSError):
        return None


def _normalize_tiktok(item: dict, competitor_name: str) -> dict:
    stats = item.get("stats") or item.get("statistics") or item
    posted_at = _parse_tiktok_timestamp(item)
    video_meta = item.get("videoMeta") if isinstance(item.get("videoMeta"), dict) else {}
    slides = _http_urls([
        (entry.get("downloadLink") or entry.get("tiktokLink"))
        for entry in (item.get("slideshowImageLinks") or [])
        if isinstance(entry, dict)
    ])
    is_slideshow = bool(item.get("isSlideshow"))
    if is_slideshow:
        media_type = "carousel" if len(slides) > 1 else "photo"
        media_urls = slides
        thumbnail = slides[0] if slides else (video_meta.get("coverUrl") or video_meta.get("originalCoverUrl"))
        duration = None
    else:
        media_type = "reel"
        media_urls = []
        thumbnail = video_meta.get("coverUrl") or video_meta.get("originalCoverUrl")
        duration = _parse_duration_to_seconds(video_meta.get("duration") or item.get("duration"))
    # P5 STEP 2: the actor returns the caption in `text`; `desc` was the wrong field.
    caption = item.get("text") or item.get("desc") or item.get("title") or ""
    tags = []
    for tag in item.get("hashtags") or item.get("challenges") or item.get("textExtra") or []:
        if isinstance(tag, dict):
            name = tag.get("hashtagName") or tag.get("title") or tag.get("name")
            if name:
                tags.append(str(name))
        elif tag:
            tags.append(str(tag))
    for tag in _caption_hashtags(caption):
        if tag not in tags:
            tags.append(tag)
    return {
        "id": str(uuid.uuid4()),
        "platform": "tiktok",
        "competitor_name": competitor_name,
        "post_url": item.get("webVideoUrl") or item.get("shareUrl"),
        "post_date": (posted_at or "")[:10],
        "posted_at": posted_at,
        "content_type": None,
        "media_type": media_type,
        "thumbnail_url": thumbnail,
        "media_urls": media_urls,
        "preview_cache_key": None,
        "preview_cache_url": None,
        "duration_seconds": duration,
        "views": _count_or_none(_first_present(stats, ("playCount", "play_count"))),
        "likes": _count_or_none(_first_present(stats, ("diggCount", "digg_count"))),
        "comments": _count_or_none(_first_present(stats, ("commentCount", "comment_count"))),
        "shares": _count_or_none(_first_present(stats, ("shareCount", "share_count"))),
        "saves": _count_or_none(_first_present(stats, ("collectCount", "collect_count"))),
        "caption": str(caption)[:500],
        "hashtags": json.dumps(tags),
    }


def _normalize_youtube(item: dict, competitor_name: str) -> dict:
    vid_id = item.get("id") or item.get("videoId")
    if not vid_id and item.get("url"):
        m = re.search(r"(?:v=|\/shorts\/|youtu\.be\/)([a-zA-Z0-9_-]{11})", str(item.get("url")))
        if m:
            vid_id = m.group(1)

    url = item.get("url") or (f"https://www.youtube.com/watch?v={vid_id}" if vid_id else None)
    posted_at = item.get("publishedAt") or item.get("date") or item.get("uploadDate") or None
    duration = _parse_duration_to_seconds(item.get("duration") or item.get("durationSeconds"))

    raw_tags = item.get("tags") or []
    if isinstance(raw_tags, str):
        raw_tags = [t.strip() for t in raw_tags.split(",") if t.strip()]

    title = str(item.get("title") or "")
    desc = str(item.get("description") or item.get("text") or "")
    caption = f"{title}\n{desc}".strip()[:500] if title or desc else ""
    url_text = str(url or "")
    is_short = bool(item.get("isShort")) or "/shorts/" in url_text
    is_stream = (
        bool(item.get("isLive"))
        or str(item.get("liveBroadcastContent") or "").lower() == "live"
        or str(item.get("type") or "").lower() == "stream"
    )
    media_type = "short" if is_short else ("stream" if is_stream else "video")
    thumbnails = item.get("thumbnails") if isinstance(item.get("thumbnails"), dict) else {}
    thumbnail = (
        item.get("thumbnailUrl")
        or item.get("thumbnail")
        or ((thumbnails.get("high") or {}).get("url") if isinstance(thumbnails.get("high"), dict) else None)
        or ((thumbnails.get("default") or {}).get("url") if isinstance(thumbnails.get("default"), dict) else None)
    )

    return {
        "id": str(uuid.uuid4()),
        "platform": "youtube",
        "competitor_name": competitor_name,
        "post_url": url,
        "post_date": str(posted_at or "")[:10] if posted_at else None,
        "posted_at": str(posted_at) if posted_at else None,
        "content_type": None,
        "media_type": media_type,
        "thumbnail_url": thumbnail,
        "media_urls": [],
        "preview_cache_key": None,
        "preview_cache_url": None,
        "duration_seconds": duration,
        "views": _count_or_none(_first_present(item, ("viewCount", "views"))),
        "likes": _count_or_none(_first_present(item, ("likesCount", "likes", "likeCount"))),
        "comments": _count_or_none(_first_present(item, ("commentsCount", "comments"))),
        "shares": None,
        "saves": None,
        "caption": caption,
        "hashtags": json.dumps(raw_tags),
    }


def _normalize_facebook(item: dict, competitor_name: str) -> dict:
    raw_time = item.get("time") or item.get("publishedAt") or item.get("date") or item.get("timestamp")
    posted_at = None
    if raw_time:
        try:
            if isinstance(raw_time, (int, float)):
                posted_at = datetime.fromtimestamp(int(raw_time), tz=timezone.utc).isoformat()
            else:
                posted_at = str(raw_time)
        except Exception:
            posted_at = str(raw_time)

    duration = _parse_duration_to_seconds(item.get("duration") or item.get("videoDuration"))
    text = str(item.get("text") or item.get("message") or item.get("caption") or item.get("description") or "")
    # P6 STEP 1c: the Reels actor reports the reel URL as topLevelReelUrl/shareable_url;
    # its topLevelUrl can be a collection URL ending in /posts/undefined/ and is not a post.
    top_level_url = str(item.get("topLevelUrl") or "")
    if "/posts/undefined" in top_level_url:
        top_level_url = ""
    url = (
        item.get("url")
        or item.get("postUrl")
        or item.get("videoUrl")
        or item.get("link")
        or item.get("topLevelReelUrl")
        or item.get("shareable_url")
        or top_level_url
    )
    media = item.get("media") if isinstance(item.get("media"), list) else []
    media_thumbs = _http_urls([
        (entry.get("thumbnail") or ((entry.get("thumbnailImage") or {}).get("uri")))
        for entry in media if isinstance(entry, dict)
    ])
    video_obj = item.get("video") if isinstance(item.get("video"), dict) else {}
    thumbnail = (
        (media_thumbs[0] if media_thumbs else None)
        or video_obj.get("first_frame_thumbnail")
        or item.get("coverUrl")
        or item.get("image_url")
    )
    is_video = bool(item.get("isVideo")) or bool(video_obj) or any(
        str((entry or {}).get("__typename") or "") == "Video" for entry in media if isinstance(entry, dict)
    )
    if "/reel/" in str(url or ""):
        media_type = "reel"
    elif is_video:
        media_type = "video"
    elif len(media_thumbs) > 1:
        media_type = "carousel"
    elif media_thumbs or thumbnail:
        media_type = "photo"
    else:
        media_type = "post"
    media_urls = media_thumbs if media_type in ("photo", "carousel") else []
    if media_type == "photo" and not media_urls and thumbnail:
        media_urls = [thumbnail]
    ms = video_obj.get("playable_duration_in_ms")
    if ms is None and media:
        first_media = media[0] if isinstance(media[0], dict) else {}
        ms = first_media.get("playable_duration_in_ms")
    if ms is not None:
        try:
            duration = max(0, round(int(ms) / 1000))
        except (TypeError, ValueError):
            pass

    return {
        "id": str(uuid.uuid4()),
        "platform": "facebook",
        "competitor_name": competitor_name,
        "post_url": _canonical_post_url(url),
        "post_date": (posted_at or "")[:10],
        "posted_at": posted_at,
        "content_type": None,
        "media_type": media_type,
        "thumbnail_url": thumbnail,
        "media_urls": media_urls,
        "preview_cache_key": None,
        "preview_cache_url": None,
        "duration_seconds": duration,
        "views": _count_or_none(_first_present(item, (
            "viewsCount", "videoPostViewCount", "playCountRounded", "play_count_reduced",
            "playCount", "viewCount", "views", "videoPlayCount",
        ))),
        "likes": _count_or_none(_first_present(item, (
            "likes", "reactionLikeCount", "likesCount", "reactions", "reactionsCount",
            "topReactionsCount",
        ))),
        "comments": _count_or_none(_first_present(item, ("comments", "commentsCount"))),
        "shares": _count_or_none(_first_present(item, ("shares", "sharesCount"))),
        "saves": None,
        "caption": text[:500],
        "hashtags": json.dumps(_caption_hashtags(text)),
    }


# P4.1 STEP 3: the named numbers we want out of an ad item. A value the actor does
# not send stays None (never 0), and the raw value is kept as the actor wrote it.
AD_METRIC_KEYS = {
    "likes": ("likes", "likesCount", "like_count", "reactions", "reactionsCount"),
    "comments": ("comments", "commentsCount", "comment_count"),
    "shares": ("shares", "sharesCount", "share_count"),
    "views": ("views", "video_views", "videoViews", "playCount", "viewCount", "videoPlayCount"),
    "impressions": ("impressions", "impressions_text", "impressionsText"),
    "reach": ("reach", "reach_estimate", "reachEstimate"),
}


def _spend_bounds(item: dict) -> tuple:
    """(lower, upper, currency) from whatever shape the actor uses; None when absent."""
    raw = item.get("spend") if item.get("spend") is not None else item.get("spend_range")
    if isinstance(raw, dict):
        return (
            raw.get("lower_bound") or raw.get("lower"),
            raw.get("upper_bound") or raw.get("upper"),
            raw.get("currency"),
        )
    if raw in (None, ""):
        return None, None, None
    return None, str(raw), item.get("currency") or None


def ad_metrics(item: dict) -> dict:
    """Every numeric field of one ad item, with the wanted names normalised.

    A missing value is None, never 0. The complete item is stored separately as
    raw_json, so nothing the actor sends is lost.
    """
    metrics: dict = {}
    consumed: set[str] = set()
    for name, candidates in AD_METRIC_KEYS.items():
        metrics[name] = None
        for key in candidates:
            if key in item and item.get(key) not in (None, ""):
                metrics[name] = item.get(key)
                consumed.add(key)
                break
    # P4.1 A2: the Meta actor wraps the disclosure in impressionsWithIndex; it is
    # promoted only when the text is actually there (LK ads have impressionsText None).
    index = item.get("impressionsWithIndex")
    if isinstance(index, dict):
        text = index.get("impressionsText")
        if text not in (None, "") and metrics["impressions"] is None:
            metrics["impressions"] = text
        consumed.add("impressionsWithIndex")
    lower, upper, currency = _spend_bounds(item)
    metrics["spend_lower"] = lower
    metrics["spend_upper"] = upper
    metrics["spend_currency"] = currency
    consumed.update({"spend", "spend_range", "currency"})
    # Every other top-level number keeps its own name (nothing is dropped).
    for key, value in item.items():
        if key in consumed or isinstance(value, bool):
            continue
        if isinstance(value, (int, float)):
            metrics.setdefault(key, value)
    return metrics


def _ad_page_identity(item: dict) -> tuple[str | None, str | None]:
    """(page id, page name) as the ad library reports them."""
    page_id = (
        item.get("pageId") or item.get("pageID") or item.get("page_id")
        or item.get("advertiser_id")
    )
    page_info = item.get("pageInfo") if isinstance(item.get("pageInfo"), dict) else {}
    page_name = (
        item.get("pageName")
        or item.get("page_name")
        or item.get("advertiser_name")
        or item.get("brand_name")
        or page_info.get("name")
    )
    return (
        str(page_id).strip() if page_id not in (None, "") else None,
        str(page_name).strip() if page_name not in (None, "") else None,
    )


def _epoch_to_date(value) -> str | None:
    """The Meta ad library sends startDate/endDate as unix seconds."""
    if value in (None, ""):
        return None
    try:
        number = float(value)
    except (TypeError, ValueError):
        text = str(value).strip()
        return text[:10] if len(text) >= 10 else None
    try:
        return datetime.fromtimestamp(number, tz=timezone.utc).date().isoformat()
    except (OverflowError, OSError, ValueError):
        return None


def _meta_snapshot(item: dict) -> dict:
    snapshot = item.get("snapshot")
    return snapshot if isinstance(snapshot, dict) else {}


def _meta_ad_text(item: dict, snapshot: dict) -> str | None:
    """snapshot.body.text first (the real payload), then the older keys."""
    body = snapshot.get("body")
    if isinstance(body, dict) and str(body.get("text") or "").strip():
        return str(body["text"]).strip()
    legacy = item.get("ad_creative_bodies") or item.get("ad_creative_body") or item.get("text") or item.get("caption")
    if isinstance(legacy, list):
        joined = "\n".join(str(part) for part in legacy if part)
        return joined.strip() or None
    return (str(legacy).strip() or None) if legacy else None


def _meta_cta(item: dict, snapshot: dict) -> str | None:
    """CTA text, else the CTA type. No default: absent stays NULL."""
    for candidate in (
        snapshot.get("ctaText"),
        item.get("ad_creative_link_caption"),
        item.get("cta_text"),
        item.get("call_to_action"),
        item.get("cta"),
        snapshot.get("ctaType"),
    ):
        if candidate not in (None, ""):
            return str(candidate).strip()[:50] or None
    return None


def _meta_format(item: dict, snapshot: dict) -> str | None:
    """image / video / carousel from the payload. Never a default."""
    declared = snapshot.get("displayFormat") or item.get("display_format") or item.get("format")
    if declared not in (None, ""):
        return str(declared).strip().lower()[:20] or None
    if snapshot.get("videos") or item.get("video_hd_url") or item.get("video_sd_url") or item.get("is_video"):
        return "video"
    if snapshot.get("cards") or item.get("cards"):
        return "carousel"
    if snapshot.get("images") or item.get("image_url") or item.get("resized_image_url"):
        return "image"
    return None


def _meta_publishers(item: dict, snapshot: dict) -> list[str]:
    """The real publisher list, lower-cased. No default pair."""
    raw = item.get("publisherPlatform") or item.get("publisher_platforms") or snapshot.get("publisherPlatform")
    if isinstance(raw, str):
        raw = [raw]
    if not isinstance(raw, (list, tuple)):
        return []
    seen: list[str] = []
    for value in raw:
        name = str(value or "").strip().lower()
        if name and name not in seen:
            seen.append(name)
    return seen

def _normalize_meta_ad(item: dict, competitor_name: str, country: str | None = None) -> dict:
    ad_archive_id = str(
        item.get("adArchiveId") or item.get("adArchiveID") or item.get("adId")
        or item.get("id") or item.get("ad_archive_id") or ""
    )
    page_id, page_name = _ad_page_identity(item)
    snapshot = _meta_snapshot(item)

    ad_text = _meta_ad_text(item, snapshot)
    cta = _meta_cta(item, snapshot)
    ad_format = _meta_format(item, snapshot)
    publishers = _meta_publishers(item, snapshot)
    variants = item.get("collationCount")
    if variants is None:
        variants = snapshot.get("collationCount")

    creative_urls = []
    for value in (snapshot.get("images") or []):
        if isinstance(value, dict):
            value = value.get("originalImageUrl") or value.get("url")
        if isinstance(value, str) and value.startswith("http"):
            creative_urls.append(value)
    for value in (snapshot.get("videos") or []):
        if isinstance(value, dict):
            value = value.get("videoHdUrl") or value.get("videoSdUrl") or value.get("url")
        if isinstance(value, str) and value.startswith("http"):
            creative_urls.append(value)
    for k in ("snapshot_url", "video_sd_url", "video_hd_url", "resized_image_url", "original_image_url", "image_url"):
        val = item.get(k)
        if val and isinstance(val, str) and val.startswith("http"):
            creative_urls.append(val)
    if isinstance(item.get("cards"), list):
        for card in item["cards"]:
            if isinstance(card, dict) and card.get("image_url"):
                creative_urls.append(card["image_url"])

    reach_estimate = str(item.get("reach_estimate") or item.get("reachEstimate") or "") or None
    spend_range = str(item.get("spend_range") or item.get("spend") or "") or None
    is_active = item.get("isActive")
    if is_active is None:
        is_active = item.get("is_active")

    return {
        "id": str(uuid.uuid4()),
        "competitor_name": competitor_name,
        "platform": "meta",
        "ad_archive_id": ad_archive_id or None,
        "source": "meta_ad_library",
        "ad_text": ad_text[:1000] if ad_text else None,
        "ad_format": ad_format,
        "cta_text": cta,
        "publisher_platforms": publishers,
        "is_active": bool(is_active) if is_active is not None else None,
        # P4.1 A2: the real keys are startDate/endDate (unix seconds).
        "start_date": _epoch_to_date(item.get("startDate"))
        or (str(item.get("start_date") or item.get("ad_delivery_start_time") or "")[:10] or None),
        "end_date": _epoch_to_date(item.get("endDate"))
        or (str(item.get("end_date") or item.get("ad_delivery_stop_time") or "")[:10] or None),
        "reach_estimate": reach_estimate,
        "spend_range": spend_range,
        "budget_tier": None,
        # P4.1 STEP 3: from the payload or the query, never a hard-coded country.
        "country_captured": item.get("country") or country or None,
        "creative_urls": creative_urls[:5],
        "ad_detail_url": item.get("snapshot_url") or item.get("ad_snapshot_url")
        or item.get("ad_detail_url") or item.get("url"),
        "page_id": page_id,
        "page_name": page_name,
        "variants": variants,
        "metrics": ad_metrics(item),
        "raw_json": item,
        "captured_at": datetime.now(timezone.utc).isoformat(),
    }


def _normalize_tiktok_ad(item: dict, competitor_name: str, country: str | None = None) -> dict:
    ad_id = str(item.get("ad_id") or item.get("id") or item.get("adArchiveID") or "")
    page_id, page_name = _ad_page_identity(item)
    is_creative_center = (item.get("source") == "creative_center" or "budgetRange" in item)
    source = "tiktok_creative_center" if is_creative_center else "tiktok_eu_library"

    ad_text = item.get("ad_title") or item.get("text") or item.get("desc") or item.get("ad_text") or ""
    cta = item.get("landing_page_url_title") or item.get("cta_text") or item.get("button_text") or None

    creative_urls = []
    for k in ("video_url", "cover_url", "video_play_url", "image_url"):
        val = item.get(k)
        if val and isinstance(val, str) and val.startswith("http"):
            creative_urls.append(val)

    budget_tier = item.get("budgetRange") or item.get("budget_tier") or None
    reach_estimate = str(item.get("impressions") or item.get("reach") or "") or None
    spend_range = str(item.get("spend") or "") or None

    return {
        "id": str(uuid.uuid4()),
        "competitor_name": competitor_name,
        "platform": "tiktok",
        "ad_archive_id": ad_id or None,
        "source": source,
        "ad_text": str(ad_text)[:1000] if ad_text else None,
        "ad_format": "video",
        "cta_text": str(cta)[:50] if cta else None,
        "publisher_platforms": ["tiktok"],
        "is_active": bool(item.get("is_active", True)),
        "start_date": str(item.get("first_shown_date") or item.get("start_date") or "")[:10] or None,
        "end_date": str(item.get("last_shown_date") or item.get("end_date") or "")[:10] or None,
        "reach_estimate": reach_estimate,
        "spend_range": spend_range,
        "budget_tier": str(budget_tier) if budget_tier else None,
        # P4.1 STEP 3: from the payload or the query, never a hard-coded country.
        "country_captured": item.get("country") or item.get("region") or country or None,
        "creative_urls": creative_urls[:5],
        "ad_detail_url": item.get("ad_url") or item.get("detail_url") or item.get("web_url"),
        "page_id": page_id,
        "page_name": page_name,
        "metrics": ad_metrics(item),
        "raw_json": item,
        "captured_at": datetime.now(timezone.utc).isoformat(),
    }


def _parse_posted_at(posted_at: str | None) -> datetime | None:
    if not posted_at:
        return None
    try:
        return datetime.fromisoformat(str(posted_at).replace("Z", "+00:00"))
    except ValueError:
        return None


def _filter_by_date_range(posts: list[dict], from_date: date | None, to_date: date | None) -> list[dict]:
    if not from_date and not to_date:
        return posts

    floor = datetime.combine(from_date, time.min).replace(tzinfo=timezone.utc) if from_date else None
    cutoff = datetime.combine(to_date, time.max).replace(tzinfo=timezone.utc) if to_date else None

    filtered = []
    for post in posts:
        ts = _parse_posted_at(post.get("posted_at"))
        if ts is None:
            filtered.append(post)
            continue
        if floor and ts < floor:
            continue
        if cutoff and ts > cutoff:
            continue
        filtered.append(post)
    return filtered


def _is_provider_error(item: dict) -> bool:
    """Apify actors report per-item failures as data rows; those are not posts."""
    return bool(isinstance(item, dict) and item.get("error"))


def fetch_competitor_posts(
    platform: str,
    account: str,
    n: int = 30,
    from_date: date | None = None,
    to_date: date | None = None,
    competitor_name: str | None = None,
    timeout_sec: int | None = None,
    allow_own: bool = False,
) -> list[dict]:
    """Fetch a competitor's recent posts.

    ``allow_own`` (P20a): competitors rows with ``is_own = true`` are our own brands and
    must be scanned, so every caller that already knows the flag passes it through. A
    caller that does not keeps the legacy guard: an own-account handle returns [] and logs
    the reason instead of scraping.

    ``timeout_sec`` (P13) bounds one actor run; it goes into the actor input so a slow
    actor stops instead of hanging the post refresh.

    ``competitor_name`` is the brand the posts belong to (P5 STEP 2). Without it the
    account string was stored as ``competitor_posts.competitor_name``, so the Organic Feed
    showed a URL instead of a brand.
    """
    actor_id = APIFY_ACTORS.get(platform)
    if not actor_id:
        raise ValueError(f"No Apify Actor configured for platform: {platform}")
    label = str(competitor_name or "").strip() or account

    # P20a: competitors.is_own rows are scanned because ingest passes allow_own=True.
    # Everything else keeps the legacy guard, so a direct fetch can never scrape our own
    # account by accident.
    if not allow_own:
        try:
            from scrapers.config import is_own_account
            own_blocked = is_own_account(platform, account)
        except Exception:
            own_blocked = False
        if own_blocked:
            logger.info(
                "Skipping own account: handle matches the own-account config and allow_own is false",
                extra={"platform": platform, "account": account},
            )
            return []

    results = []

    if platform == "instagram":
        ig_match = re.search(r'instagram\.com/@?([^/?]+)', account)
        clean_handle = ig_match.group(1) if ig_match else account.lstrip("@").rstrip("/").split("/")[-1]
        run_input = {
            "username": [clean_handle],
            "directUrls": [f"https://www.instagram.com/{clean_handle}/"],
            "resultsType": "posts",
            "resultsLimit": n,
            "addParentData": False,
            "dataDetailLevel": "detailedData",
        }
        if from_date:
            run_input["onlyPostsNewerThan"] = from_date.isoformat()
    elif platform == "tiktok":
        tt_match = re.search(r'tiktok\.com/@?([^/?]+)', account)
        clean_handle = tt_match.group(1) if tt_match else account.lstrip("@").rstrip("/").split("/")[-1]
        run_input = {
            "profiles": [f"@{clean_handle}"],
            "resultsPerPage": n,
            "shouldDownloadVideos": False,
            "shouldDownloadCovers": False,
            "shouldDownloadSubtitles": False,
            "shouldDownloadSlideshowImages": False,
            "commentsPerPost": 0,
        }
    elif platform == "youtube":
        clean_target = account.strip()
        if clean_target.startswith("http") or clean_target.startswith("UC") or clean_target.startswith("@"):
            channel_urls = [clean_target if clean_target.startswith("http") else (
                f"https://www.youtube.com/{clean_target}" if clean_target.startswith("@") else f"https://www.youtube.com/channel/{clean_target}"
            )]
            run_input = {
                "startUrls": [{"url": u} for u in channel_urls],
                "maxResults": n,
                "maxResultsShorts": n,
            }
        else:
            run_input = {
                "searchKeywords": clean_target,
                "maxResults": n,
            }
    elif platform == "facebook":
        page_url = account if account.startswith("http") else f"https://www.facebook.com/{account.lstrip('@')}"
        run_input = {
            "startUrls": [{"url": page_url}],
            "resultsLimit": n,
        }
        if timeout_sec:
            run_input["timeoutSecs"] = int(timeout_sec)
        try:
            # P7 STEP 1: the Posts actor is the one that returns the caption, likes,
            # comments and shares for reels; the Reels actor only returns views/cover.
            items = _call_actor_with_failover("facebook", APIFY_ACTORS["facebook_fallback"], run_input)
            if not items:
                raise ValueError("Posts scraper returned 0 items, trying Reels scraper")
        except Exception as primary_err:
            print(f"  [Facebook Posts] Primary actor failed ({primary_err}), falling back to Reels scraper...")
            items = _call_actor_with_failover("facebook", APIFY_ACTORS["facebook"], run_input)
        for item in items[:n]:
            try:
                if _is_provider_error(item):
                    print(f"  [Apify] Skipping provider error item for facebook: {str(item.get('errorDescription') or item.get('error'))[:120]}")
                    continue
                results.append(_normalize_facebook(item, label))
            except Exception as norm_err:
                print(f"  [Apify] Facebook normalize error: {norm_err}")
        return _filter_by_date_range(results, from_date, to_date)
    else:
        run_input = {}

    if timeout_sec:
        run_input["timeoutSecs"] = int(timeout_sec)
    items = _call_actor_with_failover(platform, actor_id, run_input)

    results = []
    for item in items[:n]:
        try:
            if _is_provider_error(item):
                print(f"  [Apify] Skipping provider error item for {platform}: {str(item.get('errorDescription') or item.get('error'))[:120]}")
                continue
            if platform == "instagram":
                results.append(_normalize_instagram(item, label))
            elif platform == "tiktok":
                results.append(_normalize_tiktok(item, label))
            elif platform == "youtube":
                results.append(_normalize_youtube(item, label))
        except Exception as e:
            print(f"  [Apify] normalize error: {e}")

    return _filter_by_date_range(results, from_date, to_date)


def meta_ads_input(page_url: str | None, page_id: str | None, n: int, country: str | None, active_status: str = "active") -> dict:
    """The Meta Ad Library input for ONE verified page (never a keyword search).

    Verified against apify/facebook-ads-scraper on 2026-11-04: the actor takes
    ``startUrls`` with a page URL or an Ad Library URL, and the country lives in
    that Ad Library URL (``country=...``); there is no separate ``countryCode``
    input. ``sorting`` only offers impressions/relevancy, so recency is applied by
    us (request up to 10, keep the newest 3).
    """
    clean_country = (country or "").strip().upper()
    if page_id:
        library_url = (
            "https://www.facebook.com/ads/library/"
            f"?active_status={active_status}&ad_type=all&country={clean_country or 'ALL'}"
            f"&search_type=page&view_all_page_id={page_id}"
        )
        start_urls = [{"url": library_url}]
    elif page_url:
        start_urls = [{"url": page_url}]
    else:
        raise ValueError("Meta ad capture needs the competitor's Facebook page link or page id")
    return {
        "startUrls": start_urls,
        "resultsLimit": n,
        "activeStatus": active_status,
    }


def tiktok_ads_input(handle: str, n: int, country: str | None) -> dict:
    """The TikTok Ad Library input for one advertiser.

    Verified against brilliant_gum/tiktok-ads-library-scraper on 2026-11-04: the
    ``library`` source is EU/EEA/UK only and takes ``searchTerms``; the global
    ``creative_center`` source is browsed by category/country, not by advertiser.
    We send the handle the actor supports and let it report what it can return.
    """
    return {
        "source": "library",
        "searchTerms": [handle.lstrip("@")],
        "countries": [(country or "LK").strip().upper()],
        "maxResults": n,
    }


def fetch_competitor_ads(
    platform: str,
    account: str,
    n: int = 25,
    *,
    page_id: str | None = None,
    page_url: str | None = None,
    country: str | None = None,
    active_status: str = "active",
    run_meta: dict | None = None,
) -> list[dict]:
    """Fetches competitor ads from the Meta Ad Library or the TikTok Ad Library.

    ``page_url``/``page_id`` are the verified Facebook page link/id; ``country`` is
    the country the ads were captured for (stored, never assumed).
    """
    workload = "meta_ads" if platform in ("meta", "facebook", "instagram") else "tiktok_ads"
    actor_id = APIFY_ACTORS.get(workload)
    if not actor_id:
        raise ValueError(f"No Apify Actor configured for ad workload: {workload}")

    if workload == "meta_ads":
        run_input = meta_ads_input(page_url, page_id, n, country, active_status)
    else:
        run_input = tiktok_ads_input(account, n, country)

    items = _call_actor_with_failover(workload, actor_id, run_input, run_meta=run_meta)

    results = []
    for item in items[:n]:
        try:
            if workload == "meta_ads":
                results.append(_normalize_meta_ad(item, account, country=country))
            else:
                results.append(_normalize_tiktok_ad(item, account, country=country))
        except Exception as e:
            print(f"  [Apify] Ad normalize error: {e}")

    return results


def fetch_instagram_profile_stats(account: str, run_meta: dict | None = None) -> dict | None:
    """Fetches account-level stats using the dedicated Profile Reserve pool."""
    try:
        run_input = {"usernames": [account.lstrip("@")]}
        items = _call_actor_with_failover(
            "reserve", INSTAGRAM_PROFILE_ACTOR, run_input, run_meta=run_meta
        )
        if not items:
            return None
        item = items[0]
        return {
            "followers_count": item.get("followersCount"),
            "following_count": item.get("followsCount") or item.get("followingCount"),
            "post_count": item.get("postsCount"),
            "likes_total": None,
            "raw_json": item,
        }
    except Exception as e:
        print(f"  [Apify] fetch_instagram_profile_stats error for @{account}: {e}")
        if is_apify_quota_error(e):
            raise
        return None


def fetch_tiktok_profile_stats(account: str, run_meta: dict | None = None) -> dict | None:
    """TikTok profile stats from the same tiktok-scraper actor (authorMeta block).

    No new scraper system: the organic TikTok actor already returns the author
    block (fans / following / heart / video) with every post it scrapes.
    """
    try:
        run_input = {"profiles": [account.lstrip("@")], "resultsPerPage": 1, "shouldDownloadVideos": False}
        items = _call_actor_with_failover(
            "tiktok", APIFY_ACTORS["tiktok"], run_input, run_meta=run_meta
        )
        if not items:
            return None
        author = items[0].get("authorMeta") if isinstance(items[0], dict) else None
        if not isinstance(author, dict):
            return None
        return {
            "followers_count": author.get("fans"),
            "following_count": author.get("following"),
            "post_count": author.get("video"),
            "likes_total": author.get("heart"),
            "raw_json": author,
        }
    except Exception as e:
        print(f"  [Apify] fetch_tiktok_profile_stats error for @{account}: {e}")
        if is_apify_quota_error(e):
            raise
        return None


def youtube_channel_actor() -> str:
    """The Apify actor that supplies channel subscribers, env-overridable.

    ``streamers/youtube-scraper`` is already the organic YouTube actor and its
    documented channel/video item carries ``numberOfSubscribers``. Overriding it is
    optional and does not change any existing scan.
    """
    override = str(os.getenv("YOUTUBE_CHANNEL_ACTOR", "") or "").strip()
    return override or APIFY_ACTORS["youtube"]


def _youtube_channel_url(account: str) -> str:
    text = str(account or "").strip()
    if not text:
        return ""
    if text.startswith("http"):
        return text
    if text.startswith("@"):
        return f"https://www.youtube.com/{text}"
    if text.startswith("UC") and len(text) >= 20:
        return f"https://www.youtube.com/channel/{text}"
    return f"https://www.youtube.com/@{text.lstrip('@')}"


def fetch_youtube_channel_stats(account: str, run_meta: dict | None = None) -> dict | None:
    """Channel subscriber count from the already-wired YouTube actor.

    The column is still ``competitor_profile_snapshots.followers``: for YouTube it holds
    SUBSCRIBERS (there is no separate subscribers column and no schema change here).

    A token error is raised (the capture records it per competitor) rather than hidden;
    a missing/hidden count and a channel-not-found row return a reason with NULL.
    """
    channel_url = _youtube_channel_url(account)
    if not channel_url:
        raise ValueError("YouTube channel link is empty")
    # Free official API first (1 quota unit); the paid actor is only the fallback.
    try:
        from competitors.youtube_channel_api import fetch_channel_stats_api

        api_stats = fetch_channel_stats_api(channel_url)
    except Exception:
        api_stats = None
    if api_stats is not None:
        return api_stats
    run_input = {
        "startUrls": [{"url": channel_url}],
        "maxResults": 1,
        "maxResultsShorts": 1,
        "maxResultStreams": 0,
    }
    # _call_actor_with_failover raises a clear ValueError when no token exists, before
    # constructing a client or making a request.
    items = _call_actor_with_failover(
        "youtube", youtube_channel_actor(), run_input, run_meta=run_meta
    )
    if not items:
        return {
            "followers_count": None,
            "post_count": None,
            "reason": "the YouTube actor returned no channel item",
        }
    item = next((entry for entry in items if isinstance(entry, dict)), None)
    if item is None:
        return {"followers_count": None, "post_count": None,
                "reason": "the YouTube actor returned no usable item"}
    if item.get("error"):
        error = str(item.get("error"))
        return {
            "followers_count": None,
            "post_count": None,
            "reason": f"channel not found or unavailable ({error})",
            "raw_json": item,
        }
    subscribers = _count_or_none(_first_present(
        item, ("numberOfSubscribers", "subscriberCount", "subscribers"),
    ))
    post_count = _count_or_none(_first_present(
        item, ("channelTotalVideos", "videoCount", "numberOfVideos"),
    ))
    if subscribers is None:
        return {
            "followers_count": None,
            "post_count": post_count,
            "reason": "the channel hides its subscriber count",
            "raw_json": item,
        }
    return {
        "followers_count": subscribers,
        "following_count": None,
        "post_count": post_count,
        "likes_total": None,
        "raw_json": item,
    }


def fetch_facebook_page_info(page_url: str, run_meta: dict | None = None) -> dict | None:
    """Follower count and page likes from apify/facebook-pages-scraper.

    The wired Facebook post/reel actors return posts, not a page follower count, so
    this is the one official page-info actor used for the fan-base number (P4.1 A2).
    """
    if not page_url:
        return None
    try:
        run_input = {"startUrls": [{"url": page_url}]}
        items = _call_actor_with_failover(
            "facebook_pages", APIFY_ACTORS["facebook_pages"], run_input, run_meta=run_meta
        )
        if not items:
            return None
        item = items[0] if isinstance(items[0], dict) else {}
        followers = item.get("followers")
        if followers is None:
            followers = item.get("followersCount")
        likes = item.get("likes")
        if likes is None:
            likes = item.get("pageLikes")
        following = item.get("followings")
        if following is None:
            following = item.get("followingCount")
        # P18 STEP 3: the page actor returns the page id under one of these keys. It is
        # persisted on the competitors row so a later Meta ads check can query by id.
        page_id = (
            item.get("pageId") or item.get("page_id")
            or item.get("facebookId") or item.get("id")
        )
        return {
            "followers_count": followers,
            "following_count": following,
            "post_count": None,
            "likes_total": likes,
            "page_id": str(page_id).strip() if page_id not in (None, "") else None,
            "raw_json": item,
        }
    except Exception as e:
        # Never print a URL/token body; the reason is enough for the per-competitor row.
        if is_apify_quota_error(e):
            raise
        message = f"{type(e).__name__}: the Facebook pages actor failed"
        print(f"  [Apify] fetch_facebook_page_info error: {message}")
        return {"error": message, "followers_count": None, "likes_total": None}


def fetch_profile_stats(
    platform: str, account: str, run_meta: dict | None = None
) -> dict | None:
    """One competitor's profile numbers from the existing per-platform scraper.

    Instagram and TikTok use the existing profile scrapers; Facebook uses the
    official page-info actor (followers + page likes). A platform with no token or
    no result returns None, so the capture stores NULL with a status reason.
    """
    platform = (platform or "").strip().lower()
    if platform == "instagram":
        return fetch_instagram_profile_stats(account, run_meta=run_meta)
    if platform == "tiktok":
        return fetch_tiktok_profile_stats(account, run_meta=run_meta)
    if platform == "facebook":
        return fetch_facebook_page_info(account, run_meta=run_meta)
    if platform == "youtube":
        return fetch_youtube_channel_stats(account, run_meta=run_meta)
    return None


def fetch_own_account_posts(
    platform: str,
    handle: str,
    n: int = 30,
    from_date: date | None = None,
    to_date: date | None = None,
) -> list[dict]:
    return fetch_competitor_posts(
        platform, handle, n, from_date=from_date, to_date=to_date, allow_own=True,
    )
