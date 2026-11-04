"""intelligence/ads_verdict.py — the ONE AI verdict per competitor report (P4.1 A2).

The numbers always come from ``competitors/progress.py``; the model only writes
judgement text about them. Contract:

* ONE OpenRouter call for the whole report, stage ``ads_report`` (usage_events row,
  cost 0 on the free variant, counted by the existing ledger);
* the input is a compact facts JSON (names, numbers, labels) - never ad text, never
  an image;
* the answer must be JSON matching :class:`AdsVerdict`, every ``competitor_id`` must
  match the input exactly, every number in the text must exist in the facts, and a
  baseline run may not claim progress. A violation is retried once, then dropped;
* on any final failure (or an empty OPENROUTER_API_KEY) the caller still renders the
  report from the code facts and shows "AI summary unavailable";
* cached by ``facts_hash``, so re-clicking with no new data makes no call.
"""

from __future__ import annotations

import asyncio
import json
import logging
import re
from typing import Any

from pydantic import BaseModel, Field, ValidationError

logger = logging.getLogger("intelligence.ads_verdict")

STAGE = "ads_report"
MAX_ATTEMPTS = 2
# The model is a reasoning model: on a real facts payload it can spend 8k+ tokens
# thinking before writing a word, so the verdict starts above the client default and
# doubles once on a finish_reason=length.
VERDICT_MIN_MAX_TOKENS = 8192
PROGRESS_WORDS = (
    "grew", "growth", "growing", "increase", "increased", "increasing", "rose", "rising",
    "gained", "gaining", "up by", "surged", "climbed", "improved", "improving",
)
NUMBER_RE = re.compile(r"\d+(?:[.,]\d+)?")

SYSTEM_PROMPT = (
    "You are a careful competitor-intelligence analyst for a Sri Lankan cosmetics retailer. "
    "You receive facts computed by code. Use ONLY those numbers; never estimate, never invent "
    "a number, and never claim progress when history_state is 'baseline'. "
    "Meta ad metrics (likes, comments, shares, spend, reach, impressions) are NOT available for "
    "Sri Lanka and TikTok ads are not covered - say so when it matters. "
    "Keep every text field short and specific."
)


class CompetitorVerdict(BaseModel):
    competitor_id: str
    verdict: str = Field(min_length=1, max_length=400)
    strengths: list[str] = Field(default_factory=list, max_length=5)
    risks: list[str] = Field(default_factory=list, max_length=5)


class AdsVerdict(BaseModel):
    overall_summary: str = Field(min_length=1, max_length=900)
    per_competitor: list[CompetitorVerdict] = Field(default_factory=list)
    recommended_actions: list[str] = Field(default_factory=list, max_length=8)


class VerdictRejected(RuntimeError):
    """The model's answer failed validation (ids, numbers or a baseline claim)."""


def compact_facts(facts: dict) -> dict:
    """The facts the model sees: numbers and labels only, no ad text."""
    competitors = []
    for row in facts.get("competitors") or []:
        ads = row.get("ads") or {}
        longest = ads.get("longest_running") or {}
        followers = {
            platform: {
                "latest": value.get("latest"),
                "previous": value.get("previous"),
                "change_absolute": (value.get("change_previous") or {}).get("absolute"),
                "change_percent": (value.get("change_previous") or {}).get("percent"),
            }
            for platform, value in (row.get("followers") or {}).items()
        }
        competitors.append({
            "competitor_id": row.get("competitor_id"),
            "name": row.get("name"),
            "history_state": row.get("history_state"),
            "followers": followers,
            "ads": {
                "active": ads.get("active"),
                "kept": ads.get("kept"),
                "new": len(ads.get("new") or []),
                "rotated_out": len(ads.get("rotated_out") or []),
                "stopped": len(ads.get("stopped") or []),
                "avg_days_running_active": ads.get("avg_days_running_active"),
                "longest_running_days": longest.get("days_running"),
                "platforms": ads.get("platforms") or [],
                "variants": ads.get("variants"),
            },
            "metric_deltas": {
                name: value.get("delta") for name, value in (row.get("metric_deltas") or {}).items()
            } or None,
        })
    return {
        "history_state": facts.get("history_state"),
        "competitors": competitors,
        "data_limits": facts.get("data_limits") or {},
    }


def _fact_numbers(payload: Any) -> set[str]:
    """Every number that appears in the facts, in the forms a model might echo."""
    found: set[str] = set()

    def walk(value):
        if isinstance(value, dict):
            for item in value.values():
                walk(item)
        elif isinstance(value, (list, tuple)):
            for item in value:
                walk(item)
        elif isinstance(value, bool) or value is None:
            return
        elif isinstance(value, (int, float)):
            found.add(str(value))
            if float(value).is_integer():
                found.add(str(int(value)))
            else:
                found.add(str(round(value, 1)))
            found.add(f"{value:,.0f}")
        elif isinstance(value, str) and NUMBER_RE.fullmatch(value.strip()):
            found.add(value.strip())

    walk(payload)
    return found


def _text_fields(verdict: AdsVerdict) -> list[str]:
    texts = [verdict.overall_summary, *verdict.recommended_actions]
    for row in verdict.per_competitor:
        texts.extend([row.verdict, *row.strengths, *row.risks])
    return texts


def validate_verdict(verdict: AdsVerdict, payload: dict) -> None:
    """Ids must match exactly, numbers must exist, no progress on a baseline run."""
    expected = {str(row.get("competitor_id")) for row in payload.get("competitors") or []}
    returned = {row.competitor_id for row in verdict.per_competitor}
    if returned - expected:
        raise VerdictRejected(f"unknown competitor_id(s): {sorted(returned - expected)}")
    if expected - returned:
        raise VerdictRejected(f"missing competitor_id(s): {sorted(expected - returned)}")

    allowed = _fact_numbers(payload)
    for text in _text_fields(verdict):
        for number in NUMBER_RE.findall(text or ""):
            if number not in allowed and number.rstrip(".") not in allowed:
                raise VerdictRejected(f"number {number!r} is not in the facts")

    if payload.get("history_state") == "baseline":
        for text in _text_fields(verdict):
            lowered = (text or "").lower()
            if "%" in lowered or any(word in lowered for word in PROGRESS_WORDS):
                raise VerdictRejected("progress claimed on a baseline run")



def build_prompt(payload: dict, *, correction: str | None = None) -> str:
    instruction = (
        "Write the competitor report verdict as JSON with exactly these keys: "
        '{"overall_summary": string, "per_competitor": [{"competitor_id": string, '
        '"verdict": string, "strengths": [string], "risks": [string]}], '
        '"recommended_actions": [string]}. '
        "Use every competitor_id exactly as given and no others. "
        "Only use numbers that appear in the facts below - never a number you counted, "
        "estimated or derived yourself (write a word instead when a count is absent). "
        "Answer directly: at most 80 words per text field, no long deliberation."
    )
    if correction:
        instruction += f"\nYour previous answer was rejected: {correction}. Fix it."
    facts_json = json.dumps(payload, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
    return f"{instruction}\n\nFACTS:\n{facts_json}"


def cached_verdict(db, facts_hash_value: str) -> dict | None:
    """The verdict of an identical facts hash, if one was stored."""
    try:
        rows = (
            db.table("competitor_reports")
            .select("verdict_json,model")
            .eq("facts_hash", facts_hash_value)
            .limit(5)
            .execute()
            .data
            or []
        )
    except Exception:
        return None
    for row in rows:
        verdict = row.get("verdict_json")
        if isinstance(verdict, dict) and verdict.get("overall_summary"):
            return {"verdict": verdict, "model": row.get("model"), "cached": True}
    return None


def generate_verdict(
    facts: dict,
    *,
    facts_hash_value: str,
    db=None,
    client=None,
    allow_cache: bool = True,
) -> dict:
    """One call (or a cache hit). Never raises: failure returns ``available: False``."""
    if allow_cache and db is not None:
        hit = cached_verdict(db, facts_hash_value)
        if hit:
            return {**hit, "available": True, "attempts": 0, "error": None}

    payload = compact_facts(facts)
    try:
        from intelligence.openrouter_client import OpenRouterClient

        client = client or OpenRouterClient()
        if int(getattr(client, "max_tokens", 0) or 0) < VERDICT_MIN_MAX_TOKENS:
            client.max_tokens = VERDICT_MIN_MAX_TOKENS
    except Exception as exc:  # a missing key must not break the report
        logger.warning("Verdict client unavailable: %s", type(exc).__name__)
        return {
            "available": False,
            "verdict": None,
            "error": "OPENROUTER_API_KEY is not set",
            "attempts": 0,
        }

    correction = None
    last_error = None
    for attempt in range(1, MAX_ATTEMPTS + 1):
        try:
            answer = asyncio.run(
                client.ask_json(
                    build_prompt(payload, correction=correction), AdsVerdict, stage=STAGE
                )
            )
            validate_verdict(answer, payload)
            return {
                "available": True,
                "verdict": answer.model_dump(),
                "model": getattr(client, "model", None),
                "cached": False,
                "attempts": attempt,
                "error": None,
            }
        except VerdictRejected as exc:
            last_error = str(exc)
            correction = str(exc)
            logger.warning("Verdict rejected (attempt %d): %s", attempt, exc)
        except ValidationError as exc:
            last_error = f"schema: {exc.error_count()} error(s)"
            correction = "the JSON did not match the required schema"
            logger.warning("Verdict schema error (attempt %d)", attempt)
        except Exception as exc:
            last_error = f"{type(exc).__name__}: {exc}"
            logger.warning("Verdict call failed (attempt %d): %s", attempt, last_error)
            if "empty message content" in last_error and attempt < MAX_ATTEMPTS:
                # The reasoning pass used the whole budget (finish_reason=length).
                # One retry with double the budget is still a single extra call.
                current = int(getattr(client, "max_tokens", 0) or 0)
                if current:
                    client.max_tokens = current * 2
                    logger.warning("Verdict retry with max_tokens=%d", client.max_tokens)
                    continue
            break
    return {"available": False, "verdict": None, "error": last_error, "attempts": MAX_ATTEMPTS}

