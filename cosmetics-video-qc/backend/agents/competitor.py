import json
import uuid
from pathlib import Path
from typing import Optional
from config.company_profile import localise
from agents.base import call_gemini
from competitors.scope import drop_excluded, excluded_social_names
from db.client import get_db

PROMPT_PATH = Path(__file__).parent.parent / "prompts" / "competitor_analysis_prompt.txt"
_PROMPT_TEMPLATE = PROMPT_PATH.read_text(encoding="utf-8")

POSTS_PER_ACCOUNT_IN_PROMPT = 15

def _latest_own_snapshots() -> list[dict]:
    try:
        db = get_db()
        rows = db.table("own_account_snapshots").select("*").order("analyzed_at", desc=True).execute().data or []
        seen = set()
        unique_latest = []
        for r in rows:
            key = (r.get("platform"), r.get("competitor_name"))
            if key not in seen:
                seen.add(key)
                unique_latest.append(r)
        return unique_latest
    except Exception:
        return []

def _latest_competitor_snapshots() -> list[dict]:
    try:
        db = get_db()
        rows = db.table("competitor_account_snapshots").select("*").order("analyzed_at", desc=True).execute().data or []
        # Switched-off and non-direct brands are not analysed against.
        rows = drop_excluded(rows, excluded_social_names(db))
        seen = set()
        unique_latest = []
        for r in rows:
            key = (r.get("platform"), r.get("competitor_name"))
            if key not in seen:
                seen.add(key)
                unique_latest.append(r)
        return unique_latest
    except Exception:
        return []

def _recent_posts(platform: str, name: str, limit: int) -> list[dict]:
    try:
        db = get_db()
        return db.table("competitor_posts").select("*").eq("platform", platform).eq(
            "competitor_name", name
        ).order("posted_at", desc=True).limit(limit).execute().data or []
    except Exception:
        return []

def _recent_own_posts(platform: str, limit: int) -> list[dict]:
    try:
        db = get_db()
        return db.table("own_posts").select("*").eq("platform", platform).order(
            "posted_at", desc=True
        ).limit(limit).execute().data or []
    except Exception:
        return []

def _format_account_section(label: str, snap: dict, posts: list[dict]) -> list[str]:
    lines = [f"## Account: {snap['competitor_name']} on {snap['platform']} [{label}]", ""]
    lines.append(f"- Followers: {snap.get('followers_count') if snap.get('followers_count') is not None else 'N/A'}")
    lines.append(f"- Following: {snap.get('following_count') if snap.get('following_count') is not None else 'N/A'}")
    lines.append(f"- Post count (profile): {snap.get('post_count') if snap.get('post_count') is not None else 'N/A'}")
    lines.append(f"- Total likes (scraped batch): {snap.get('total_likes') or 0}")
    lines.append(f"- Total comments (scraped batch): {snap.get('total_comments') or 0}")
    eng = snap.get("avg_engagement_rate")
    lines.append(f"- Avg engagement rate: {f'{float(eng):.4f}' if eng is not None else 'N/A'}")
    if snap.get("top_hashtags"):
        try:
            tags = snap["top_hashtags"]
            if isinstance(tags, str):
                tags = json.loads(tags)
            if tags and isinstance(tags, list):
                lines.append(f"- Top hashtags: {', '.join(tags[:10])}")
        except Exception:
            pass
    lines.append("")

    if posts:
        lines.append(f"### Recent posts ({len(posts)})")
        for p in posts:
            caption = (p.get("caption") or "")[:200]
            content_type = p.get("content_type") or p.get("content_type_normalized") or "N/A"
            lines.append(f"- **Type:** {p.get('post_type', 'N/A')} | **Content:** {content_type} | **Caption:** {caption}")
            lines.append(
                f"  - Views: {p.get('views', 'N/A')}, Likes: {p.get('likes', 'N/A')}, "
                f"Comments: {p.get('comments', 'N/A')}, Shares: {p.get('shares', 'N/A')}"
            )
        lines.append("")
    return lines

def build_run_analysis_markdown() -> str:
    lines: list[str] = []

    own_snaps = _latest_own_snapshots()
    for snap in own_snaps:
        posts = _recent_own_posts(snap["platform"], POSTS_PER_ACCOUNT_IN_PROMPT)
        lines += _format_account_section("OUR ACCOUNT", snap, posts)

    comp_snaps = _latest_competitor_snapshots()
    for snap in comp_snaps:
        posts = _recent_posts(snap["platform"], snap["competitor_name"], POSTS_PER_ACCOUNT_IN_PROMPT)
        lines += _format_account_section("COMPETITOR", snap, posts)

    if not own_snaps and not comp_snaps:
        return "No account snapshots available yet — no scraper runs have completed."

    return "\n".join(lines)

def generate_competitor_analysis(scraper_run_id: str, db_path: Optional[str] = None) -> dict:
    markdown = build_run_analysis_markdown()
    prompt = localise(_PROMPT_TEMPLATE, for_format=True).format(run_data=markdown)
    result = call_gemini(prompt)

    executive_summary = str(result.get("executive_summary", "")).strip()
    full_analysis = str(result.get("full_analysis", "")).strip()

    try:
        db = get_db()
        db.table("competitor_analyses").insert({
            "id": str(uuid.uuid4()),
            "scraper_run_id": scraper_run_id,
            "executive_summary": executive_summary,
            "full_analysis": full_analysis,
        }).execute()
    except Exception:
        pass

    return {"executive_summary": executive_summary, "full_analysis": full_analysis}
