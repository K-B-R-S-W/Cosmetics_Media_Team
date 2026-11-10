import json
from collections import Counter
from typing import Optional
from db.client import get_db
from agents.content_types import apply_content_type_filter

TIER_BROAD_MIN = 1_000_000
TIER_NICHE_MIN = 100_000

def _get_hashtags(platform: str, content_type: str) -> list[str]:
    all_tags = []
    try:
        db = get_db()
        q = db.table("own_posts").select("hashtags").eq("platform", platform)
        q = apply_content_type_filter(q, content_type)
        res = q.execute()
        rows = res.data or []

        if len(rows) < 10:
            cq = db.table("competitor_posts").select("hashtags").eq("platform", platform)
            cq = apply_content_type_filter(cq, content_type)
            c_res = cq.execute()
            rows.extend(c_res.data or [])

        for r in rows:
            tags = r.get("hashtags")
            if isinstance(tags, str):
                try:
                    tags = json.loads(tags)
                except Exception:
                    tags = [t.strip() for t in tags.split() if t.strip()]
            if isinstance(tags, list):
                all_tags.extend([t.lower().strip("#") for t in tags if t and isinstance(t, str)])
    except Exception:
        pass
    return all_tags

def get_hashtag_recommendations(db_path: Optional[str] = None, platform: str = "tiktok", content_type: str = "") -> dict:
    all_tags = _get_hashtags(platform, content_type)
    if not all_tags:
        return {
            "findings": [{
                "agent": "hashtag",
                "title": "No hashtag data",
                "description": "No scraped posts available for hashtag analysis. Run the scraper first.",
                "severity": "strategic",
                "timestamp_start_sec": None,
                "timestamp_end_sec": None,
            }]
        }

    counts = Counter(all_tags)
    top_tags = counts.most_common(50)

    if platform == "instagram":
        note = "On Instagram, hashtags drive discoverability but caption keywords matter equally."
    elif platform == "tiktok":
        note = "On TikTok, 3–5 relevant hashtags outperform keyword-stuffing. Mix tiers."
    else:
        note = ""

    broad = [f"#{t}" for t, _ in top_tags if _ >= TIER_BROAD_MIN][:5]
    niche = [f"#{t}" for t, _ in top_tags if TIER_NICHE_MIN <= _ < TIER_BROAD_MIN][:5]
    micro = [f"#{t}" for t, _ in top_tags if _ < TIER_NICHE_MIN][:5]

    lines = [f"Based on top {content_type} posts on {platform}. {note}"]
    if broad:
        lines.append(f"🌐 Broad (reach): {', '.join(broad)}")
    if niche:
        lines.append(f"🎯 Niche (targeting): {', '.join(niche)}")
    if micro:
        lines.append(f"🏷 Micro/brand: {', '.join(micro)}")

    return {
        "findings": [{
            "agent": "hashtag",
            "title": f"Hashtag recommendations ({platform})",
            "description": "\n".join(lines),
            "severity": "strategic",
            "timestamp_start_sec": None,
            "timestamp_end_sec": None,
        }]
    }
