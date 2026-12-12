"""competitors/ad_capture.py — the ONE reusable competitor capture (P4.1 A1).

Hosting scales on demand, so there is no scheduler and no worker here: this module
is the single service function the A2 button will call.

    result = capture_competitor(competitor_id)

One capture = ONE ``capture_id`` (UUID) shared by every ad row and every profile row
of that competitor, so A2 can show progression between two of our own checks (an ad
with 10 likes yesterday and 100 today, follower growth between two captures).

What it does, per platform row of the competitor:
* ad capture (Meta for instagram/facebook rows, TikTok for tiktok rows) by the
  verified page link / page id / handle, never a keyword search;
* profile capture (follower numbers) through the existing per-platform scrapers;
* an advertiser guard that drops a returned ad whose page id/name is not the
  verified competitor, and counts the drops;
* keeps the newest N ads per competitor per platform (N is chosen at click time,
  default 2, hard cap 30; the actor is asked for max(30, N) items because it cannot
  sort by recency), and records that N on every snapshot of the capture;
* a stable internal ad id: (platform, ad_archive_id) never changes on a re-capture,
  and when the actor returns no id the existing ``ad_fingerprint`` builds a
  deterministic one;
* the complete actor item in ``competitor_ads.raw_json`` and every numeric field in
  ``competitor_ads.metrics`` (a missing value stays NULL, never 0);
* one ``competitor_ad_snapshots`` row per kept ad on EVERY capture (including the
  first) and one ``competitor_profile_snapshots`` row per platform per capture.

An ad that was kept before but is not returned this time is NOT deleted and its
``last_seen_at`` is left alone; a snapshot records ``is_active`` false only when the
actor itself says the ad is inactive.

A failure on one platform never aborts the others and never loses rows that were
already written.
"""

from __future__ import annotations

import argparse
import logging
import re
import threading
import uuid
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import urlsplit, urlunsplit

from dotenv import load_dotenv

from competitors.ad_fingerprint import derive_ad_archive_id, normalize_text
from competitors.domains import normalize_domain
from competitors.apify_client import (
    APIFY_ACTORS,
    fetch_competitor_ads,
    fetch_profile_stats,
    is_apify_quota_error,
)
from competitors.preview_cache import cache_preview_image
from config.competitor_check import (
    DEFAULT_ADS_PER_COMPETITOR,
    DEFAULT_PROFILE_CALL_EST_COST_USD,
    DEFAULT_PROFILE_COST_CAP_USD,
    items_to_request,
    validate_ads_per_competitor,
)
from db.client import get_db

logger = logging.getLogger("competitors.ad_capture")

# The latest N ads are kept per competitor per platform (N is chosen at click time,
# this is only the default for a direct call).
LATEST_ADS_PER_PLATFORM = DEFAULT_ADS_PER_COMPETITOR
# The actor cannot sort by recency, so ask for more than we keep.
ITEMS_REQUESTED_PER_PLATFORM = items_to_request(DEFAULT_ADS_PER_COMPETITOR)
# Above this many requested items the CLI asks before spending money.
MAX_ITEMS_WITHOUT_CONFIRMATION = 100
# The scheduled/manual all-platform profiles batch gets its own ceiling. The per-call
# estimate is the Free-plan YouTube/Facebook floor; each call is settled to the actor's
# reported cost.
PROFILE_BATCH_COST_CAP_USD = 0.50
PROFILE_BATCH_CALL_EST_COST_USD = 0.008
# The country the ad query is made for. It is stored as country_captured, so the
# value always comes from the query (or the payload) and never from a constant in
# the normaliser.
DEFAULT_AD_COUNTRY = "LK"
# Post platform -> ad-library platform (same mapping the ingest CLI uses).
# P4.1 A2 follow-up (T1 test): TikTok is deliberately ABSENT. TikTok's public ad
# library only covers the EU/EEA/UK, and the six Creative Center "top ads" actors
# tested for Sri Lanka matched none of our competitors (see the T1 report), so a
# progress check must not spend money on the old TikTok library actor.
AD_PLATFORMS = {"instagram": "meta", "facebook": "meta"}
TIKTOK_SKIP_MESSAGE = (
    "TikTok's public ad library only covers the EU, EEA and UK; ranked Creative Center "
    "ads matched none of our competitors, so no TikTok ad capture is attempted"
)

# Platforms whose profile capture has an actor that returns a follower/subscriber count.
PROFILE_PLATFORMS = ("facebook", "instagram", "tiktok", "youtube")

_backend_root = Path(__file__).resolve().parent.parent
_env_file = _backend_root / ".env"
if _env_file.exists():
    load_dotenv(_env_file)


@dataclass
class ProfileCostBudget:
    """A per-run ceiling for profile-actor calls.

    ``reserve`` is called before an actor run and holds the estimated cost; ``settle``
    replaces the estimate with the cost Apify reported (or leaves the estimate when the
    run reported nothing). The lock keeps the shared budget safe while captures run in
    parallel. A cap that is ``None`` means no ceiling.
    """

    cap_usd: float | None = DEFAULT_PROFILE_COST_CAP_USD
    estimate_usd: float = DEFAULT_PROFILE_CALL_EST_COST_USD
    spent_usd: float = 0.0
    calls: int = 0
    skipped: int = 0
    _lock: threading.Lock = field(default_factory=threading.Lock, repr=False)

    def reserve(self) -> bool:
        with self._lock:
            if self.cap_usd is not None and self.spent_usd + self.estimate_usd > self.cap_usd + 1e-9:
                self.skipped += 1
                return False
            self.spent_usd += self.estimate_usd
            self.calls += 1
            return True

    def settle(self, actual_usd: float | None) -> None:
        if actual_usd is None:
            return
        with self._lock:
            self.spent_usd += float(actual_usd) - self.estimate_usd

    def to_dict(self) -> dict:
        with self._lock:
            return {
                "cap_usd": self.cap_usd,
                "estimate_usd": self.estimate_usd,
                "spent_usd": round(self.spent_usd, 6),
                "calls": self.calls,
                "skipped": self.skipped,
            }


@dataclass
class PlatformStatus:
    """What happened on one platform for one capture."""

    platform: str
    kind: str  # "ads" | "profile"
    status: str = "ok"  # ok | empty | skipped | error
    items: int = 0
    kept: int = 0
    # Ads the actor returned that are stored and marked as returned but are outside the
    # newest N, so they have no snapshot (still running, not part of the progress set).
    returned_only: int = 0
    dropped: int = 0
    snapshots: int = 0
    followers: int | None = None
    cost_usd: float | None = None
    message: str | None = None

    def to_dict(self) -> dict:
        return {
            "platform": self.platform,
            "kind": self.kind,
            "status": self.status,
            "items": self.items,
            "kept": self.kept,
            "returned_only": self.returned_only,
            "dropped": self.dropped,
            "snapshots": self.snapshots,
            "followers": self.followers,
            "cost_usd": self.cost_usd,
            "message": self.message,
        }


@dataclass
class CaptureResult:
    capture_id: str
    competitor_name: str
    ads_per_competitor: int = DEFAULT_ADS_PER_COMPETITOR
    ads: list[PlatformStatus] = field(default_factory=list)
    profiles: list[PlatformStatus] = field(default_factory=list)
    errors: list[str] = field(default_factory=list)

    @property
    def ads_kept(self) -> int:
        return sum(item.kept for item in self.ads)

    @property
    def ads_dropped(self) -> int:
        return sum(item.dropped for item in self.ads)

    @property
    def snapshots(self) -> int:
        return sum(item.snapshots for item in self.ads + self.profiles)

    def to_dict(self) -> dict:
        return {
            "capture_id": self.capture_id,
            "competitor_name": self.competitor_name,
            "ads_per_competitor": self.ads_per_competitor,
            "ads_kept": self.ads_kept,
            "ads_dropped": self.ads_dropped,
            "snapshots": self.snapshots,
            "ads": [item.to_dict() for item in self.ads],
            "profiles": [item.to_dict() for item in self.profiles],
            "errors": self.errors,
        }


def _as_int(value) -> int | None:
    """An int or None. A range or a human string like "1.2K" is not invented into a number."""
    if isinstance(value, bool) or value is None:
        return None
    if isinstance(value, int):
        return value
    if isinstance(value, float):
        return int(value)
    text = str(value).strip().replace(",", "")
    if text.isdigit():
        return int(text)
    return None


def _match_key(value) -> str:
    """Case/punctuation/whitespace-insensitive key for page-name matching."""
    text = normalize_text(value)
    return "".join(ch for ch in text if ch.isalnum())


def _link_slug(competitor: dict) -> str:
    """The last path segment of the saved profile link (the page slug)."""
    link = str(competitor.get("profile_url") or competitor.get("handle") or "").strip()
    if not link:
        return ""
    slug = link.rstrip("/").split("/")[-1].split("?")[0]
    return slug.lstrip("@")


def is_facebook_url(value) -> bool:
    """True only when the value is an http(s) URL on facebook.com (P5 STEP 1)."""
    text = str(value or "").strip()
    if not re.match(r"^https?://", text, re.I):
        return False
    host = re.sub(r"^https?://", "", text, flags=re.I).split("/", 1)[0].lower()
    return host == "facebook.com" or host.endswith(".facebook.com")


def meta_page_url(competitor: dict, platform: str) -> str:
    """The page URL handed to the Meta ad library, or "" when there is none.

    P5 STEP 1: a Facebook row's ``profile_url`` is only a page link when it really parses
    as a facebook.com URL; otherwise the row's ``facebook_url``/``handle`` is tried, and a
    Facebook row with nothing usable returns "" so the caller can skip it with a clear
    status instead of handing a domain (or a TikTok link) to Meta. Instagram rows keep
    the behaviour they had before this change.
    """
    for value in (competitor.get("profile_url"), competitor.get("facebook_url"), competitor.get("handle")):
        if is_facebook_url(value):
            return str(value).strip()
    if str(platform or "").lower() == "facebook":
        # A bare handle/slug is what a Facebook row has always accepted; a domain is
        # not a page link, so a row whose handle is the domain returns "".
        handle = str(competitor.get("handle") or "").strip()
        if handle and normalize_domain(handle):
            return ""
        return handle
    return str(competitor.get("profile_url") or "").strip()


def facebook_page_url_for(competitor: dict) -> str:
    """The URL handed to apify/facebook-pages-scraper, or "" when the row has none.

    ``meta_page_url`` already prefers ``profile_url``/``facebook_url`` over the handle.
    A bare handle or slug is turned into a full page URL because the page actor expects
    a URL; a domain (not a page link) is rejected. A row with only an id uses the id.
    """
    page = meta_page_url(competitor, "facebook")
    if not page:
        page_id = str(competitor.get("facebook_page_id") or "").strip()
        return f"https://www.facebook.com/{page_id}" if page_id else ""
    if is_facebook_url(page):
        # A stored link can be the old ``facebook.com/@handle`` form; the pages actor
        # expects the page path without the leading @.
        parts = urlsplit(page)
        path = f"/{parts.path[2:]}" if parts.path.startswith("/@") else parts.path
        return urlunsplit((parts.scheme or "https", parts.netloc, path, parts.query, ""))
    text = str(page).strip().lstrip("@")
    if not text or normalize_domain(text):
        return ""
    return f"https://www.facebook.com/{text}"


_PROFILE_NUMBER_FIELDS = ("followers_count", "following_count", "post_count", "likes_total")


def merge_profile_stats(primary: dict | None, fallback: dict | None) -> dict:
    """Fill missing profile numbers from a fallback WITHOUT replacing known values.

    The Facebook page actor can return followers while its page-likes field is absent.
    The old code then replaced the whole stats dict with the ad-payload fallback, which
    had page likes but no followers, so a real follower count was silently lost. This
    merge only fills a field that is NULL; a non-NULL value is never overwritten.
    """
    merged = dict(primary or {})
    extra = fallback or {}
    for key in _PROFILE_NUMBER_FIELDS:
        if _as_int(merged.get(key)) is None and _as_int(extra.get(key)) is not None:
            merged[key] = extra[key]
    if extra.get("raw_json"):
        primary_raw = merged.get("raw_json")
        merged["raw_json"] = (
            {
                "source": "merged_profile_and_ad_payload",
                "profile": primary_raw,
                "ad_payload": extra["raw_json"],
            }
            if primary_raw
            else extra["raw_json"]
        )
    return merged


def advertiser_matches(ad: dict, competitor: dict) -> tuple[bool, str]:
    """Is this ad really the verified competitor's? Returns (matches, how).

    A page id is compared first and a DIFFERENT page id is always a mismatch
    (competitors.facebook_page_id). Without an id, the page name is compared with a
    case/punctuation-insensitive key against the competitor name and the slug of the
    saved link. When the actor gives neither id nor name, the ad cannot be proven
    foreign, so it is kept and reported as "unidentified".
    """
    page_id = _match_key(ad.get("page_id"))
    expected_id = _match_key(competitor.get("facebook_page_id"))
    if page_id and expected_id:
        return page_id == expected_id, "page id"
    ad_name = _match_key(ad.get("page_name"))
    if not ad_name:
        return True, "unidentified"
    candidates = {_match_key(competitor.get("name")), _match_key(_link_slug(competitor))}
    candidates.discard("")
    if not candidates:
        return True, "unidentified"
    for candidate in candidates:
        if ad_name == candidate or candidate in ad_name or ad_name in candidate:
            return True, "page name"
    return False, "page name"


def _ad_start(ad: dict) -> str:
    """The start date of a normalized OR raw ad item (newest-first sorting)."""
    for key in ("start_date", "ad_delivery_start_time", "first_shown_date", "startDate"):
        value = ad.get(key)
        if value:
            return str(value)[:10]
    return ""


def keep_latest_ads(ads: list[dict], limit: int = LATEST_ADS_PER_PLATFORM) -> list[dict]:
    """The newest ``limit`` ads by start date (undated ads last)."""

    def sort_key(ad: dict) -> tuple:
        return (_ad_start(ad), str(ad.get("ad_archive_id") or ad.get("adArchiveID") or ""))

    ordered = sorted(ads, key=sort_key, reverse=True)
    return ordered[:limit]


def _load_competitor_rows(db, competitor_id: str) -> list[dict]:
    """The row that was asked for plus every other platform row of the same brand."""
    row = db.table("competitors").select("*").eq("id", competitor_id).limit(1).execute().data
    if not row:
        raise ValueError(f"competitor {competitor_id} not found")
    first = row[0]
    rows = db.table("competitors").select("*").eq("name", first.get("name")).execute().data or []
    return rows or [first]


RETURNED_CAPTURE_COLUMN = "last_returned_capture_id"
# Set once the database is seen to lack the column (migration 065 not applied yet), so
# capture keeps working and stops retrying the column on every ad.
_returned_column_missing = False


def _missing_returned_column(exc: Exception) -> bool:
    return RETURNED_CAPTURE_COLUMN in str(exc)


def _upsert_ad(
    db, competitor_name: str, platform: str, ad: dict, now: str, *,
    insert_only: bool = False, capture_id: str | None = None,
) -> str | None:
    """Insert or refresh one ad row and return its stable id (never a new id).

    ``capture_id`` marks the capture that RETURNED the ad (``last_returned_capture_id``),
    whether or not the ad also gets a snapshot. A database without the column keeps
    working: the upsert is retried once without it.
    """
    global _returned_column_missing
    archive_hint = (
        ad.get("ad_archive_id") or ad.get("adArchiveID") or ad.get("ad_id") or ""
    )
    archive_id = derive_ad_archive_id({
        **ad,
        "ad_archive_id": archive_hint,
        "platform": platform,
        "competitor_name": competitor_name,
    })
    if not archive_id:
        logger.warning("Skipping an ad without a usable identity (platform=%s)", platform)
        return None
    # P4.2 STEP 2c: keep the poster image now, because the Meta CDN link expires. This
    # never raises and never touches the ad identity (platform + ad_archive_id).
    metrics = dict(ad.get("metrics") or {})
    cached_preview = cache_preview_image(ad)
    if cached_preview:
        metrics.update(cached_preview)
    record = {
        "competitor_name": competitor_name,
        "platform": platform,
        "ad_archive_id": archive_id,
        "source": ad.get("source") or "meta_ad_library",
        "ad_text": ad.get("ad_text"),
        "ad_format": ad.get("ad_format"),
        "cta_text": ad.get("cta_text"),
        "publisher_platforms": ad.get("publisher_platforms") or [],
        "is_active": ad.get("is_active"),
        "start_date": ad.get("start_date"),
        "end_date": ad.get("end_date"),
        "reach_estimate": ad.get("reach_estimate"),
        "spend_range": ad.get("spend_range"),
        "budget_tier": ad.get("budget_tier"),
        "country_captured": ad.get("country_captured"),
        "creative_urls": ad.get("creative_urls") or [],
        "ad_detail_url": ad.get("ad_detail_url"),
        "metrics": metrics or None,
        "raw_json": ad.get("raw_json"),
        "last_seen_at": now,
    }
    if capture_id and not _returned_column_missing:
        record[RETURNED_CAPTURE_COLUMN] = capture_id

    def _write(payload: dict) -> None:
        # P34: insert_only uses ON CONFLICT DO NOTHING, so an existing row is never modified.
        db.table("competitor_ads").upsert(
            [payload], on_conflict="platform,ad_archive_id", ignore_duplicates=insert_only,
        ).execute()

    try:
        _write(record)
    except Exception as exc:
        if RETURNED_CAPTURE_COLUMN not in record or not _missing_returned_column(exc):
            raise
        _returned_column_missing = True
        logger.warning("competitor_ads.%s is missing (apply migration 065); capturing without it",
                       RETURNED_CAPTURE_COLUMN)
        record.pop(RETURNED_CAPTURE_COLUMN, None)
        _write(record)
    found = (
        db.table("competitor_ads")
        .select("id")
        .eq("platform", platform)
        .eq("ad_archive_id", archive_id)
        .limit(1)
        .execute()
        .data
    )
    if not found:
        return None
    return str(found[0].get("id"))


def _insert_ad_snapshot(db, ad_id: str, capture_id: str, ad: dict, now: str,
                        ads_per_competitor: int | None = None) -> bool:
    db.table("competitor_ad_snapshots").insert({
        "ad_id": ad_id,
        "capture_id": capture_id,
        "captured_at": now,
        "is_active": ad.get("is_active"),
        "metrics": ad.get("metrics"),
        "raw_json": ad.get("raw_json"),
        # P4.1 A2 follow-up: history records which limit this capture used.
        "ads_per_competitor": ads_per_competitor,
    }).execute()
    return True



def capture_ads_for_row(
    db,
    competitor: dict,
    capture_id: str,
    *,
    country: str = DEFAULT_AD_COUNTRY,
    limit: int = LATEST_ADS_PER_PLATFORM,
    items: int | None = None,
    now: str | None = None,
    fetch=None,
    ads_per_competitor: int | None = None,
    insert_only: bool = False,
) -> PlatformStatus:
    """Ads for ONE competitor row: guard, newest N, stable ids, one snapshot each.

    ``ads_per_competitor`` (1-30, default 2) is the N chosen at click time: it is the
    number of newest ads kept AND it is stored on every snapshot of this capture, so
    the progress engine can compare two captures that used different limits.
    """
    platform = str(competitor.get("platform") or "").strip().lower()
    ad_platform = AD_PLATFORMS.get(platform)
    status = PlatformStatus(platform=platform, kind="ads")
    if not ad_platform:
        status.status = "skipped"
        status.message = TIKTOK_SKIP_MESSAGE if platform == "tiktok" else "no ad library for this platform"
        return status

    if ads_per_competitor is None:
        keep = validate_ads_per_competitor(limit)
    else:
        keep = validate_ads_per_competitor(ads_per_competitor)
    items = items if items is not None else items_to_request(keep)

    now = now or datetime.now(timezone.utc).isoformat()
    fetch = fetch or fetch_competitor_ads
    run_meta: dict = {}
    handle = str(competitor.get("handle") or "")
    # P5 STEP 1: only a real facebook.com URL is used as the Meta page link.
    page_url = meta_page_url(competitor, platform) or None
    if platform == "facebook" and not page_url and not competitor.get("facebook_page_id"):
        status.status = "skipped"
        status.message = (
            "no Facebook link: profile_url is not a facebook.com URL and the row has no "
            "facebook_url/handle or page id, so the Meta ad library was not called"
        )
        return status
    try:
        ads = fetch(
            ad_platform,
            handle,
            items,
            page_id=competitor.get("facebook_page_id"),
            page_url=page_url,
            country=country,
            run_meta=run_meta,
        )
    except Exception as exc:
        status.status = "error"
        status.message = f"{type(exc).__name__}: {exc}"
        logger.warning("Ad capture failed for %s: %s", platform, status.message)
        return status

    status.items = run_meta.get("items", len(ads))
    status.cost_usd = run_meta.get("cost_usd")
    kept = []
    for ad in ads or []:
        matches, how = advertiser_matches(ad, competitor)
        if not matches:
            status.dropped += 1
            logger.info(
                "Advertiser guard dropped an ad (platform=%s, matched_by=%s, ad=%s)",
                ad_platform, how, ad.get("page_name") or "unknown",
            )
            continue
        kept.append(ad)

    # Every advertiser-matched ad the actor returned is stored (once, deduped) and marked
    # as returned by THIS capture, so an ad that is still running but outside the newest
    # N is not mistaken for an ended one. Only the newest N get a snapshot (that set is
    # what the progress report compares), so progress facts are unchanged.
    newest = keep_latest_ads(kept, keep)
    newest_ids = {id(ad) for ad in newest}
    competitor_name = str(competitor.get("name") or "")
    for ad in newest:
        ad_id = _upsert_ad(
            db, competitor_name, ad_platform, ad, now,
            insert_only=insert_only, capture_id=capture_id,
        )
        if not ad_id:
            continue
        _insert_ad_snapshot(db, ad_id, capture_id, ad, now, ads_per_competitor=keep)
        status.kept += 1
        status.snapshots += 1
    for ad in kept:
        if id(ad) in newest_ids:
            continue
        try:
            if _upsert_ad(
                db, competitor_name, ad_platform, ad, now,
                insert_only=insert_only, capture_id=capture_id,
            ):
                status.returned_only += 1
        except Exception as exc:  # an extra ad failing never loses the kept ones
            logger.warning("Could not store a returned ad (%s): %s", ad_platform, type(exc).__name__)

    # P4.1 A2 (STEP 0d): ads from the MATCHING page prove the link. Store the page id
    # the payload reported and set verified_at - only here, never when a link is typed.
    if status.kept and platform == "facebook":
        page_ids = [str(ad.get("page_id")) for ad in kept if ad.get("page_id")]
        if page_ids:
            try:
                db.table("competitors").update({
                    "facebook_page_id": page_ids[0],
                    "verified_at": now,
                }).eq("id", competitor.get("id")).execute()
                competitor["facebook_page_id"] = page_ids[0]
                competitor["verified_at"] = now
            except Exception as exc:  # verification is never fatal
                logger.warning("Could not store the verified page id: %s", type(exc).__name__)

    if status.items == 0:
        status.status = "empty"
        status.message = status.message or "the actor returned no items"
    elif status.kept == 0 and status.status == "ok":
        # P4.1 A2 follow-up (found by the coverage run): the Meta actor answers a page
        # with no active ads with ONE blank item (no ad id, no page id, no text). Saying
        # "ok" there hides why nothing was kept, so name the actual reason.
        status.status = "empty"
        if status.dropped:
            status.message = f"the advertiser guard dropped all {status.dropped} returned ad(s)"
        else:
            status.message = (
                "no usable ad in the response (the actor returned a blank item: "
                "no ad id and no page id - normally a page with no active ads)"
            )
    return status


def facebook_stats_from_ads(db, competitor_name: str) -> dict | None:
    """Page numbers the Meta ad payload already carries (no extra actor, no token).

    The stored ``raw_json`` of a brand's ads contains ``snapshot.pageLikeCount`` and
    ``snapshot.pageCategories``. There is NO follower count anywhere in that payload,
    so ``followers_count`` stays None and only the page likes are returned.
    """
    try:
        rows = (
            db.table("competitor_ads")
            .select("raw_json,last_seen_at")
            .eq("competitor_name", competitor_name)
            .eq("platform", "meta")
            .order("last_seen_at", desc=True)
            .limit(5)
            .execute()
            .data
            or []
        )
    except Exception as exc:
        logger.warning("Could not read stored ad payloads: %s", type(exc).__name__)
        return None
    for row in rows:
        raw = row.get("raw_json") or {}
        snapshot = raw.get("snapshot") if isinstance(raw.get("snapshot"), dict) else {}
        likes = _as_int(snapshot.get("pageLikeCount"))
        if likes is None:
            continue
        return {
            "followers_count": None,
            "following_count": None,
            "post_count": None,
            "likes_total": likes,
            "raw_json": {
                "source": "meta_ad_payload",
                "pageLikeCount": likes,
                "pageCategories": snapshot.get("pageCategories"),
                "pageName": raw.get("pageName") or snapshot.get("pageName"),
            },
        }
    return None


def capture_profile_for_row(
    db,
    competitor: dict,
    capture_id: str,
    *,
    now: str | None = None,
    fetch=None,
    ads_per_competitor: int | None = None,
    budget: ProfileCostBudget | None = None,
) -> PlatformStatus:
    """One profile snapshot for ONE competitor row (NULL numbers when unavailable).

    ``budget`` is the shared per-run profile-cost ceiling. A row is skipped before a call
    when the remaining budget cannot cover the call estimate, so a long brand list never
    spends without bound. A failure is recorded on the row and never aborts the run.
    """
    platform = str(competitor.get("platform") or "").strip().lower()
    status = PlatformStatus(platform=platform, kind="profile")
    now = now or datetime.now(timezone.utc).isoformat()
    fetch = fetch or fetch_profile_stats
    handle = str(competitor.get("handle") or "")
    if platform == "facebook":
        handle = facebook_page_url_for(competitor)
        if not handle:
            status.status = "skipped"
            status.message = (
                "no usable Facebook page link: profile_url/handle is not a facebook.com URL or a slug"
            )
            return status

    reserved = False
    if budget is not None and platform in PROFILE_PLATFORMS:
        reserved = budget.reserve()
        if not reserved:
            status.status = "skipped"
            status.message = (
                f"profile cost cap reached (${budget.cap_usd:.2f} per run; "
                f"estimated ${budget.estimate_usd:.2f} per call)"
            )
            return status

    run_meta: dict = {}
    try:
        stats = fetch(platform, handle, run_meta=run_meta)
    except TypeError:
        # A test double or an older scraper without run_meta.
        stats = fetch(platform, handle)
    except Exception as exc:
        stats = None
        status.status = "error"
        status.message = f"{type(exc).__name__}: {exc}"
        logger.warning("Profile capture failed for %s: %s", platform, status.message)

    # P18: profile snapshots are real actor runs; record their cost so the check total is
    # not just the ad-library spend (it was $0.232 recorded vs $1.31 actual).
    status.cost_usd = run_meta.get("cost_usd")
    if budget is not None and reserved:
        budget.settle(status.cost_usd)
    stats = stats if isinstance(stats, dict) else {}
    failure_reason = str(stats.get("error") or stats.get("reason") or "").strip()
    source_note = None

    if platform == "facebook":
        # P4.1 A2 follow-up: the Meta ad payload already carries page likes. It never
        # carries followers, so it may only FILL a missing number; merging (not
        # replacing) is what keeps a follower count the page actor just returned.
        if _as_int(stats.get("followers_count")) is None or _as_int(stats.get("likes_total")) is None:
            fallback = facebook_stats_from_ads(db, str(competitor.get("name") or ""))
            if fallback:
                had_followers = _as_int(stats.get("followers_count")) is not None
                stats = merge_profile_stats(stats, fallback)
                if _as_int(stats.get("followers_count")) is None:
                    source_note = (
                        "page likes from the stored Meta ad payload; the payload has no "
                        "follower count"
                    )
                elif not had_followers:
                    source_note = "page likes filled from the stored Meta ad payload"
                else:
                    source_note = "missing page likes filled from the stored Meta ad payload"

    followers = _as_int(stats.get("followers_count"))
    following = _as_int(stats.get("following_count"))
    posts_count = _as_int(stats.get("post_count"))
    likes_total = _as_int(stats.get("likes_total"))

    db.table("competitor_profile_snapshots").insert({
        "competitor_id": competitor.get("id"),
        "platform": platform,
        "capture_id": capture_id,
        "captured_at": now,
        "followers": followers,
        "following": following,
        "posts_count": posts_count,
        "likes_total": likes_total,
        "raw_json": stats.get("raw_json"),
        # P4.1 A2 follow-up: the same limit the ads of this capture were kept with.
        "ads_per_competitor": ads_per_competitor,
    }).execute()
    status.snapshots = 1
    status.followers = followers

    if stats:
        # verified_at is written only here: a scrape actually returned this profile.
        db.table("competitors").update({
            "verified_at": now,
            "last_scraped_at": now,
        }).eq("id", competitor.get("id")).execute()
        page_id = stats.get("page_id")
        if platform == "facebook" and page_id and not competitor.get("facebook_page_id"):
            # P18 STEP 3: the page actor already returns the page id, so keep it for the
            # next Meta ads check (queried by id instead of by name/link). Additive: an
            # existing id is never overwritten.
            try:
                db.table("competitors").update({
                    "facebook_page_id": str(page_id),
                }).eq("id", competitor.get("id")).execute()
                competitor["facebook_page_id"] = str(page_id)
            except Exception as exc:  # persistence of the id is never fatal
                logger.warning("Could not store the Facebook page id: %s", type(exc).__name__)
        if followers is None:
            # A missing follower count is "empty", not "ok": the reason is kept.
            status.status = "empty"
            note = source_note or "profile returned without a follower count"
            status.message = f"{failure_reason}; {note}" if failure_reason else note
        elif failure_reason:
            status.status = "ok"
            status.message = f"{failure_reason}; kept the numbers the actor returned"
        elif source_note:
            status.status = "ok"
            status.message = source_note
    else:
        if status.status != "error":
            status.status = "error" if failure_reason else "empty"
        status.message = status.message or failure_reason or (
            "the scraper returned no profile data (follower count stored as NULL)"
        )
    return status



def diagnose_guard(
    db,
    competitor: dict,
    *,
    country: str = DEFAULT_AD_COUNTRY,
    items: int = ITEMS_REQUESTED_PER_PLATFORM,
    fetch=None,
) -> dict:
    """Run the ad query and report the page identity WITHOUT storing anything.

    Used by ``--diagnose`` to explain a guard that drops every returned ad: it prints
    the saved link, the expected page id/name and every distinct returned
    pageId/pageName with a count and the matcher's verdict.
    """
    from collections import Counter

    platform = str(competitor.get("platform") or "").strip().lower()
    ad_platform = AD_PLATFORMS.get(platform)
    fetch = fetch or fetch_competitor_ads
    report = {
        "competitor": competitor.get("name"),
        "platform": platform,
        "link": competitor.get("profile_url") or competitor.get("handle"),
        "expected_page_id": competitor.get("facebook_page_id"),
        "expected_name": competitor.get("name"),
        "link_slug": _link_slug(competitor),
        "items": 0,
        "returned": [],
        "matches": 0,
        "drops": 0,
    }
    if not ad_platform:
        report["error"] = "no ad library for this platform"
        return report
    run_meta: dict = {}
    try:
        ads = fetch(
            ad_platform,
            str(competitor.get("handle") or ""),
            items,
            page_id=competitor.get("facebook_page_id"),
            page_url=competitor.get("profile_url") or competitor.get("handle"),
            country=country,
            run_meta=run_meta,
        )
    except Exception as exc:
        report["error"] = f"{type(exc).__name__}: {exc}"
        return report
    report["items"] = run_meta.get("items", len(ads))
    seen = Counter()
    verdict = {}
    for ad in ads or []:
        key = (str(ad.get("page_id")), str(ad.get("page_name")))
        seen[key] += 1
        matches, how = advertiser_matches(ad, competitor)
        verdict[key] = f"{'match' if matches else 'DROP'} ({how})"
    report["returned"] = [
        {"page_id": key[0], "page_name": key[1], "count": count, "verdict": verdict[key]}
        for key, count in seen.most_common()
    ]
    report["matches"] = sum(count for key, count in seen.items() if verdict[key].startswith("match"))
    report["drops"] = sum(count for key, count in seen.items() if verdict[key].startswith("DROP"))
    return report


def print_guard_diagnosis(report: dict) -> None:
    """Names and counts only (no ad text, no ids beyond the page id)."""
    print(f"[DIAG] competitor={report.get('competitor')} platform={report.get('platform')}")
    print(f"[DIAG]   saved link        : {report.get('link')}")
    print(f"[DIAG]   link slug         : {report.get('link_slug')}")
    print(f"[DIAG]   expected page id  : {report.get('expected_page_id')}")
    print(f"[DIAG]   expected name     : {report.get('expected_name')}")
    print(f"[DIAG]   items returned    : {report.get('items')} (nothing stored)")
    if report.get("error"):
        print(f"[DIAG]   error             : {report['error']}")
    for row in report.get("returned") or []:
        print(
            f"[DIAG]   returned pageId={row['page_id']} pageName={row['page_name']!r} "
            f"count={row['count']} -> {row['verdict']}"
        )
    print(f"[DIAG]   matches={report.get('matches')} drops={report.get('drops')}")


def capture_competitor(
    competitor_id: str,
    *,
    db=None,
    country: str = DEFAULT_AD_COUNTRY,
    limit: int | None = None,
    items: int | None = None,
    ad_fetch=None,
    profile_fetch=None,
    ads_per_competitor: int | None = None,
    profile_budget: ProfileCostBudget | None = None,
    profile_cost_cap_usd: float | None = None,
    profile_call_est_usd: float | None = None,
) -> CaptureResult:
    """Capture one competitor's ads and profile growth under ONE capture_id.

    Every platform row of the competitor is captured with the same capture_id. A
    failure on one platform is recorded in ``errors`` and never aborts the others.

    ``ads_per_competitor`` is the N chosen at click time (1-30, default 2). It is kept
    on every ad snapshot and profile snapshot of this capture, so a later check that
    uses a different N can still compare like with like.
    """
    db = db or get_db()
    per_competitor = validate_ads_per_competitor(
        ads_per_competitor if ads_per_competitor is not None else limit,
        default=DEFAULT_ADS_PER_COMPETITOR,
    )
    items = items if items is not None else items_to_request(per_competitor)
    if profile_budget is None:
        profile_budget = ProfileCostBudget(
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
    capture_id = str(uuid.uuid4())
    now = datetime.now(timezone.utc).isoformat()
    rows = _load_competitor_rows(db, competitor_id)
    name = str(rows[0].get("name") or "")
    result = CaptureResult(
        capture_id=capture_id, competitor_name=name, ads_per_competitor=per_competitor,
    )

    # Instagram and Facebook share the Meta ad library, so capture its ads from ONE
    # row only (the one with a verified page id / link), not twice per capture.
    ad_row_for: dict[str, str] = {}
    for row in rows:
        ad_platform = AD_PLATFORMS.get(str(row.get("platform") or "").strip().lower())
        if not ad_platform:
            continue
        score = (
            (2 if row.get("facebook_page_id") else 0)
            + (1 if row.get("profile_url") else 0)
            + (1 if str(row.get("platform")).lower() == "facebook" else 0)
        )
        current = ad_row_for.get(ad_platform)
        if current is None or score > current[0]:
            ad_row_for[ad_platform] = (score, str(row.get("id")))

    for row in rows:
        platform = str(row.get("platform") or "").strip().lower()
        ad_platform = AD_PLATFORMS.get(platform)
        if ad_platform and ad_row_for.get(ad_platform, (0, None))[1] != str(row.get("id")):
            result.ads.append(PlatformStatus(
                platform=platform, kind="ads", status="skipped",
                message=f"{ad_platform} ads are captured once per capture, from another row",
            ))
        else:
            try:
                result.ads.append(
                    capture_ads_for_row(
                        db, row, capture_id, country=country, limit=per_competitor,
                        items=items, now=now, fetch=ad_fetch,
                        ads_per_competitor=per_competitor,
                    )
                )
            except Exception as exc:
                message = f"ads/{platform}: {type(exc).__name__}: {exc}"
                result.errors.append(message)
                result.ads.append(PlatformStatus(
                    platform=platform, kind="ads", status="error", message=message,
                ))
        try:
            result.profiles.append(
                capture_profile_for_row(
                    db, row, capture_id, now=now, fetch=profile_fetch,
                    ads_per_competitor=per_competitor, budget=profile_budget,
                )
            )
        except Exception as exc:
            message = f"profile/{row.get('platform')}: {type(exc).__name__}: {exc}"
            result.errors.append(message)
            result.profiles.append(PlatformStatus(
                platform=str(row.get("platform") or ""), kind="profile",
                status="error", message=message,
            ))

    for status in result.ads + result.profiles:
        if status.status == "error" and status.message and status.message not in result.errors:
            result.errors.append(f"{status.kind}/{status.platform}: {status.message}")

    logger.info(
        "Capture done: capture_id=%s competitor=%s ads_kept=%d dropped=%d snapshots=%d errors=%d",
        capture_id, name, result.ads_kept, result.ads_dropped, result.snapshots, len(result.errors),
    )
    return result


def active_profile_rows(db, platforms: tuple[str, ...] = PROFILE_PLATFORMS) -> list[dict]:
    """Every active competitor row on a platform whose profile has an actor."""
    wanted = {str(platform).lower() for platform in platforms}
    rows = db.table("competitors").select("*").execute().data or []
    selected = []
    for row in rows:
        if row.get("is_active") is False:
            continue
        platform = str(row.get("platform") or "").strip().lower()
        if platform not in wanted:
            continue
        if platform == "facebook" and not facebook_page_url_for(row):
            continue
        selected.append(row)
    return selected


def profile_actor_for(platform: str) -> str:
    key = str(platform or "").strip().lower()
    if key == "facebook":
        return APIFY_ACTORS["facebook_pages"]
    if key == "youtube":
        return APIFY_ACTORS["youtube"]
    if key == "instagram":
        return APIFY_ACTORS["profile_reserve"]
    if key == "tiktok":
        return APIFY_ACTORS["tiktok"]
    return "(no profile actor)"


def print_profile_plan(rows: list[dict], *, budget: ProfileCostBudget) -> None:
    """Names, counts, actors and the cost cap only; calls no actor and writes nothing."""
    capped = "none" if budget.cap_usd is None else f"${budget.cap_usd:.2f}"
    print(
        f"[PLAN] profiles rows={len(rows)} cap={capped} "
        f"estimate_per_call=${budget.estimate_usd:.2f} mode=plan-only"
    )
    for row in rows:
        platform = str(row.get("platform") or "").strip().lower()
        link = (
            facebook_page_url_for(row) if platform == "facebook"
            else str(row.get("profile_url") or row.get("handle") or "")
        )
        print(
            f"[PLAN] name={row.get('name')} platform={platform} "
            f"actor={profile_actor_for(platform)} link={link or '(none)'} "
            f"estimated=${budget.estimate_usd:.2f}"
        )


def capture_profiles_only(
    db,
    rows: list[dict],
    *,
    capture_id: str | None = None,
    now: str | None = None,
    fetch=None,
    budget: ProfileCostBudget | None = None,
    cancel_check=None,
    on_progress=None,
) -> list[PlatformStatus]:
    """Profile-only capture for a list of rows, with one shared cost ceiling.

    This is the same service function the normal check uses. An ordinary row failure is
    recorded as an error status and the loop continues; once the budget is exhausted the
    remaining rows are skipped without an actor call. An Apify quota/credit error is
    different: it stops the batch, and the remaining targets are recorded as skipped.
    ``cancel_check`` is the worker's Stop scan hook; when it returns true the remaining
    targets are recorded as skipped and no further actor call is made.
    """
    from competitors.scan_progress import format_target_label

    def _emit_progress(done: int, total: int, label: str) -> None:
        if on_progress is None:
            return
        try:
            on_progress(done, total, label)
        except Exception:
            pass

    def _row_label(item: dict) -> str:
        return format_target_label(item.get("name") or item.get("handle"), item.get("platform"))

    budget = budget or ProfileCostBudget()
    capture_id = capture_id or str(uuid.uuid4())
    now = now or datetime.now(timezone.utc).isoformat()
    statuses: list[PlatformStatus] = []
    if rows:
        _emit_progress(0, len(rows), _row_label(rows[0]))
    else:
        _emit_progress(0, 0, "")
    for index, row in enumerate(rows):
        if cancel_check is not None and cancel_check():
            for skipped_row in rows[index:]:
                platform = str(skipped_row.get("platform") or "").strip().lower()
                statuses.append(PlatformStatus(
                    platform=platform, kind="profile", status="skipped",
                    message="skipped because the scan was stopped",
                ))
            logger.warning(
                "Profile capture stopped on a cancel request; %d target(s) skipped",
                len(rows) - index,
            )
            break
        try:
            status = capture_profile_for_row(
                db, row, capture_id, now=now, fetch=fetch, budget=budget,
            )
        except Exception as exc:  # one row failing never aborts the list
            platform = str(row.get("platform") or "").strip().lower()
            status = PlatformStatus(
                platform=platform, kind="profile", status="error",
                message=f"{type(exc).__name__}: {exc}",
            )
            logger.warning("Profile capture failed for %s/%s: %s", row.get("name"), platform, status.message)
        statuses.append(status)
        quota_stopped = (
            status.status == "error"
            and is_apify_quota_error(status.message or "")
        )
        next_label = (
            _row_label(rows[index + 1])
            if (index + 1 < len(rows) and not quota_stopped)
            else _row_label(row)
        )
        _emit_progress(index + 1, len(rows), next_label)
        if quota_stopped:
            reason = status.message or "Apify quota/credit exhausted"
            for skipped_row in rows[index + 1:]:
                platform = str(skipped_row.get("platform") or "").strip().lower()
                statuses.append(PlatformStatus(
                    platform=platform, kind="profile", status="skipped",
                    message=f"skipped after an Apify quota/credit error: {reason}",
                ))
            logger.warning(
                "Profile capture stopped on an Apify quota/credit error; %d target(s) skipped",
                len(rows) - index - 1,
            )
            break
    return statuses


def print_capture_plan(rows: list[dict], *, country: str, items: int | None, limit: int) -> None:
    """What a run would do (names and counts only, no actor call)."""
    items = items or items_to_request(limit)
    print(f"[PLAN] country={country} items_per_platform={items} keep_newest={limit}")
    for row in rows:
        platform = str(row.get("platform") or "").lower()
        ad_platform = AD_PLATFORMS.get(platform) or "none"
        page = row.get("facebook_page_id") or "(no page id)"
        link = row.get("profile_url") or row.get("handle") or "(no link)"
        verified = row.get("verified_at") or "never"
        print(
            f"[PLAN] platform={platform} ads={ad_platform} page_id={page} "
            f"link={link} verified_at={verified}"
        )


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(
        prog="python -m competitors.ad_capture",
        description="Capture one competitor's latest ads and profile growth (no schedule).",
    )
    parser.add_argument("--competitor-id", help="competitors.id of any platform row")
    parser.add_argument("--name", help="competitor name (instead of an id)")
    parser.add_argument("--country", default=DEFAULT_AD_COUNTRY, help="country the ad query is made for")
    parser.add_argument("--items", type=int, default=None,
                        help="items to request per platform (default max(30, --ads-per-competitor))")
    parser.add_argument("--ads-per-competitor", "--limit", dest="ads_per_competitor", type=int,
                        default=DEFAULT_ADS_PER_COMPETITOR,
                        help="how many of the newest ads to keep per competitor (1-30, default 2)")
    parser.add_argument("--dry-run", action="store_true",
                        help="print the plan and call no actor and write nothing")
    parser.add_argument("--diagnose", action="store_true",
                        help="run the ad query once per row and explain the advertiser guard; stores nothing")
    parser.add_argument("--yes", action="store_true",
                        help=f"confirm a run over {MAX_ITEMS_WITHOUT_CONFIRMATION} items per platform")
    parser.add_argument("--profiles-only", action="store_true",
                        help="capture only profile numbers (followers/subscribers), no ads")
    parser.add_argument("--all-active", action="store_true",
                        help="with --profiles-only: every active competitor on a profile platform")
    parser.add_argument("--platform",
                        help="only rows on this platform (e.g. youtube, facebook); accepts a comma list")
    parser.add_argument("--max-profile-cost", type=float, default=None,
                        help="profile actor ceiling for this run, in USD "
                             f"(default ${DEFAULT_PROFILE_COST_CAP_USD:.2f})")
    parser.add_argument("--profile-call-est", type=float, default=None,
                        help="cost reserved before each profile call, in USD "
                             f"(default ${DEFAULT_PROFILE_CALL_EST_COST_USD:.2f})")
    args = parser.parse_args(argv)

    if args.all_active and not args.profiles_only:
        parser.error("--all-active is only supported with --profiles-only")
    if not args.competitor_id and not args.name and not args.all_active:
        parser.error("--competitor-id, --name or --all-active --profiles-only is required")

    db = get_db()
    if args.all_active:
        rows = active_profile_rows(db)
    elif args.competitor_id:
        rows = _load_competitor_rows(db, args.competitor_id)
    else:
        rows = db.table("competitors").select("*").eq("name", args.name).execute().data or []
        if not rows:
            print(f"[FAIL] no competitor named {args.name!r}")
            return 1

    if args.platform:
        wanted = {part.strip().lower() for part in str(args.platform).split(",") if part.strip()}
        rows = [row for row in rows if str(row.get("platform") or "").strip().lower() in wanted]
        if not rows:
            print(f"[FAIL] no competitor rows for platform {args.platform!r}")
            return 1

    budget = ProfileCostBudget(
        cap_usd=(
            args.max_profile_cost
            if args.max_profile_cost is not None
            else DEFAULT_PROFILE_COST_CAP_USD
        ),
        estimate_usd=(
            args.profile_call_est
            if args.profile_call_est is not None
            else DEFAULT_PROFILE_CALL_EST_COST_USD
        ),
    )
    if args.profiles_only:
        print_profile_plan(rows, budget=budget)
        if args.dry_run:
            return 0
        statuses = capture_profiles_only(db, rows, fetch=None, budget=budget)
        print(f"[OK] profiles_only rows={len(rows)} budget={budget.to_dict()}")
        for status in statuses:
            cost = "unknown" if status.cost_usd is None else f"${float(status.cost_usd):.4f}"
            print(
                f"  profiles platform={status.platform:10s} status={status.status:11s} "
                f"followers={status.followers} snapshots={status.snapshots} cost={cost} "
                f"{status.message or ''}"
            )
        return 0

    print_capture_plan(rows, country=args.country, items=args.items, limit=args.ads_per_competitor)
    if args.dry_run:
        return 0
    if args.diagnose:
        for row in rows:
            print_guard_diagnosis(diagnose_guard(
                db, row, country=args.country, items=args.items or items_to_request(args.ads_per_competitor),
            ))
        return 0
    requested_items = args.items or items_to_request(args.ads_per_competitor)
    if requested_items > MAX_ITEMS_WITHOUT_CONFIRMATION and not args.yes:
        print(
            f"[STOP] {requested_items} items per platform is above "
            f"{MAX_ITEMS_WITHOUT_CONFIRMATION}; re-run with --yes to spend it"
        )
        return 1

    result = capture_competitor(
        str(rows[0].get("id")), db=db, country=args.country,
        ads_per_competitor=args.ads_per_competitor, items=args.items,
    )
    print(
        f"[OK] capture_id={result.capture_id} competitor={result.competitor_name} "
        f"ads_per_competitor={result.ads_per_competitor}"
    )
    for status in result.ads + result.profiles:
        cost = "unknown" if status.cost_usd is None else f"${float(status.cost_usd):.4f}"
        print(
            f"  {status.kind:7s} platform={status.platform:10s} status={status.status:11s} "
            f"items={status.items} kept={status.kept} dropped={status.dropped} "
            f"snapshots={status.snapshots} followers={status.followers} cost={cost} "
            f"{status.message or ''}"
        )
    if result.errors:
        print(f"[WARN] {len(result.errors)} platform error(s)")
        for message in result.errors:
            print(f"  - {message}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

