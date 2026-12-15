from typing import Optional
from competitors.scope import drop_excluded, excluded_social_names
from db.client import get_db

def get_competitor_context(db_path: Optional[str] = None, content_type: str = "", platform: str = "", limit: int = 5) -> dict:
    try:
        db = get_db()
        query = db.table("competitor_posts").select("competitor_name, views, likes, shares, caption, post_date")
        if platform:
            query = query.eq("platform", platform.lower())
        excluded = excluded_social_names(db)
        # Switched-off and non-direct brands are not benchmarks: read wider, then trim.
        res = query.order("views", desc=True).limit(limit * 10 if excluded else limit).execute()
        rows = drop_excluded(res.data or [], excluded)[:limit]
    except Exception:
        rows = []

    if not rows:
        return {
            "pool_size": 0,
            "summary": "No competitor data available. Run competitor ingestion first.",
        }

    valid_views = [r["views"] for r in rows if r.get("views")]
    avg_views = round(sum(valid_views) / len(valid_views)) if valid_views else 0
    top = rows[0]
    top_views = top.get("views") or 0
    top_name = top.get("competitor_name") or "Unknown"

    return {
        "pool_size": len(rows),
        "top_competitor": top_name,
        "top_views": top_views,
        "avg_views": avg_views,
        "summary": (
            f"Top competitor {content_type} post on {platform}: "
            f"{top_name} with {top_views:,} views. "
            f"Average across top {len(rows)}: {avg_views:,} views."
        ),
    }
