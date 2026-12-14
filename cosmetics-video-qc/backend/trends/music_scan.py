"""Latest Music: the YouTube Music chart plus the sounds our scanned reels use.

View-only. This module lists songs and finds a YouTube video to embed; it never downloads
or extracts audio. Two sources feed one ``trend_music`` table:

1. **Chart**: ``videos.list chart=mostPopular videoCategoryId=10`` for Sri Lanka and the
   USA (1 quota unit each). Verified live: LK returns fresh Sinhala/Tamil/Indian songs.
2. **Sounds**: TikTok and Instagram reels already in ``trend_items`` carry the sound they
   use. Licensed sounds used by several reels are matched ONCE to a YouTube Music video
   with ``search.list`` (100 units, capped per run, cached in ``trend_sound_matches``), so
   the team can play them. Original sounds ("original sound - x") are skipped.

A shortlist is never lost: a song seen again keeps ``status``, ``shortlisted_at`` and
``first_seen_at``, and rows are never deleted. The YouTube key is never logged.
"""

from __future__ import annotations

import hashlib
import logging
from datetime import datetime, timezone
from typing import Any

from trends import repository
from trends.constants import (
    MUSIC_CATEGORY_ID,
    MUSIC_MAX_SOUND_SEARCHES,
    MUSIC_INCLUDE_CHART,
    MUSIC_MAX_REEL_SOUNDS,
    MUSIC_MIN_RELEVANCE,
    MUSIC_QUOTA_CAP,
    MUSIC_REGIONS,
    MUSIC_RESULTS_PER_REGION,
    MUSIC_SOURCE_CHART,
    MUSIC_SOURCE_SOUND,
    MUSIC_STATUS_NEW,
    YOUTUBE_LIST_QUOTA_UNITS,
    YOUTUBE_SEARCH_QUOTA_UNITS,
)
from trends.music_title import clean_music_title, sound_key
from trends.youtube_scan import (
    SEARCH_URL,
    VIDEOS_URL,
    Getter,
    YoutubeKeyMissing,
    YoutubeQuotaError,
    _api_key,
    _chart,
    _chunks,
    _Client,
    _default_getter,
)

logger = logging.getLogger("trends.music_scan")

WATCH_URL = "https://www.youtube.com/watch?v="
_ORIGINAL_PREFIXES = ("original sound", "original audio", "som original", "sonido original")
# Reel platforms whose scans carry a sound (Facebook gives none, YouTube is the source).
SOUND_PLATFORMS = ("tiktok", "instagram")


def _int(value: Any) -> int | None:
    try:
        return int(value)
    except (TypeError, ValueError):
        return None


def _thumbnail(snippet: dict) -> str | None:
    thumbs = snippet.get("thumbnails") if isinstance(snippet.get("thumbnails"), dict) else {}
    for name in ("high", "medium", "standard", "default"):
        url = (thumbs.get(name) or {}).get("url") if isinstance(thumbs.get(name), dict) else None
        if url:
            return str(url)
    return None


def music_row_from_video(resource: dict, *, now: datetime) -> dict | None:
    """One ``videos.list`` resource as a ``trend_music`` row (no region/rank yet)."""
    video_id = str((resource or {}).get("id") or "")
    snippet = (resource or {}).get("snippet") or {}
    if not video_id or not snippet:
        return None
    stats = (resource or {}).get("statistics") or {}
    title = str(snippet.get("title") or "")
    channel = str(snippet.get("channelTitle") or "")
    song, artist = clean_music_title(title, channel)
    return {
        "video_id": video_id,
        "source": MUSIC_SOURCE_CHART,
        "title_raw": title,
        "song": song,
        "artist": artist,
        "channel": channel or None,
        "thumbnail_url": _thumbnail(snippet),
        "link": f"{WATCH_URL}{video_id}",
        "published_at": snippet.get("publishedAt"),
        "view_count": _int(stats.get("viewCount")),
        "regions": [],
        "rank_lk": None,
        "rank_us": None,
        "reel_count": 0,
        "reel_platforms": [],
        "sound_key": None,
        "status": MUSIC_STATUS_NEW,
        "first_seen_at": now.isoformat(),
        "last_seen_at": now.isoformat(),
    }


def chart_rows(client: _Client, *, now: datetime, notes: list[str]) -> dict[str, dict]:
    """video_id -> row for every region's chart, with the rank in each region."""
    rows: dict[str, dict] = {}
    for region, code in MUSIC_REGIONS.items():
        try:
            resources = _chart(client, MUSIC_CATEGORY_ID, code, MUSIC_RESULTS_PER_REGION)
        except YoutubeQuotaError:
            raise
        except RuntimeError as exc:
            notes.append(f"{code} chart unavailable: {exc}")
            continue
        for rank, resource in enumerate(resources, start=1):
            row = music_row_from_video(resource, now=now)
            if not row:
                continue
            existing = rows.setdefault(row["video_id"], row)
            if region not in existing["regions"]:
                existing["regions"].append(region)
            existing[f"rank_{region}"] = rank
    return rows


def _reel_strength(item: dict) -> tuple[int, int]:
    """Views first, likes second (Instagram hides plays), so the best reel wins."""
    return (_int(item.get("views")) or 0, _int(item.get("likes")) or 0)


def _is_original(item: dict) -> bool:
    title = str(item.get("sound_title") or "").strip().lower()
    return item.get("sound_original") is True or title.startswith(_ORIGINAL_PREFIXES)


def tiktok_sound_link(sound_id: str | None) -> str | None:
    """The public TikTok page of a sound. The slug is ignored by TikTok; the id decides."""
    clean = "".join(ch for ch in str(sound_id or "") if ch.isdigit())
    return f"https://www.tiktok.com/music/original-sound-{clean}" if clean else None


def aggregate_sounds(items: list[dict]) -> list[dict]:
    """One entry per sound, best reel first (by the reel's views).

    The reel with the most views is the evidence the sound works, so it is kept with the
    sound (its id, platform, views and link). Sounds rarely repeat across niche scans, so
    there is no minimum number of reels; the list is the top MUSIC_MAX_REEL_SOUNDS.
    """
    groups: dict[str, dict] = {}
    for item in items:
        title = str(item.get("sound_title") or "").strip()
        artist = str(item.get("sound_artist") or "").strip()
        platform = str(item.get("platform") or "tiktok")
        if not title or platform not in SOUND_PLATFORMS:
            continue
        key = sound_key(title, artist)
        group = groups.get(key)
        if group is None:
            group = groups[key] = {
                "sound_key": key,
                "title": title,
                "artist": artist,
                "sound_id": str(item.get("sound_id") or "") or None,
                "original": _is_original(item),
                "reels": set(),
                "platforms": set(),
                "best": item,
            }
        group["reels"].add(str(item.get("video_id")))
        group["platforms"].add(platform)
        if _reel_strength(item) > _reel_strength(group["best"]):
            group["best"] = item
    result = []
    for group in groups.values():
        best = group["best"]
        result.append(
            {
                "sound_key": group["sound_key"],
                "title": group["title"],
                "artist": group["artist"],
                "sound_id": group["sound_id"],
                "original": group["original"],
                "reel_count": len(group["reels"]),
                "reel_platforms": sorted(group["platforms"]),
                "reel_video_id": str(best.get("video_id")),
                "reel_platform": str(best.get("platform") or "tiktok"),
                "reel_views": _int(best.get("views")) or None,
                "reel_link": best.get("link"),
                "strength": _reel_strength(best),
            }
        )
    result.sort(key=lambda entry: (entry["strength"][0], entry["strength"][1], entry["sound_key"]), reverse=True)
    return result[:MUSIC_MAX_REEL_SOUNDS]


def _search_match(client: _Client, title: str, artist: str) -> str | None:
    """The first YouTube Music video for a sound, or None. Costs 100 quota units."""
    body = client.call(
        SEARCH_URL,
        {
            "part": "snippet",
            "q": f"{title} {artist}".strip(),
            "type": "video",
            "videoCategoryId": MUSIC_CATEGORY_ID,
            "maxResults": 1,
        },
        YOUTUBE_SEARCH_QUOTA_UNITS,
    )
    for item in body.get("items") or []:
        video_id = str(((item or {}).get("id") or {}).get("videoId") or "")
        if video_id:
            return video_id
    return None


def _reel_fields(sound: dict) -> dict:
    return {
        "reel_count": sound["reel_count"],
        "reel_platforms": sound["reel_platforms"],
        "sound_key": sound["sound_key"],
        "reel_video_id": sound["reel_video_id"],
        "reel_platform": sound["reel_platform"],
        "reel_views": sound["reel_views"],
        "sound_original": sound["original"],
    }


def reel_only_row(sound: dict, *, now: datetime) -> dict:
    """A sound with no YouTube video (an original sound, or a song we could not match).

    It plays as the reel that uses it, in TikTok's or Instagram's own embed, and links to
    the sound's TikTok page. No audio is fetched or stored.
    """
    platform = sound["reel_platform"]
    raw_id = sound["sound_id"] or hashlib.md5(sound["sound_key"].encode("utf-8")).hexdigest()[:12]
    link = tiktok_sound_link(sound["sound_id"]) if platform == "tiktok" else None
    title = sound["title"]
    row = {
        "video_id": f"{platform}-sound:{raw_id}",
        "source": MUSIC_SOURCE_SOUND,
        "title_raw": title,
        "song": title,
        "artist": sound["artist"],
        "channel": None,
        "thumbnail_url": None,
        "link": link or sound.get("reel_link"),
        "sound_link": link,
        "published_at": None,
        "view_count": None,
        "regions": [],
        "rank_lk": None,
        "rank_us": None,
        "status": MUSIC_STATUS_NEW,
        "first_seen_at": now.isoformat(),
        "last_seen_at": now.isoformat(),
    }
    row.update(_reel_fields(sound))
    return row


def sound_rows(
    db: Any, client: _Client, items: list[dict], *, now: datetime, notes: list[str]
) -> tuple[list[dict], int]:
    """``(rows, searches_made)``: one row per top reel sound.

    Licensed songs are matched once to a YouTube Music video (cached) and play in our
    YouTube player; originals and unmatched songs become reel-only rows.
    """
    sounds = aggregate_sounds(items)
    if not sounds:
        return [], 0
    licensed = [sound for sound in sounds if not sound["original"]]  # originals are filtered earlier too
    cache = repository.get_sound_matches(db, [sound["sound_key"] for sound in licensed])
    searches = 0
    for sound in licensed:
        if sound["sound_key"] in cache:
            continue
        if searches >= MUSIC_MAX_SOUND_SEARCHES:
            break
        try:
            match = _search_match(client, sound["title"], sound["artist"])
        except YoutubeQuotaError as exc:
            notes.append(str(exc))
            break
        except RuntimeError as exc:
            notes.append(f"A sound search failed: {exc}")
            continue
        searches += 1
        cache[sound["sound_key"]] = match
        try:
            repository.save_sound_match(db, sound["sound_key"], match)
        except Exception as exc:  # noqa: BLE001 - a cache write must never fail the run
            logger.warning("Sound match cache write failed: %s", type(exc).__name__)

    matched = [(sound, cache[sound["sound_key"]]) for sound in licensed if cache.get(sound["sound_key"])]
    details: dict[str, dict] = {}
    ids = sorted({video_id for _, video_id in matched})
    try:
        for chunk in _chunks(ids):
            body = client.call(
                VIDEOS_URL,
                {"part": "snippet,statistics", "id": ",".join(chunk)},
                YOUTUBE_LIST_QUOTA_UNITS,
            )
            for resource in body.get("items") or []:
                details[str(resource.get("id"))] = resource
    except (YoutubeQuotaError, RuntimeError) as exc:
        notes.append(f"Sound details unavailable: {exc}")

    rows: list[dict] = []
    played_on_youtube: set[str] = set()
    for sound, video_id in matched:
        row = music_row_from_video(details.get(video_id) or {}, now=now)
        if not row:
            continue
        row.update({"source": MUSIC_SOURCE_SOUND, **_reel_fields(sound)})
        rows.append(row)
        played_on_youtube.add(sound["sound_key"])
    # A song with no YouTube match is not listed: the team could not hear it here.
    return rows, searches


def merge_music(existing: dict | None, incoming: dict, *, now: datetime) -> dict:
    """Refresh a seen song; keep its shortlist and first-seen. A song on the chart AND
    used in reels carries both (regions and reel_count)."""
    if not existing:
        return incoming
    merged = {**existing, **{k: v for k, v in incoming.items() if v is not None}}
    for key in ("status", "shortlisted_at", "first_seen_at", "clip_start_sec", "clip_end_sec", "sound_type"):
        if existing.get(key) is not None:
            merged[key] = existing[key]
    # Fields that only one source knows must not be wiped by the other source.
    if not incoming.get("regions") and existing.get("regions"):
        merged["regions"] = existing["regions"]
        merged["rank_lk"], merged["rank_us"] = existing.get("rank_lk"), existing.get("rank_us")
    if not incoming.get("reel_count") and existing.get("reel_count"):
        for key in ("reel_count", "reel_platforms", "sound_key", "reel_video_id", "reel_platform",
                    "reel_views", "sound_original"):
            merged[key] = existing.get(key)
    if incoming.get("source") == MUSIC_SOURCE_SOUND and existing.get("source") == MUSIC_SOURCE_CHART:
        merged["source"] = MUSIC_SOURCE_CHART
    merged.pop("id", None)  # the upsert is keyed on video_id
    merged["last_seen_at"] = now.isoformat()
    merged["updated_at"] = now.isoformat()
    return merged


def run_music_job(
    db: Any,
    *,
    getter: Getter | None = None,
    now: datetime | None = None,
) -> dict:
    """Refresh the sounds of our scanned reels (and the chart when MUSIC_INCLUDE_CHART). Free quota only; raises only when YouTube
    cannot be used at all (no key, quota used up before the chart loaded)."""
    now = now or datetime.now(timezone.utc)
    key = _api_key()
    if not key:
        raise YoutubeKeyMissing("YouTube is not configured. Add the API key in Settings.")
    client = _Client(key, getter or _default_getter, MUSIC_QUOTA_CAP)
    notes: list[str] = []

    chart = chart_rows(client, now=now, notes=notes) if MUSIC_INCLUDE_CHART else {}

    items: list[dict] = []
    try:
        items = (
            db.table(repository.ITEMS_TABLE)
            .select("video_id,platform,link,views,likes,sound_title,sound_artist,sound_original,sound_id,relevance_score")
            .not_.is_("sound_title", "null")
            .limit(5000)
            .execute()
            .data
            or []
        )
    except Exception as exc:  # noqa: BLE001 - the chart alone is still worth saving
        notes.append(f"Reel sounds unavailable: {type(exc).__name__}")
    # Named songs only (an "original sound" is just a username: nothing to hear or search)
    # and only from reels that are relevant to the shop.
    items = [
        item for item in items
        if not _is_original(item) and float(item.get("relevance_score") or 0) >= MUSIC_MIN_RELEVANCE
    ]
    sounds, searches = [], 0
    try:
        sounds, searches = sound_rows(db, client, items, now=now, notes=notes)
    except YoutubeQuotaError as exc:
        notes.append(str(exc))

    incoming: dict[str, dict] = dict(chart)
    for row in sounds:
        current = incoming.get(row["video_id"])
        if current:
            current.update({key: row.get(key) for key in (
                "reel_count", "reel_platforms", "sound_key", "reel_video_id", "reel_platform",
                "reel_views", "sound_original")})
        else:
            incoming[row["video_id"]] = row

    existing = repository.existing_music_by_video_id(db, list(incoming))
    to_write = [merge_music(existing.get(video_id), row, now=now) for video_id, row in incoming.items()]

    # Rows that no longer qualify keep their row (a shortlist may point at them) but stop
    # being listed: a song off the chart loses its region and rank, and a song that no
    # relevant reel uses any more loses its reel facts. Nothing is deleted.
    stale: list[dict] = []
    try:
        for row in repository.list_music(db, limit=1000):
            if row["video_id"] in incoming:
                continue
            patch: dict = {}
            if MUSIC_INCLUDE_CHART and row.get("regions") and row["video_id"] not in chart:
                patch.update(regions=[], rank_lk=None, rank_us=None)
            if row.get("reel_video_id") or row.get("reel_count"):
                patch.update(reel_video_id=None, reel_count=0, reel_views=None, reel_platforms=[])
            if patch:
                stale.append({**{k: v for k, v in row.items() if k != "id"}, **patch, "updated_at": now.isoformat()})
    except Exception as exc:  # noqa: BLE001
        notes.append(f"Clean-up skipped: {type(exc).__name__}")

    repository.upsert_music(db, to_write + stale)
    return {
        "ok": True,
        "chart_songs": len(chart),
        "sound_songs": len(sounds),
        "sounds_searched": searches,
        "quota_used": client.quota_used,
        "note": " ".join(notes)[:900] or None,
    }


__all__ = [
    "aggregate_sounds",
    "chart_rows",
    "merge_music",
    "music_row_from_video",
    "run_music_job",
    "sound_rows",
]
