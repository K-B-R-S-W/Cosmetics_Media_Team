from pathlib import Path
from typing import Optional
from config.company_profile import localise
from agents.base import call_gemini
from agents.content_types import apply_content_type_filter
from db.client import get_db

PROMPT_PATH = Path(__file__).parent.parent / "prompts" / "trend_prompt.txt"
_PROMPT_TEMPLATE = PROMPT_PATH.read_text(encoding="utf-8")

MIN_POOL_SIZE = 10

def _get_top_posts(content_type: str, platform: str, limit: int = 10) -> list[dict]:
    try:
        db = get_db()
        query = db.table("own_posts").select("caption, hashtags, views, likes, shares, post_date").eq("platform", platform)
        query = apply_content_type_filter(query, content_type)
        res = query.order("views", desc=True).limit(limit).execute()
        rows = res.data or []

        if len(rows) < MIN_POOL_SIZE:
            comp_query = db.table("competitor_posts").select("caption, hashtags, views, likes, shares, post_date").eq("platform", platform)
            comp_query = apply_content_type_filter(comp_query, content_type)
            comp_res = comp_query.order("views", desc=True).limit(limit - len(rows)).execute()
            rows.extend(comp_res.data or [])

        return rows
    except Exception:
        return []

def analyze_trends(db_path: Optional[str] = None, content_type: str = "", platform: str = "tiktok") -> dict:
    posts = _get_top_posts(content_type, platform)
    if len(posts) < MIN_POOL_SIZE:
        return {
            "findings": [{
                "agent": "trend",
                "title": "Insufficient trend data",
                "description": (
                    f"Only {len(posts)} {content_type} posts found for {platform} "
                    f"(need {MIN_POOL_SIZE}+). Run the scraper to populate trend data."
                ),
                "severity": "strategic",
                "timestamp_start_sec": None,
                "timestamp_end_sec": None,
            }]
        }

    posts_summary = "\n".join(
        f"- Views: {p.get('views','?')}, Shares: {p.get('shares','?')}, "
        f"Caption excerpt: {str(p.get('caption',''))[:150]}"
        for p in posts
    )

    prompt = localise(_PROMPT_TEMPLATE, for_format=True).format(
        platform=platform,
        content_type=content_type,
        top_posts_summary=posts_summary,
    )

    result = call_gemini(prompt)
    raw_findings = result.get("findings", [])

    findings = []
    for f in raw_findings:
        if not isinstance(f, dict):
            continue
        findings.append({
            "agent": "trend",
            "title": str(f.get("title", "Trend insight")),
            "description": str(f.get("description", "")),
            "severity": "strategic",
            "timestamp_start_sec": None,
            "timestamp_end_sec": None,
        })

    return {"findings": findings}
