"""Gemini narrative for the monthly Social Report.

Gemini receives only the computed facts and returns words. Afterwards every number in
every sentence is checked against the facts: a sentence that contains a number the facts
do not contain is dropped (the PDF then uses its own computed wording for that slot). A
failed or unavailable Gemini call never blocks the report; the PDF says so plainly.
"""

from __future__ import annotations

import json
import logging
import re
from pathlib import Path
from typing import Any

from config.company_profile import localise
logger = logging.getLogger("agents.social_report")

PROMPT_PATH = Path(__file__).resolve().parent.parent / "prompts" / "social_report_prompt.txt"
PLATFORMS = ("facebook", "instagram", "youtube", "tiktok")

NARRATIVE_OK = "ok"
NARRATIVE_PARTIAL = "partial"
NARRATIVE_UNAVAILABLE = "unavailable"

_NUMBER_RE = re.compile(r"\d[\d,]*(?:\.\d+)?")

RESPONSE_SCHEMA = {
    "type": "OBJECT",
    "properties": {
        "headline": {"type": "STRING"},
        "wins": {"type": "ARRAY", "items": {"type": "STRING"}},
        "concerns": {"type": "ARRAY", "items": {"type": "STRING"}},
        "platform_summaries": {
            "type": "ARRAY",
            "items": {
                "type": "OBJECT",
                "properties": {"platform": {"type": "STRING"}, "summary": {"type": "STRING"}},
                "required": ["platform", "summary"],
            },
        },
        "post_notes": {
            "type": "ARRAY",
            "items": {
                "type": "OBJECT",
                "properties": {"post_id": {"type": "STRING"}, "note": {"type": "STRING"}},
                "required": ["post_id", "note"],
            },
        },
        "themes": {"type": "ARRAY", "items": {"type": "STRING"}},
        "recommendations": {
            "type": "ARRAY",
            "items": {
                "type": "OBJECT",
                "properties": {"action": {"type": "STRING"}, "reason": {"type": "STRING"}},
                "required": ["action", "reason"],
            },
        },
    },
    "required": ["headline", "wins", "concerns", "platform_summaries", "post_notes",
                 "themes", "recommendations"],
}

LIMITS = {
    "headline": 160, "win": 170, "concern": 170, "platform": 330, "post_note": 140,
    "theme": 170, "action": 110, "reason": 170,
}


# --------------------------------------------------------------------------- #
# facts for the prompt, and the set of numbers the model may quote            #
# --------------------------------------------------------------------------- #


def prompt_facts(data: dict) -> dict:
    """A trimmed copy of the report facts: what the model needs, nothing else."""
    out: dict[str, Any] = {
        "month": data["month_label"],
        "previous_month": data["previous_month_label"],
        "total_posts": data["total_posts"],
        "platforms": {},
        "cross_platform": data["cross_platform"],
        "format_comparison": data["format_comparison"],
        "posting_patterns": {
            k: v for k, v in (data.get("patterns") or {}).items()
            if k in ("available", "best_weekday", "best_day_part", "posts_used")
        },
        "targets": data.get("targets") or [],
        "how_score_works": "post score 0-100 = weighted percentile of reach, interaction rate, "
                           "shares and saves inside the same platform and format",
    }
    for platform, block in data["platforms"].items():
        if not block.get("tracked"):
            out["platforms"][platform] = {"tracked": False}
            continue
        f = block.get("followers")
        out["platforms"][platform] = {
            "tracked": True,
            "audience_word": block["audience_word"],
            "audience": (
                {"start": f["start"], "end": f["end"], "gain": f["gain"], "gain_pct": _r(f["gain_pct"]),
                 "start_basis": f["start_basis"]} if f else None
            ),
            "previous_month_gain": (block.get("previous_followers") or {}).get("gain"),
            "posts": block["stats"]["posts"],
            "total_views": block["stats"]["total_views"],
            "total_interactions": block["stats"]["total_interactions"],
            "interaction_rate_pct": _r((block["stats"]["interaction_rate"] or 0) * 100)
            if block["stats"]["interaction_rate"] is not None else None,
            "posts_change_pct": _r(block.get("posts_change_pct")),
            "views_change_pct": _r(block.get("views_change_pct")),
            "formats": block["stats"]["formats"],
            "top_posts": [
                {
                    "post_id": p["id"], "rank": p["rank"], "format": p["format_label"],
                    "weekday": p["posted_weekday"], "caption": (p["caption"] or "")[:200] or None,
                    "views": p["views"], "likes": p["likes"], "comments": p["comments"],
                    "shares": p["shares"], "saves": p["saves"], "score": p["score"],
                }
                for p in block["top_posts"]
            ],
        }
    return out


def _r(value: Any, digits: int = 1) -> Any:
    return None if value is None else round(float(value), digits)


def _norm(token: str) -> str:
    token = token.replace(",", "")
    if "." in token:
        token = token.rstrip("0").rstrip(".")
    return token


def allowed_numbers(facts: Any) -> set[str]:
    """Every number the model may write: all numbers in the facts (also rounded to 0 and 1
    decimals, and as absolute values) plus small whole numbers 0-31 (ranks, counts, days)."""
    allowed = {str(i) for i in range(0, 32)}

    def add(value: float) -> None:
        for candidate in (value, abs(value)):
            allowed.add(_norm(f"{candidate:.0f}"))
            allowed.add(_norm(f"{candidate:.1f}"))
            allowed.add(_norm(f"{candidate:.2f}"))
            if float(candidate).is_integer():
                allowed.add(_norm(str(int(candidate))))

    def walk(node: Any) -> None:
        if isinstance(node, bool) or node is None:
            return
        if isinstance(node, (int, float)):
            add(float(node))
        elif isinstance(node, str):
            for token in _NUMBER_RE.findall(node):
                allowed.add(_norm(token))
        elif isinstance(node, dict):
            for value in node.values():
                walk(value)
        elif isinstance(node, (list, tuple)):
            for value in node:
                walk(value)

    walk(facts)
    return allowed


def numbers_in(text: str) -> list[str]:
    return [_norm(token) for token in _NUMBER_RE.findall(text or "")]


def numbers_grounded(text: str, allowed: set[str]) -> bool:
    return all(token in allowed for token in numbers_in(text))


def _clean(text: Any, limit: int, allowed: set[str]) -> str | None:
    if not isinstance(text, str):
        return None
    value = " ".join(text.split())
    if not value or len(value) > limit + 40:
        return None
    if not numbers_grounded(value, allowed):
        return None
    return value


# --------------------------------------------------------------------------- #
# the call                                                                    #
# --------------------------------------------------------------------------- #


def validate_narrative(raw: Any, data: dict) -> tuple[dict, dict]:
    """Keep only grounded, well-formed text. Returns (narrative, drop_counts)."""
    allowed = allowed_numbers(prompt_facts(data))
    dropped = {"kept": 0, "dropped": 0}
    top_ids = {
        str(p["id"]) for block in data["platforms"].values() if block.get("tracked")
        for p in block["top_posts"]
    }

    def keep(value: str | None) -> str | None:
        dropped["kept" if value else "dropped"] += 1
        return value

    raw = raw if isinstance(raw, dict) else {}
    narrative: dict[str, Any] = {
        "headline": keep(_clean(raw.get("headline"), LIMITS["headline"], allowed)),
        "wins": [], "concerns": [], "platform_summaries": {}, "post_notes": {},
        "themes": [], "recommendations": [],
    }
    for key, limit, bucket in (("wins", "win", "wins"), ("concerns", "concern", "concerns"),
                               ("themes", "theme", "themes")):
        for item in (raw.get(key) or [])[:5]:
            cleaned = keep(_clean(item, LIMITS[limit], allowed))
            if cleaned:
                narrative[bucket].append(cleaned)
    for item in raw.get("platform_summaries") or []:
        if not isinstance(item, dict):
            continue
        platform = str(item.get("platform") or "").lower()
        block = data["platforms"].get(platform)
        if platform not in PLATFORMS or not block or not block.get("tracked"):
            continue
        cleaned = keep(_clean(item.get("summary"), LIMITS["platform"], allowed))
        if cleaned:
            narrative["platform_summaries"][platform] = cleaned
    for item in raw.get("post_notes") or []:
        if not isinstance(item, dict) or str(item.get("post_id")) not in top_ids:
            continue
        cleaned = keep(_clean(item.get("note"), LIMITS["post_note"], allowed))
        if cleaned:
            narrative["post_notes"][str(item["post_id"])] = cleaned
    for item in (raw.get("recommendations") or [])[:6]:
        if not isinstance(item, dict):
            continue
        action = _clean(item.get("action"), LIMITS["action"], allowed)
        reason = _clean(item.get("reason"), LIMITS["reason"], allowed)
        keep(action and reason)
        if action and reason:
            narrative["recommendations"].append({"action": action, "reason": reason})
    return narrative, dropped


def unavailable_narrative(reason: str) -> dict:
    return {
        "status": NARRATIVE_UNAVAILABLE, "reason": reason, "model": None, "headline": None,
        "wins": [], "concerns": [], "platform_summaries": {}, "post_notes": {},
        "themes": [], "recommendations": [],
    }


def generate_narrative(data: dict, *, call=None) -> dict:
    """Ask Gemini for the written part. Never raises: failure becomes ``unavailable``."""
    tracked = [b for b in data["platforms"].values() if b.get("tracked")]
    if not tracked or data.get("total_posts", 0) == 0 and not any(
        b.get("followers") for b in tracked
    ):
        return unavailable_narrative("There was no data for this month to write about.")
    try:
        if call is None:
            from agents.base import call_gemini, resolve_model

            model = resolve_model("narrative")

            def call(prompt: str) -> dict:  # noqa: E306
                return call_gemini(prompt, stage="narrative", usage_stage="social_report",
                                   response_schema=RESPONSE_SCHEMA)
        else:
            model = "injected"
        prompt = localise(PROMPT_PATH.read_text(encoding="utf-8")).replace(
            "{facts_json}", json.dumps(prompt_facts(data), ensure_ascii=False, indent=1, default=str)
        )
        raw = call(prompt)
    except Exception as exc:  # noqa: BLE001 - narrative is optional, the numbers are not
        logger.warning("Social report narrative unavailable: %s", type(exc).__name__)
        return unavailable_narrative(f"Gemini could not be reached ({type(exc).__name__}).")

    narrative, counts = validate_narrative(raw, data)
    usable = bool(narrative["headline"] or narrative["wins"] or narrative["recommendations"]
                  or narrative["platform_summaries"])
    if not usable:
        return unavailable_narrative("Gemini's text did not pass the number check.")
    narrative["status"] = NARRATIVE_OK if counts["dropped"] == 0 else NARRATIVE_PARTIAL
    narrative["model"] = model
    narrative["reason"] = None
    narrative["dropped"] = counts["dropped"]
    return narrative
