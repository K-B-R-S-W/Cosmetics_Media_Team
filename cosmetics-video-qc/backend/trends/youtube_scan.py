"""The YouTube scan for Trends (official Data API v3, no Apify).

Two seed kinds:

* ``youtube_search``: ``term`` is a search query. ``search.list`` (100 quota units)
  finds recent short videos ordered by view count, then ``videos.list`` (1 unit per
  50 ids) fetches their statistics.
* ``youtube_chart``: ``term`` is a YouTube video category id (26 = Howto & Style,
  23 = Comedy, 24 = Entertainment). ``videos.list?chart=mostPopular`` (1 unit) gives
  the country's real trending chart for that category.

A seed's ``region`` picks the country: ``lk`` -> LK, ``global`` -> worldwide search /
US chart, ``both`` -> both. Subscriber counts come from ``channels.list`` so the
reach multiple works. Only videos up to YOUTUBE_SHORTS_MAX_SEC are kept.

The API key is read through ``resolve_provider_value`` and is NEVER logged or put in
an error message; only the HTTP status code is.
"""

from __future__ import annotations

import logging
from datetime import datetime, timedelta, timezone
from typing import Any, Callable

import requests

from trends.apify_scan import ScanPlan
from trends.constants import (
    SEED_KIND_YOUTUBE_CHART,
    YOUTUBE_LIST_QUOTA_UNITS,
    YOUTUBE_MAX_RESULTS,
    YOUTUBE_REQUEST_TIMEOUT_SEC,
    YOUTUBE_SCAN_QUOTA_CAP,
    YOUTUBE_SEARCH_QUOTA_UNITS,
)
from trends.progress import PHASE_COLLECTING, PHASE_SCORING

logger = logging.getLogger("trends.youtube_scan")

SEARCH_URL = "https://www.googleapis.com/youtube/v3/search"
VIDEOS_URL = "https://www.googleapis.com/youtube/v3/videos"
CHANNELS_URL = "https://www.googleapis.com/youtube/v3/channels"

_QUOTA_REASONS = {"quotaExceeded", "dailyLimitExceeded", "rateLimitExceeded"}

Getter = Callable[[str, dict], tuple[int, dict]]


class YoutubeQuotaError(RuntimeError):
    """The key's quota is used up (or this scan's own cap was reached)."""


class YoutubeKeyMissing(RuntimeError):
    """No YOUTUBE_API_KEY is configured."""


def _api_key() -> str:
    from config.provider_settings import resolve_provider_value

    # force=True: one cheap read per scan, so a key saved in Settings seconds ago is seen
    # instead of a stale 60 s cache.
    return resolve_provider_value("YOUTUBE_API_KEY", force=True).strip()


def _default_getter(url: str, params: dict) -> tuple[int, dict]:
    response = requests.get(url, params=params, timeout=YOUTUBE_REQUEST_TIMEOUT_SEC)
    try:
        body = response.json() or {}
    except ValueError:
        body = {}
    return response.status_code, body


def regions_for(seed: dict) -> list[str | None]:
    """The country codes to ask for. ``None`` = no regionCode (worldwide)."""
    region = str(seed.get("region") or "global").lower()
    chart = str(seed.get("kind") or "") == SEED_KIND_YOUTUBE_CHART
    if region == "lk":
        return ["LK"]
    if region == "both":
        return ["LK", "US"] if chart else [None, "LK"]
    return ["US"] if chart else [None]


def estimated_quota(seeds: list[dict]) -> int:
    """Upper bound of the quota one scan could use, before any call is made."""
    total = 0
    for seed in seeds:
        per_region = (
            YOUTUBE_LIST_QUOTA_UNITS
            if str(seed.get("kind")) == SEED_KIND_YOUTUBE_CHART
            else YOUTUBE_SEARCH_QUOTA_UNITS + YOUTUBE_LIST_QUOTA_UNITS
        )
        total += per_region * len(regions_for(seed))
    # + the subscriber lookup
    return total + YOUTUBE_LIST_QUOTA_UNITS * 3


class _Client:
    """Counts quota, redacts errors, and stops at the per-scan cap."""

    def __init__(self, key: str, getter: Getter, cap: int) -> None:
        self._key = key
        self._getter = getter
        self._cap = cap
        self.quota_used = 0

    def call(self, url: str, params: dict, cost: int) -> dict:
        if self.quota_used + cost > self._cap:
            raise YoutubeQuotaError("This scan's YouTube quota cap was reached.")
        status, body = self._getter(url, {**params, "key": self._key})
        self.quota_used += cost
        if status == 200:
            return body
        reasons = [
            str((err or {}).get("reason") or "")
            for err in ((body.get("error") or {}).get("errors") or [])
        ]
        if any(reason in _QUOTA_REASONS for reason in reasons):
            raise YoutubeQuotaError("YouTube quota is used up for today.")
        # Status only: a body or URL may echo the key.
        raise RuntimeError(f"YouTube Data API returned HTTP {status}")


def _chunks(values: list[str], size: int = 50):
    for index in range(0, len(values), size):
        yield values[index : index + size]


def run_youtube_scan(
    plan: ScanPlan,
    seeds: list[dict],
    *,
    getter: Getter | None = None,
    key: str | None = None,
    now: datetime | None = None,
    window_days: int = 30,
    on_phase: Callable[..., None] | None = None,
    on_items: Callable[[int], None] | None = None,
) -> dict:
    """One capped YouTube scan. Same return shape as ``apify_scan.run_scan``.

    ``getter(url, params) -> (status, json)`` is the test seam: tests pass a fake and
    nothing touches the network or the quota.
    """
    if not seeds:
        return {"items": [], "run_meta": {"items": 0, "cost_usd": None}, "skipped": "no_seeds"}

    api_key = (key if key is not None else _api_key()).strip()
    if not api_key:
        raise YoutubeKeyMissing("YOUTUBE_API_KEY is not set.")
    now = now or datetime.now(timezone.utc)
    client = _Client(api_key, getter or _default_getter, YOUTUBE_SCAN_QUOTA_CAP)
    published_after = (now - timedelta(days=int(window_days))).strftime("%Y-%m-%dT%H:%M:%SZ")

    def report(phase: str, items: int | None = None) -> None:
        """Best-effort progress: a progress write must never fail a scan."""
        try:
            if on_phase is not None:
                if items is None:
                    on_phase(phase)
                else:
                    on_phase(phase, items=items)
            if on_items is not None and items is not None:
                on_items(items)
        except Exception:  # noqa: BLE001
            logger.debug("progress report skipped", exc_info=False)

    report(PHASE_COLLECTING, 0)

    # video id -> (resource, seed term). First seed wins; dedupe merges later.
    found: dict[str, tuple[dict, str]] = {}
    notes: list[str] = []
    per_seed = max(1, min(int(plan.results_per_seed), YOUTUBE_MAX_RESULTS))

    try:
        for seed in seeds:
            term = str(seed.get("term") or "").strip()
            if not term:
                continue
            is_chart = str(seed.get("kind")) == SEED_KIND_YOUTUBE_CHART
            for region in regions_for(seed):
                try:
                    if is_chart:
                        resources = _chart(client, term, region, per_seed)
                    else:
                        resources = _search(client, term, region, per_seed, published_after)
                except YoutubeQuotaError:
                    raise
                except RuntimeError as exc:
                    # One seed failing (e.g. no chart for a category) must not lose
                    # the others.
                    notes.append(f"'{term}' skipped: {exc}")
                    continue
                for resource in resources:
                    video_id = str((resource or {}).get("id") or "")
                    if video_id and video_id not in found:
                        found[video_id] = (resource, term)
                report(PHASE_COLLECTING, len(found))
    except YoutubeQuotaError as exc:
        notes.append(f"Stopped early: {exc} Kept {len(found)} videos.")

    subscribers = _subscribers(client, [res for res, _ in found.values()], notes)

    items: list[dict] = []
    for resource, term in found.values():
        snippet = resource.get("snippet") or {}
        items.append({
            **resource,
            "searchQuery": term,
            "channelSubscribers": subscribers.get(str(snippet.get("channelId") or "")),
        })

    report(PHASE_SCORING)
    if len(items) > plan.results_cap:
        items = items[: plan.results_cap]

    run_meta: dict[str, Any] = {
        "items": len(items),
        "cost_usd": 0.0,
        "quota_units": client.quota_used,
    }
    if notes:
        run_meta["note"] = " ".join(notes)[:900]
    return {"items": items, "run_meta": run_meta}


def _search(client: _Client, term: str, region: str | None, limit: int, published_after: str) -> list[dict]:
    params: dict[str, Any] = {
        "part": "snippet",
        "q": term,
        "type": "video",
        "videoDuration": "short",
        "order": "viewCount",
        "publishedAfter": published_after,
        "maxResults": limit,
    }
    if region:
        params["regionCode"] = region
    body = client.call(SEARCH_URL, params, YOUTUBE_SEARCH_QUOTA_UNITS)
    ids = [
        str(((item or {}).get("id") or {}).get("videoId") or "")
        for item in body.get("items") or []
    ]
    ids = [video_id for video_id in ids if video_id]
    resources: list[dict] = []
    for chunk in _chunks(ids):
        detail = client.call(
            VIDEOS_URL,
            {"part": "snippet,statistics,contentDetails", "id": ",".join(chunk)},
            YOUTUBE_LIST_QUOTA_UNITS,
        )
        resources.extend(detail.get("items") or [])
    return resources


def _chart(client: _Client, category_id: str, region: str | None, limit: int) -> list[dict]:
    params: dict[str, Any] = {
        "part": "snippet,statistics,contentDetails",
        "chart": "mostPopular",
        "videoCategoryId": category_id,
        "maxResults": limit,
    }
    if region:
        params["regionCode"] = region
    body = client.call(VIDEOS_URL, params, YOUTUBE_LIST_QUOTA_UNITS)
    return list(body.get("items") or [])


def _subscribers(client: _Client, resources: list[dict], notes: list[str]) -> dict[str, int]:
    """channel id -> subscriber count. Best effort: a failure leaves reach unknown."""
    channel_ids: list[str] = []
    for resource in resources:
        channel_id = str(((resource or {}).get("snippet") or {}).get("channelId") or "")
        if channel_id and channel_id not in channel_ids:
            channel_ids.append(channel_id)
    out: dict[str, int] = {}
    try:
        for chunk in _chunks(channel_ids):
            body = client.call(
                CHANNELS_URL,
                {"part": "statistics", "id": ",".join(chunk)},
                YOUTUBE_LIST_QUOTA_UNITS,
            )
            for channel in body.get("items") or []:
                stats = (channel or {}).get("statistics") or {}
                if stats.get("hiddenSubscriberCount"):
                    continue
                try:
                    out[str(channel.get("id"))] = int(stats.get("subscriberCount"))
                except (TypeError, ValueError):
                    continue
    except (YoutubeQuotaError, RuntimeError) as exc:
        notes.append(f"Subscriber counts unavailable: {exc}")
    return out


__all__ = [
    "YoutubeKeyMissing",
    "YoutubeQuotaError",
    "estimated_quota",
    "regions_for",
    "run_youtube_scan",
]
