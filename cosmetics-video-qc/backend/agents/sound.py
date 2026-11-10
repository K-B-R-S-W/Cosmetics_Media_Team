from collections import Counter
from typing import Optional
from db.client import get_db
from agents.content_types import apply_content_type_filter

def get_sound_recommendations(db_path: Optional[str] = None, content_type: str = "", platform: str = "tiktok") -> dict:
    if platform != "tiktok":
        return {"findings": []}

    try:
        db = get_db()
        query = db.table("own_posts").select("raw_json").eq("platform", "tiktok")
        query = apply_content_type_filter(query, content_type)
        res = query.execute()
        rows = res.data or []
    except Exception:
        rows = []

    sound_ids = []
    for r in rows:
        rj = r.get("raw_json") or {}
        sid = rj.get("sound_id") or rj.get("music_id")
        if sid:
            sound_ids.append(str(sid))

    if not sound_ids:
        return {
            "findings": [{
                "agent": "sound",
                "title": "No sound trend data",
                "description": "No TikTok sound data available yet. Run the TikTok scraper to populate.",
                "severity": "strategic",
                "timestamp_start_sec": None,
                "timestamp_end_sec": None,
            }]
        }

    counts = Counter(sound_ids)
    top_sounds = counts.most_common(3)

    lines = [f"Top trending sounds in {content_type} TikTok content (by post frequency):"]
    for i, (sound_id, count) in enumerate(top_sounds, 1):
        lines.append(
            f"{i}. Sound ID {sound_id} — used in {count} top-performing posts"
            f" (search this ID on TikTok to find the track)"
        )

    return {
        "findings": [{
            "agent": "sound",
            "title": "Trending sounds (TikTok)",
            "description": "\n".join(lines),
            "severity": "strategic",
            "timestamp_start_sec": None,
            "timestamp_end_sec": None,
        }]
    }
