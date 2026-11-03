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
import re
import uuid
from datetime import date, datetime, time, timezone
from pathlib import Path
from dotenv import load_dotenv
from config.provider_settings import resolve_provider_values

_backend_root = Path(__file__).resolve().parent.parent
_env_file = _backend_root / ".env"
if _env_file.exists():
    load_dotenv(_env_file)

APIFY_ACTORS = {
    "instagram":          "nH2AHrwxeTRJoN5hX",
    "tiktok":             "clockworks/tiktok-scraper",
    "youtube":            "streamers/youtube-scraper",
    "facebook":           "apify/facebook-reels-scraper",
    "facebook_fallback":  "apify/facebook-posts-scraper",
    "meta_ads":           "apify/facebook-ads-scraper",
    "tiktok_ads":         "brilliant_gum/tiktok-ads-library-scraper",
    "reserve":            "apify/instagram-profile-scraper",
    "profile_reserve":    "apify/instagram-profile-scraper",
}

INSTAGRAM_PROFILE_ACTOR = "apify/instagram-profile-scraper"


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
    if workload in ("profile_reserve", "reserve"):
        names.extend([
            "APIFY_API_TOKEN_RESERVE_1",
            "APIFY_API_TOKEN_RESERVE_2",
            "APIFY_API_TOKEN_INSTAGRAM",
        ])
    resolved = resolve_provider_values(names, force=True)
    slot1 = resolved[slot1_name] or resolved[base_name]
    slot2 = resolved[slot2_name]

    # Workload alias fallbacks
    if not slot1 and workload in ("profile_reserve", "reserve"):
        slot1 = resolved["APIFY_API_TOKEN_RESERVE_1"]
        slot2 = resolved["APIFY_API_TOKEN_RESERVE_2"]
        if not slot1:
            slot1 = resolved["APIFY_API_TOKEN_INSTAGRAM"]

    return slot1.strip(), slot2.strip()


def _get_client_for_token(token: str):
    if not token:
        raise ValueError("Apify API token is empty.")
    try:
        from apify_client import ApifyClient
    except ImportError:
        raise ImportError("apify-client required: pip install apify-client")
    return ApifyClient(token)


def _call_actor_with_failover(workload: str, actor_id: str, run_input: dict) -> list[dict]:
    """Executes an Apify actor with automatic failover from Slot 1 to Slot 2
    upon encountering rate limits (429), auth issues (401/403), or quota exhaustion."""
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
            run = client.actor(actor_id).call(run_input=run_input)
            dataset_id = getattr(run, "default_dataset_id", None) or (
                run.get("defaultDatasetId") if isinstance(run, dict) else None
            )
            if dataset_id:
                return list(client.dataset(dataset_id).iterate_items())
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


def _normalize_instagram(item: dict, competitor_name: str) -> dict:
    timestamp = item.get("timestamp")
    duration = _parse_duration_to_seconds(item.get("videoDuration"))
    return {
        "id": str(uuid.uuid4()),
        "platform": "instagram",
        "competitor_name": competitor_name,
        "post_url": item.get("url") or f"https://www.instagram.com/p/{item.get('shortCode', '')}/",
        "post_date": str(timestamp or "")[:10],
        "posted_at": timestamp or None,
        "content_type": "reel" if item.get("isVideo") else "post",
        "duration_seconds": duration,
        "views": item.get("videoViewCount") or item.get("videoPlayCount") or item.get("viewsCount") or item.get("playCount"),
        "likes": item.get("likesCount"),
        "comments": item.get("commentsCount"),
        "shares": None,
        "saves": None,
        "caption": str(item.get("caption") or "")[:500],
        "hashtags": json.dumps([
            tag.strip("#") for tag in str(item.get("caption") or "").split()
            if tag.startswith("#")
        ]),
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
    duration = _parse_duration_to_seconds(
        item.get("videoMeta", {}).get("duration") if isinstance(item.get("videoMeta"), dict) else item.get("duration")
    )
    return {
        "id": str(uuid.uuid4()),
        "platform": "tiktok",
        "competitor_name": competitor_name,
        "post_url": item.get("webVideoUrl") or item.get("shareUrl"),
        "post_date": (posted_at or "")[:10],
        "posted_at": posted_at,
        "content_type": "reel",
        "duration_seconds": duration,
        "views": stats.get("playCount") or stats.get("play_count"),
        "likes": stats.get("diggCount") or stats.get("digg_count"),
        "comments": stats.get("commentCount") or stats.get("comment_count"),
        "shares": stats.get("shareCount") or stats.get("share_count"),
        "saves": stats.get("collectCount") or stats.get("collect_count"),
        "caption": str(item.get("desc", ""))[:500],
        "hashtags": json.dumps([
            t.get("title", "") for t in item.get("video_tag", item.get("textExtra", []))
            if isinstance(t, dict)
        ]),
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

    return {
        "id": str(uuid.uuid4()),
        "platform": "youtube",
        "competitor_name": competitor_name,
        "post_url": url,
        "post_date": str(posted_at or "")[:10] if posted_at else None,
        "posted_at": str(posted_at) if posted_at else None,
        "content_type": None,
        "duration_seconds": duration,
        "views": int(item.get("viewCount") or item.get("views") or 0) if (item.get("viewCount") or item.get("views")) else None,
        "likes": int(item.get("likesCount") or item.get("likes") or item.get("likeCount") or 0) if (item.get("likesCount") or item.get("likes") or item.get("likeCount")) else None,
        "comments": int(item.get("commentsCount") or item.get("comments") or 0) if (item.get("commentsCount") or item.get("comments")) else None,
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
    url = item.get("url") or item.get("postUrl") or item.get("videoUrl") or item.get("link")
    views = item.get("playCount") or item.get("viewCount") or item.get("views") or item.get("videoPlayCount")
    likes = item.get("likesCount") or item.get("likes") or item.get("reactions") or item.get("reactionsCount")
    comments = item.get("commentsCount") or item.get("comments")
    shares = item.get("sharesCount") or item.get("shares")
    is_reel = bool(item.get("reelUrl") or item.get("playCount") or item.get("videoPlayCount") or duration)

    return {
        "id": str(uuid.uuid4()),
        "platform": "facebook",
        "competitor_name": competitor_name,
        "post_url": url,
        "post_date": (posted_at or "")[:10],
        "posted_at": posted_at,
        "content_type": "reel" if is_reel else "post",
        "duration_seconds": duration,
        "views": int(views) if views is not None else None,
        "likes": int(likes) if likes is not None else None,
        "comments": int(comments) if comments is not None else None,
        "shares": int(shares) if shares is not None else None,
        "saves": None,
        "caption": text[:500],
        "hashtags": json.dumps([
            tag.strip("#") for tag in text.split() if tag.startswith("#")
        ]),
    }


def _normalize_meta_ad(item: dict, competitor_name: str) -> dict:
    ad_archive_id = str(item.get("adArchiveID") or item.get("id") or item.get("ad_archive_id") or "")
    
    # Text
    body_texts = item.get("ad_creative_bodies") or item.get("ad_creative_body") or item.get("text") or item.get("caption") or ""
    if isinstance(body_texts, list):
        ad_text = "\n".join(str(x) for x in body_texts if x)
    else:
        ad_text = str(body_texts)

    cta = item.get("ad_creative_link_caption") or item.get("cta_text") or item.get("call_to_action") or item.get("cta") or None
    
    # Format & Creatives
    creative_urls = []
    for k in ("snapshot_url", "video_sd_url", "video_hd_url", "resized_image_url", "original_image_url", "image_url"):
        val = item.get(k)
        if val and isinstance(val, str) and val.startswith("http"):
            creative_urls.append(val)
    if isinstance(item.get("cards"), list):
        for card in item["cards"]:
            if isinstance(card, dict) and card.get("image_url"):
                creative_urls.append(card["image_url"])

    ad_format = "video" if (item.get("video_hd_url") or item.get("is_video") or "video" in str(item.get("format", "")).lower()) else (
        "carousel" if item.get("cards") else "image"
    )

    publishers = item.get("publisher_platforms") or ["facebook", "instagram"]
    if isinstance(publishers, str):
        publishers = [publishers]

    # Nullable disclosures
    reach_estimate = str(item.get("reach_estimate") or item.get("reachEstimate") or "") or None
    spend_range = str(item.get("spend_range") or item.get("spend") or "") or None

    return {
        "id": str(uuid.uuid4()),
        "competitor_name": competitor_name,
        "platform": "meta",
        "ad_archive_id": ad_archive_id or None,
        "source": "meta_ad_library",
        "ad_text": ad_text[:1000] if ad_text else None,
        "ad_format": ad_format,
        "cta_text": str(cta)[:50] if cta else None,
        "publisher_platforms": publishers,
        "is_active": bool(item.get("is_active", True)),
        "start_date": str(item.get("start_date") or item.get("ad_delivery_start_time") or "")[:10] or None,
        "end_date": str(item.get("end_date") or item.get("ad_delivery_stop_time") or "")[:10] or None,
        "reach_estimate": reach_estimate,
        "spend_range": spend_range,
        "budget_tier": None,
        "country_captured": str(item.get("country") or "LK"),
        "creative_urls": creative_urls[:5],
        "ad_detail_url": item.get("ad_snapshot_url") or item.get("ad_detail_url") or item.get("url"),
        "captured_at": datetime.now(timezone.utc).isoformat(),
    }


def _normalize_tiktok_ad(item: dict, competitor_name: str) -> dict:
    ad_id = str(item.get("ad_id") or item.get("id") or item.get("adArchiveID") or "")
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
        "country_captured": str(item.get("country") or item.get("region") or "LK"),
        "creative_urls": creative_urls[:5],
        "ad_detail_url": item.get("ad_url") or item.get("detail_url") or item.get("web_url"),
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
    n: int = 25,
    from_date: date | None = None,
    to_date: date | None = None,
) -> list[dict]:
    actor_id = APIFY_ACTORS.get(platform)
    if not actor_id:
        raise ValueError(f"No Apify Actor configured for platform: {platform}")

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
        try:
            items = _call_actor_with_failover("facebook", APIFY_ACTORS["facebook"], run_input)
            if not items:
                raise ValueError("Reels scraper returned 0 items, trying Posts scraper")
        except Exception as primary_err:
            print(f"  [Facebook Reels] Primary actor failed ({primary_err}), falling back to Posts scraper...")
            items = _call_actor_with_failover("facebook", APIFY_ACTORS["facebook_fallback"], run_input)
        for item in items[:n]:
            try:
                if _is_provider_error(item):
                    print(f"  [Apify] Skipping provider error item for facebook: {str(item.get('errorDescription') or item.get('error'))[:120]}")
                    continue
                results.append(_normalize_facebook(item, account))
            except Exception as norm_err:
                print(f"  [Apify] Facebook normalize error: {norm_err}")
        return _filter_by_date_range(results, from_date, to_date)
    else:
        run_input = {}

    items = _call_actor_with_failover(platform, actor_id, run_input)

    results = []
    for item in items[:n]:
        try:
            if _is_provider_error(item):
                print(f"  [Apify] Skipping provider error item for {platform}: {str(item.get('errorDescription') or item.get('error'))[:120]}")
                continue
            if platform == "instagram":
                results.append(_normalize_instagram(item, account))
            elif platform == "tiktok":
                results.append(_normalize_tiktok(item, account))
            elif platform == "youtube":
                results.append(_normalize_youtube(item, account))
        except Exception as e:
            print(f"  [Apify] normalize error: {e}")

    return _filter_by_date_range(results, from_date, to_date)


def fetch_competitor_ads(platform: str, account: str, n: int = 25) -> list[dict]:
    """Fetches active competitor ads from Meta Ad Library or TikTok Ad Library."""
    workload = "meta_ads" if platform in ("meta", "facebook", "instagram") else "tiktok_ads"
    actor_id = APIFY_ACTORS.get(workload)
    if not actor_id:
        raise ValueError(f"No Apify Actor configured for ad workload: {workload}")

    if workload == "meta_ads":
        clean_name = account.lstrip("@")
        run_input = {
            "searchTerms": [clean_name],
            "countryCode": "ALL",
            "adStatus": "ACTIVE",
            "resultsLimit": n,
        }
    else:
        clean_name = account.lstrip("@")
        run_input = {
            "keyword": clean_name,
            "source": "library",
            "resultsPerPage": n,
        }

    items = _call_actor_with_failover(workload, actor_id, run_input)

    results = []
    for item in items[:n]:
        try:
            if workload == "meta_ads":
                results.append(_normalize_meta_ad(item, account))
            else:
                results.append(_normalize_tiktok_ad(item, account))
        except Exception as e:
            print(f"  [Apify] Ad normalize error: {e}")

    return results


def fetch_instagram_profile_stats(account: str) -> dict | None:
    """Fetches account-level stats using the dedicated Profile Reserve pool."""
    try:
        run_input = {"usernames": [account.lstrip("@")]}
        items = _call_actor_with_failover("reserve", INSTAGRAM_PROFILE_ACTOR, run_input)
        if not items:
            return None
        item = items[0]
        return {
            "followers_count": item.get("followersCount"),
            "following_count": item.get("followsCount") or item.get("followingCount"),
            "post_count": item.get("postsCount"),
        }
    except Exception as e:
        print(f"  [Apify] fetch_instagram_profile_stats error for @{account}: {e}")
        return None


def fetch_own_account_posts(
    platform: str,
    handle: str,
    n: int = 25,
    from_date: date | None = None,
    to_date: date | None = None,
) -> list[dict]:
    return fetch_competitor_posts(platform, handle, n, from_date=from_date, to_date=to_date)
