"""Turn a raw ``clockworks/tiktok-scraper`` item into a ``trend_items`` row.

Field names are taken from the actor's documented output and from the sample the
owner attached: ``id``, ``text``, ``textLanguage``, ``createTime``/``createTimeISO``,
``locationCreated``, ``isAd``/``isSponsored``, ``authorMeta.{name,nickName,fans}``,
``videoMeta.{coverUrl,duration}``, ``webVideoUrl``, and the counters
``playCount``/``diggCount``/``commentCount``/``shareCount``/``collectCount``.

The normaliser is pure: no I/O, no clock, no environment. ``now`` is injected so
tests can pin first-seen behaviour.
"""

from __future__ import annotations

import re
from datetime import datetime, timezone
from typing import Any
from urllib.parse import urlparse

from trends.constants import (
    DEFAULT_WINDOW_DAYS,
    MAX_VIDEO_BYTES,
)

# Error items are pushed by the actor instead of silently skipping. They are not
# videos and must never become a trend_items row.
ERROR_CODE_KEY = "errorCode"

# The two languages the grid filters on, plus the common three-letter spellings the
# actor mixes into subtitle metadata.
_ISO639_2_TO_1 = {
    "eng": "en",
    "sin": "si",
    "tam": "ta",
    "fra": "fr",
    "spa": "es",
    "deu": "de",
    "ger": "de",
    "por": "pt",
    "ita": "it",
    "ara": "ar",
    "hin": "hi",
    "ind": "id",
    "msa": "ms",
    "may": "ms",
    "vie": "vi",
    "ben": "bn",
}


# Some TikTok captions arrive with the escape SEQUENCE as literal text: the actor
# hands us "\\ud83d\\udd25 QUALITY YOU CAN FEEL" instead of "🔥 QUALITY YOU CAN FEEL".
# The frontend has the same decoder (lib/trends/format.js) so rows already stored
# are fixed without a backfill.
_ESCAPE_RE = re.compile(r"\\u([0-9a-fA-F]{4})")


def decode_unicode_escapes(value: Any) -> str:
    """Decode literal ``\\uXXXX`` escapes; leave every other backslash untouched.

    Only a well-formed 4-hex-digit sequence is decoded, and a high surrogate is
    combined with an immediately following low surrogate so an emoji becomes ONE
    character rather than two broken code units.

    An ESCAPED backslash (``\\\\``) is emitted as-is and never starts an escape: in
    ``\\\\u0041`` the ``\\\\`` is a literal backslash, so the text stays ``\\\\u0041``
    rather than silently becoming ``\\A``. Everything else -- ``\\n``, ``\\u12``, a lone
    surrogate -- is returned exactly as it arrived. Never raises.
    """
    text = "" if value is None else str(value)
    if "\\u" not in text and "\\\\" not in text:
        return text

    out: list[str] = []
    index = 0
    length = len(text)
    while index < length:
        if text[index] == "\\":
            # An escaped backslash: emit both and keep going. This is what stops
            # "\\\\u0041" from being read as an escape sequence.
            if text.startswith("\\\\", index):
                out.append("\\\\")
                index += 2
                continue
        match = _ESCAPE_RE.match(text, index)
        if not match:
            out.append(text[index])
            index += 1
            continue
        code = int(match.group(1), 16)
        next_index = match.end()
        if 0xD800 <= code <= 0xDBFF:
            # A high surrogate is only meaningful with its low surrogate directly
            # after it. A lone one is left as the literal text it was.
            low = _ESCAPE_RE.match(text, next_index)
            if low:
                low_code = int(low.group(1), 16)
                if 0xDC00 <= low_code <= 0xDFFF:
                    out.append(chr(0x10000 + ((code - 0xD800) << 10) + (low_code - 0xDC00)))
                    index = low.end()
                    continue
            out.append(match.group(0))
            index = next_index
            continue
        if 0xDC00 <= code <= 0xDFFF:
            # A low surrogate with no high before it: not a pair, keep the text.
            out.append(match.group(0))
            index = next_index
            continue
        out.append(chr(code))
        index = next_index
    return "".join(out)


def _text(value: Any) -> str:
    if value is None:
        return ""
    return str(value).strip()


def _int(value: Any) -> int:
    """A counter as a non-negative int; anything unparseable becomes 0."""
    if value is None or isinstance(value, bool):
        return 0
    try:
        number = int(float(value))
    except (TypeError, ValueError):
        return 0
    return number if number > 0 else 0


def _float(value: Any) -> float | None:
    if value is None or isinstance(value, bool):
        return None
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    return number if number >= 0 else None


def posted_at(item: dict) -> datetime | None:
    """The post time as an aware UTC datetime; ``createTimeISO`` wins over the epoch."""
    iso = _text(item.get("createTimeISO"))
    if iso:
        # Both "Z" and "+00:00" appear in real payloads.
        try:
            return datetime.fromisoformat(iso.replace("Z", "+00:00")).astimezone(timezone.utc)
        except ValueError:
            return None
    epoch = _float(item.get("createTime"))
    if epoch and epoch > 0:
        try:
            return datetime.fromtimestamp(epoch, tz=timezone.utc)
        except (OverflowError, OSError, ValueError):
            return None
    return None


def language_of(item: dict) -> str | None:
    raw = _text(item.get("textLanguage")).lower()
    if not raw:
        return None
    # The video row uses bare ISO-639-1 ("en", "si"); subtitle links elsewhere in
    # the payload use ISO-639-2 ("eng-US"). Keep the primary subtag and fold the
    # three-letter codes we actually filter on down to two letters.
    base = raw.split("-")[0]
    return _ISO639_2_TO_1.get(base, base)


def video_id_of(item: dict) -> str | None:
    """The TikTok id, or a stable id parsed from the video URL."""
    direct = _text(item.get("id"))
    if direct:
        return direct
    url = _text(item.get("webVideoUrl"))
    if not url:
        return None
    parts = [part for part in urlparse(url).path.split("/") if part]
    if parts and parts[-1].isdigit():
        return parts[-1]
    return None


def is_video_item(item: dict) -> bool:
    """A real video row: not an error item, has an id, and is not a slideshow."""
    if not isinstance(item, dict):
        return False
    if _text(item.get(ERROR_CODE_KEY)):
        return False
    if not video_id_of(item):
        return False
    # A photo-carousel has no playable file to shortlist; the grid is for reels.
    if item.get("isSlideshow") is True:
        return False
    return True


def cover_url_of(item: dict) -> str | None:
    meta = item.get("videoMeta") if isinstance(item.get("videoMeta"), dict) else {}
    for key in ("coverUrl", "originalCoverUrl"):
        candidate = _text(meta.get(key))
        if candidate.startswith("http"):
            return candidate
    return None


def video_url_of(item: dict) -> str | None:
    """A direct media URL when the actor supplied one (downloads enabled only)."""
    for key in ("downloadAddr", "playAddr"):
        candidate = _text(item.get(key))
        if candidate.startswith("http"):
            return candidate
    for candidate in item.get("mediaUrls") or []:
        text = _text(candidate)
        if text.startswith("http"):
            return text
    return None


def _sound(title: Any, artist: Any, original: Any, sound_id: Any = None) -> dict:
    """The sound a reel uses, as row columns. Empty when the actor gave none, so a
    re-scan that lacks it never overwrites a sound already stored."""
    title_text = decode_unicode_escapes(_text(title))
    artist_text = decode_unicode_escapes(_text(artist))
    if not title_text and not artist_text:
        return {}
    return {
        "sound_title": title_text or None,
        "sound_artist": artist_text or None,
        "sound_original": bool(original) if original is not None else None,
        "sound_id": _text(sound_id) or None,
    }


def normalise_item(item: dict, *, found_by: str, now: datetime) -> dict | None:
    """One item, or None when it is not a usable video row.

    ``found_by`` is the seed term that surfaced this row. ``first_seen_at`` is only
    ever supplied for a brand-new row; the repository keeps the original value on a
    re-scan.
    """
    if not is_video_item(item):
        return None
    video_id = video_id_of(item)
    if not video_id:
        return None

    author = item.get("authorMeta") if isinstance(item.get("authorMeta"), dict) else {}
    meta = item.get("videoMeta") if isinstance(item.get("videoMeta"), dict) else {}
    music = item.get("musicMeta") if isinstance(item.get("musicMeta"), dict) else {}

    # Captions and display names arrive with literal \uXXXX escapes from the actor;
    # decoding here fixes new rows, and the frontend decoder fixes the old ones.
    creator = _text(decode_unicode_escapes(author.get("nickName"))) or _text(
        decode_unicode_escapes(author.get("name"))
    ) or None
    followers = _int(author.get("fans")) or None

    return {
        "video_id": video_id,
        "link": _text(item.get("webVideoUrl")) or f"https://www.tiktok.com/video/{video_id}",
        "creator_name": creator,
        "creator_followers": followers,
        "views": _int(item.get("playCount")),
        "likes": _int(item.get("diggCount")),
        "comments": _int(item.get("commentCount")),
        "shares": _int(item.get("shareCount")),
        "saves": _int(item.get("collectCount")),
        "length_sec": _float(meta.get("duration")),
        "posted_at": posted_at(item).isoformat() if posted_at(item) else None,
        "caption": _text(decode_unicode_escapes(item.get("text"))) or None,
        "language": language_of(item),
        "country": _text(item.get("locationCreated")) or None,
        # Either flag marks a promoted post; both appear in real payloads.
        "is_ad": bool(item.get("isAd")) or bool(item.get("isSponsored")),
        "cover_url": cover_url_of(item),
        "video_url": video_url_of(item),
        # trend_items.found_by is a TEXT[]; a bare string is a malformed array literal
        # to PostgREST, so the seed always travels as a one-element list.
        "found_by": [found_by] if found_by else [],
        "first_seen_at": now.isoformat(),
        "last_seen_at": now.isoformat(),
        **_sound(
            music.get("musicName"),
            music.get("musicAuthor"),
            music.get("musicOriginal"),
            music.get("musicId"),
        ),
    }


_ISO_DURATION_RE = re.compile(r"^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$")


def youtube_duration_sec(value: Any) -> float | None:
    """ISO-8601 'PT1M5S' -> 65.0. None when it cannot be read (never guessed)."""
    match = _ISO_DURATION_RE.match(_text(value))
    if not match or not any(match.groups()):
        return None
    hours, minutes, seconds = (int(part or 0) for part in match.groups())
    return float(hours * 3600 + minutes * 60 + seconds)


def _youtube_cover(snippet: dict) -> str | None:
    thumbs = snippet.get("thumbnails") if isinstance(snippet.get("thumbnails"), dict) else {}
    for size in ("maxres", "standard", "high", "medium", "default"):
        url = _text((thumbs.get(size) or {}).get("url")) if isinstance(thumbs.get(size), dict) else ""
        if url.startswith("http"):
            return url
    return None


def normalise_youtube_item(item: dict, *, found_by: str, now: datetime) -> dict | None:
    """One YouTube ``videos.list`` resource (plus ``channelSubscribers``) as a row.

    Returns None for anything that is not a usable Short: no id, a live or upcoming
    broadcast, an unreadable duration, or longer than YOUTUBE_SHORTS_MAX_SEC. The
    ``video_id`` is namespaced ("youtube:<id>") so the one unique video_id index can
    never clash with a TikTok id. YouTube gives no share count, so ``shares`` stays 0
    and the UI does not show a share rate for it.
    """
    from trends.constants import VIDEO_ID_SEPARATOR, YOUTUBE_SHORTS_MAX_SEC

    if not isinstance(item, dict) or _text(item.get(ERROR_CODE_KEY)):
        return None
    raw_id = _text(item.get("id"))
    if not raw_id:
        return None
    snippet = item.get("snippet") if isinstance(item.get("snippet"), dict) else {}
    stats = item.get("statistics") if isinstance(item.get("statistics"), dict) else {}
    details = item.get("contentDetails") if isinstance(item.get("contentDetails"), dict) else {}

    if _text(snippet.get("liveBroadcastContent")) not in ("", "none"):
        return None
    length = youtube_duration_sec(details.get("duration"))
    if length is None or length <= 0 or length > YOUTUBE_SHORTS_MAX_SEC:
        return None

    published = _text(snippet.get("publishedAt"))
    posted = None
    if published:
        try:
            posted = datetime.fromisoformat(published.replace("Z", "+00:00")).astimezone(
                timezone.utc
            )
        except ValueError:
            posted = None

    title = _text(snippet.get("title"))
    tags = snippet.get("tags") if isinstance(snippet.get("tags"), list) else []
    hashtags = " ".join(f"#{_text(tag).replace(' ', '')}" for tag in tags[:6] if _text(tag))
    caption = " ".join(part for part in (title, hashtags) if part) or None

    language = _text(snippet.get("defaultAudioLanguage") or snippet.get("defaultLanguage")).lower()
    return {
        "video_id": f"youtube{VIDEO_ID_SEPARATOR}{raw_id}",
        "link": f"https://www.youtube.com/shorts/{raw_id}",
        "creator_name": _text(snippet.get("channelTitle")) or None,
        "creator_followers": _int(item.get("channelSubscribers")) or None,
        "views": _int(stats.get("viewCount")),
        "likes": _int(stats.get("likeCount")),
        "comments": _int(stats.get("commentCount")),
        "shares": 0,
        "saves": 0,
        "length_sec": length,
        "posted_at": posted.isoformat() if posted else None,
        "caption": caption,
        "language": language.split("-")[0] or None,
        "country": None,
        "is_ad": False,
        "cover_url": _youtube_cover(snippet),
        "video_url": None,
        "found_by": [found_by] if found_by else [],
        "first_seen_at": now.isoformat(),
        "last_seen_at": now.isoformat(),
    }


_IG_SHORTCODE = re.compile(r"^[A-Za-z0-9_-]{5,20}$")
_FB_REEL_ID = re.compile(r"/reel/(\d{6,25})")


def _iso_from_any(value: Any) -> str | None:
    """An ISO string or an epoch (seconds) as a UTC ISO string; None if unreadable."""
    if value is None or isinstance(value, bool):
        return None
    try:
        if isinstance(value, (int, float)) or str(value).strip().isdigit():
            return datetime.fromtimestamp(float(value), tz=timezone.utc).isoformat()
        text = str(value).strip().replace("Z", "+00:00")
        parsed = datetime.fromisoformat(text)
        if parsed.tzinfo is None:
            parsed = parsed.replace(tzinfo=timezone.utc)
        return parsed.astimezone(timezone.utc).isoformat()
    except (ValueError, OverflowError, OSError):
        return None


def normalise_instagram_item(item: dict, *, found_by: str, now: datetime) -> dict | None:
    """One deepmine/instagram-reels-search item as a row.

    ``views`` is the play count, or 0 when Instagram hides it (0 = unknown, never an
    invented number). Likes are 0 when the creator hides them. The ``video_id`` is
    namespaced ("instagram:<shortCode>").
    """
    if not isinstance(item, dict) or _text(item.get(ERROR_CODE_KEY)):
        return None
    code = _text(item.get("shortCode"))
    if not _IG_SHORTCODE.match(code):
        return None
    if _text(item.get("mediaType")).lower() not in ("", "reel", "video", "clips"):
        return None
    from trends.constants import VIDEO_ID_SEPARATOR

    link = _text(item.get("reelUrl")) or f"https://www.instagram.com/reel/{code}/"
    return {
        "video_id": f"instagram{VIDEO_ID_SEPARATOR}{code}",
        "link": link,
        "creator_name": _text(item.get("authorUsername")) or _text(item.get("authorFullName")) or None,
        "creator_followers": _int(item.get("authorFollowers")) or None,
        "views": _int(item.get("plays")) or _int(item.get("views")),
        "likes": _int(item.get("likes")),
        "comments": _int(item.get("comments")),
        "shares": 0,
        "saves": 0,
        "length_sec": _int(item.get("durationSeconds")) or None,
        "posted_at": _iso_from_any(item.get("postedAt")),
        "caption": _text(item.get("caption")) or None,
        "language": None,
        "country": None,
        "is_ad": bool(item.get("isPaidPartnership")),
        "cover_url": _text(item.get("cover")) or None,
        "video_url": _text(item.get("videoUrl")) or None,
        "found_by": [found_by] if found_by else [],
        "first_seen_at": now.isoformat(),
        "last_seen_at": now.isoformat(),
        **_sound(
            item.get("audioTitle"),
            item.get("audioArtist"),
            item.get("isOriginalAudio"),
            item.get("audioId"),
        ),
    }


def facebook_reel_id(url: Any) -> str | None:
    match = _FB_REEL_ID.search(_text(url))
    return match.group(1) if match else None


def normalise_facebook_item(item: dict, *, found_by: str, now: datetime) -> dict | None:
    """One apify/facebook-search-scraper reel as a row.

    Facebook gives no view count here, so ``views`` is 0 (unknown) and the reel is
    ranked on likes (reactions) + comments + shares. No follower count either.
    """
    if not isinstance(item, dict) or _text(item.get(ERROR_CODE_KEY)):
        return None
    reel_id = facebook_reel_id(item.get("url"))
    if not reel_id:
        return None
    from trends.constants import VIDEO_ID_SEPARATOR

    duration_ms = _int(item.get("durationMs"))
    return {
        "video_id": f"facebook{VIDEO_ID_SEPARATOR}{reel_id}",
        "link": f"https://www.facebook.com/reel/{reel_id}/",
        "creator_name": _text(item.get("authorName")) or None,
        "creator_followers": None,
        "views": _int(item.get("viewCount")),
        "likes": _int(item.get("reactionCount")),
        "comments": _int(item.get("commentCount")),
        "shares": _int(item.get("shareCount")),
        "saves": 0,
        "length_sec": round(duration_ms / 1000) if duration_ms else None,
        "posted_at": _iso_from_any(item.get("createdAt")),
        "caption": _text(item.get("caption")) or None,
        "language": None,
        "country": None,
        "is_ad": False,
        "cover_url": _text(item.get("thumbnailUrl")) or None,
        "video_url": None,
        "found_by": [found_by] if found_by else [],
        "first_seen_at": now.isoformat(),
        "last_seen_at": now.isoformat(),
    }


def should_keep(
    row: dict,
    *,
    now: datetime,
    window_days: int,
    min_views: int,
    min_engagement: int | None = None,
    keep_unmeasured: bool = False,
) -> tuple[bool, str]:
    """Filter decision plus a short reason used for the run's counters/logs.

    ``min_engagement`` is set for Instagram/Facebook scans: a reel with no view count
    (0 = unknown) is judged on likes + comments + shares instead of being dropped.

    ``keep_unmeasured`` is set for Facebook, whose search often returns a reel with no
    counts and no date at all. Nothing is known against such a reel, so it is kept and
    left to the relevance score; a reel that has a count or a date is judged as usual.
    """
    if row.get("is_ad"):
        return False, "ad"
    views = int(row.get("views") or 0)
    if keep_unmeasured and not row.get("posted_at") and not any(
        int(row.get(key) or 0) for key in ("views", "likes", "comments", "shares")
    ):
        return True, "kept"
    if views <= 0 and min_engagement is not None:
        engagement = sum(int(row.get(key) or 0) for key in ("likes", "comments", "shares"))
        if engagement < int(min_engagement):
            return False, "engagement"
    elif views < int(min_views):
        return False, "views"
    posted = row.get("posted_at")
    if not posted:
        return False, "no_date"
    try:
        when = datetime.fromisoformat(str(posted).replace("Z", "+00:00"))
    except ValueError:
        return False, "no_date"
    if when.tzinfo is None:
        when = when.replace(tzinfo=timezone.utc)
    age_days = (now - when.astimezone(timezone.utc)).total_seconds() / 86400.0
    if age_days > float(window_days):
        return False, "too_old"
    return True, "kept"


__all__ = [
    "DEFAULT_WINDOW_DAYS",
    "MAX_VIDEO_BYTES",
    "cover_url_of",
    "decode_unicode_escapes",
    "is_video_item",
    "language_of",
    "normalise_facebook_item",
    "normalise_instagram_item",
    "normalise_item",
    "normalise_youtube_item",
    "youtube_duration_sec",
    "posted_at",
    "should_keep",
    "video_id_of",
    "video_url_of",
]
