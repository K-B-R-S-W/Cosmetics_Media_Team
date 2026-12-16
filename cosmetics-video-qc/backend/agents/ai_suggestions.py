"""AI finder suggestions, kept apart from measured QC findings.

A suggestion is what an AI reviewer thought it saw. It is never a measured
check, never a FIX/CHECK count, never part of the verdict and never a reason to
lock the forecast. Each suggestion must carry a timestamp and evidence text;
anything that does not is dropped rather than shown as an unsupported claim.
"""

from __future__ import annotations

import os
import re
from typing import Any, Callable

AI_SUGGESTION_LABEL = "AI suggestion"
AI_FINDER_STAGES = ("visual_review", "brand_review", "audio_review")
# Strict by design: a short list the editor can trust beats a long one they learn to skip. Each
# reviewer may offer up to 5 CANDIDATES; they are checked against the measurements and merged, and
# only then is the list cut to 3 for the whole video, so a claim that gets dropped never takes the
# place of a good one.
MAX_SUGGESTIONS_PER_REVIEWER = 5
MAX_SUGGESTIONS_PER_VIDEO = 3
# Breaches of the company's advertising rules have their own allowance: they must not be
# crowded out by craft tips, and words like "guaranteed" or "link in bio" are their subject.
MAX_CLAIM_SUGGESTIONS = 5
# A timestamp this far past the end of the video cannot describe anything in it.
OUTSIDE_VIDEO_TOLERANCE_SEC = 1.0
AI_FINDERS_MAX_COST_ENV = "AI_FINDERS_MAX_COST_USD"
DEFAULT_AI_FINDERS_MAX_COST_USD = 0.30
# Two reviewers can describe the same defect in almost the same words. Titles
# whose token sets overlap this much are treated as the same suggestion when
# their time ranges overlap too.
DUPLICATE_TITLE_JACCARD = 0.6
# Which reviewer's copy is kept when several reviewers flag the same thing.
AGENT_PRECEDENCE = ("visual", "brand", "audio")


def ai_finders_max_cost_usd() -> float:
    """Per-job finder spend cap; a bad value falls back to the $0.30 default."""
    raw = (os.getenv(AI_FINDERS_MAX_COST_ENV) or "").strip()
    if not raw:
        return DEFAULT_AI_FINDERS_MAX_COST_USD
    try:
        value = float(raw)
    except ValueError:
        return DEFAULT_AI_FINDERS_MAX_COST_USD
    if value != value or value in (float("inf"), float("-inf")) or value < 0:
        return DEFAULT_AI_FINDERS_MAX_COST_USD
    return value

# Categories a finder must never raise: deterministic checks already own them.
# Both the prompts and this post-filter enforce the rule, so a model that ignores
# the prompt still cannot turn these into suggestions.
NEVER_RAISE_RULES: tuple[tuple[str, re.Pattern[str]], ...] = (
    ("price", re.compile(
        r"\bprice(?:s|d|ing)?\b|\bpricing\b|\brs\.?\s*\d|\blkr\b|\b\d+(?:\.\d+)?\s*(?:lkr|rs)\b"
        r"|\b(?:usd|us\$)\b|\$\s*\d|\bdiscount(?:ed|s)?\b|රුපියල්|රු\.?\s*\d",
        re.IGNORECASE,
    )),
    ("cta", re.compile(
        r"\bcta\b|call[-\s]?to[-\s]?action|\b(?:shop|buy|order)\s+now\b"
        r"|\blink\s+in\s+bio\b|\bswipe\s+up\b|\bclick\s+here\b",
        re.IGNORECASE,
    )),
    ("logo", re.compile(
        r"\blogo\b",
        re.IGNORECASE,
    )),
    ("product_covered_by_overlay", re.compile(
        r"(?:product|logo|label|packshot|bottle|tube|jar)[^.]{0,80}"
        r"(?:cover(?:ed|s|ing)?|obscur(?:ed|es|ing)|hid(?:den|es|ing)|block(?:ed|s|ing)|behind)"
        r"[^.]{0,40}(?:overlay|text|graphic|sticker|caption|subtitle)"
        r"|(?:overlay|text|graphic|sticker|caption|subtitle)[^.]{0,80}"
        r"(?:cover(?:ed|s|ing)?|obscur(?:ed|es|ing)|hid(?:den|es|ing)|block(?:ed|s|ing))"
        r"[^.]{0,40}(?:product|logo|label|packshot|bottle|tube|jar)",
        re.IGNORECASE,
    )),
    ("best_solution_claim", re.compile(
        r"\bbest\s+(?:solution|product|choice|brand|option)\b|\bno\.?\s*1\b"
        r"|\bnumber\s+one\b|\bworld'?s\s+best\b|\bguaranteed\b",
        re.IGNORECASE,
    )),
    ("transcript_event", re.compile(
        r"\b(?:transcrib(?:e|ed|es|ing)|transcription|transcript\s+event)\b",
        re.IGNORECASE,
    )),
    ("camera_move", re.compile(
        r"\bcamera\s+(?:move|movement|motion|pan|zoom|tilt|shake|tracking|dolly|push|pull)\b"
        r"|\b(?:zoom|pan|tilt|dolly|tracking)[-\s]?(?:in|out|left|right|up|down)?\b"
        r"|\bhandheld\b|\bcamera\s+shake\b",
        re.IGNORECASE,
    )),
    ("deterministic_duplicate", re.compile(
        r"\b(?:misspell(?:ed|ing)?|spelling\s+(?:error|mistake|issue)|typo)\b"
        r"|\b(?:phone|contact)\s+number\b"
        r"|-?\d+(?:\.\d+)?\s*(?:lufs|dbtp)\b|\bintegrated\s+loudness\b|\btrue\s+peak\b",
        re.IGNORECASE,
    )),
    ("text_truncation_claim", re.compile(
        r"\b(?:truncat(?:ed|es|ing|ion)|cut(?:ting)?\s+off|cropped|clipped)\b"
        r"[^.]{0,60}\b(?:text|words?|overlays?|captions?|titles?|graphics?|labels?)\b"
        r"|\b(?:text|words?|overlays?|captions?|titles?|graphics?|labels?)\b"
        r"[^.]{0,80}\b(?:truncat(?:ed|es|ing|ion)|cut(?:ting)?\s+off|cropped|clipped)\b",
        re.IGNORECASE,
    )),
)

_ACTION_VERBS: frozenset[str] = frozenset({
    "add", "adjust", "align", "avoid", "balance", "boost", "brighten", "bring",
    "center", "centre", "change", "clarify", "clean", "clear", "clip", "compress",
    "confirm", "contrast", "correct", "crop", "cut", "darken", "decrease", "delay",
    "dim", "drop", "duck", "edit", "enlarge", "ensure", "extend", "fade", "fix",
    "focus", "frame", "give", "hide", "highlight", "hold", "improve", "increase",
    "insert", "keep", "level", "lift", "lighten", "limit", "lower", "make",
    "match", "move", "mute", "normalise", "normalize", "open", "outline", "pace",
    "pause", "place", "position", "pull", "push", "qualify", "raise", "rebalance",
    "recenter", "recentre", "reduce", "reframe", "remove", "rephrase", "replace",
    "reposition", "rerecord", "resize", "reword", "rewrite", "rotate", "scale",
    "separate", "set", "sharpen", "shift", "shorten", "show", "shrink", "simplify",
    "slow", "smooth", "soften", "space", "speed", "stabilise", "stabilize", "start",
    "steady", "stop", "strengthen", "style", "swap", "sync", "tighten", "tone",
    "trim", "turn", "unclutter", "update", "use", "verify", "widen",
})


def is_actionable_title(value: Any) -> bool:
    tokens = _normalise_title(value).split()
    if len(tokens) < 2:
        return False
    first = tokens[0]
    if first in _ACTION_VERBS:
        return True
    if first in ("do", "dont", "don", "please", "re") and len(tokens) >= 2 and tokens[1] in _ACTION_VERBS:
        return True
    return False


def never_raise_reason(text: Any) -> str | None:
    """The forbidden category this text matches, or None when it is allowed."""
    value = str(text or "")
    for category, pattern in NEVER_RAISE_RULES:
        if pattern.search(value):
            return category
    return None


def _timestamp(value: Any) -> float | None:
    if value is None or isinstance(value, bool):
        return None
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    if number != number or number in (float("inf"), float("-inf")) or number < 0:
        return None
    return round(number, 3)


def _text(value: Any) -> str | None:
    if isinstance(value, str):
        text = value.strip()
        return text or None
    if isinstance(value, dict):
        for key in ("text", "quote", "description", "value"):
            text = _text(value.get(key))
            if text:
                return text
    if isinstance(value, (list, tuple)):
        parts = [part for part in (_text(item) for item in value) if part]
        return "; ".join(parts) or None
    return None


def evidence_text(finding: dict[str, Any]) -> str | None:
    """The model's own evidence for a suggestion, never invented by us."""
    for key in ("evidence", "quote", "description"):
        text = _text(finding.get(key))
        if text:
            return text
    return None


def _normalise_title(value: Any) -> str:
    text = str(value or "").lower()
    text = re.sub(r"[^a-z0-9\s]", " ", text)
    return " ".join(text.split())


def _title_tokens(value: Any) -> set[str]:
    return set(_normalise_title(value).split())


def _title_jaccard(first: Any, second: Any) -> float:
    left, right = _title_tokens(first), _title_tokens(second)
    if not left or not right:
        return 0.0
    return len(left & right) / len(left | right)


def _title_range(item: dict[str, Any]) -> tuple[float | None, float | None]:
    return (
        _timestamp(item.get("timestamp_start_sec")),
        _timestamp(item.get("timestamp_end_sec")),
    )


def _ranges_overlap(first: tuple[float | None, float | None],
                    second: tuple[float | None, float | None]) -> bool:
    """Inclusive overlap. A missing end is a whole-video range: it meets everything."""
    first_start, first_end = first
    second_start, second_end = second
    if first_start is None or second_start is None:
        return False
    if first_end is None or second_end is None:
        return True
    return first_start <= second_end and second_start <= first_end


def is_duplicate_suggestion(first: dict[str, Any], second: dict[str, Any]) -> bool:
    """True when two suggestions describe the same thing at the same time."""
    same_title = bool(_normalise_title(first.get("title"))) and (
        _normalise_title(first.get("title")) == _normalise_title(second.get("title"))
    )
    similar_title = _title_jaccard(first.get("title"), second.get("title")) >= DUPLICATE_TITLE_JACCARD
    topic = suggestion_topic(first)
    same_topic = topic is not None and topic == suggestion_topic(second)
    if not (same_title or similar_title or same_topic):
        return False
    return _ranges_overlap(_title_range(first), _title_range(second))


# --------------------------------------------------------------------------- #
# Measured-facts verification: an AI claim a measurement rules out is dropped.
# --------------------------------------------------------------------------- #
# ASSUMPTION: an overexposure claim needs at least one pixel near white (>= 250/255)
# somewhere in the claimed range. This is deliberately lenient: it only drops a claim
# when nothing in the range comes close to white, so real near-clipping is never hidden.
OVEREXPOSURE_MIN_PEAK = 250.0
SILENCE_CLAIM_MIN_SECONDS = 1.0
SILENCE_CLAIM_NOISE_DB = -35.0

_EXPOSURE_CLAIM = re.compile(
    r"\bover[-\s]?expos(?:ed|ure)\b|\bblown[-\s]?out\b|\bblown\b|\bwashed[-\s]?out\b"
    r"|\bhighlights?\b|\bexposure\b|\btoo\s+bright\b|\bglare\b",
    re.IGNORECASE,
)
_SILENCE_CLAIM = re.compile(
    r"\bpauses?\b|\bsilen(?:ce|t)\b|\bdead[-\s]?air\b|\bgaps?\b|\bpacing\b",
    re.IGNORECASE,
)
_LOCAL_REVIEWERS = ("visual", "brand")


def suggestion_topic(item: dict[str, Any]) -> str | None:
    """Coarse topic of a suggestion (``exposure`` / ``silence``) or None."""
    text = " ".join(str(item.get(key) or "") for key in ("title", "evidence"))
    agent = str(item.get("agent") or "")
    if agent in _LOCAL_REVIEWERS and _EXPOSURE_CLAIM.search(text):
        return "exposure"
    if agent == "audio" and _SILENCE_CLAIM.search(text):
        return "silence"
    return None


def verify_suggestions_against_measurements(
    items: Any,
    dropped: dict[str, dict[str, int]] | None = None,
    *,
    brightness_probe: Callable[[float, float | None], float | None] | None = None,
    silence_probe: Callable[[], list[tuple[float, float]] | None] | None = None,
    duration_sec: float | None = None,
) -> list[dict[str, Any]]:
    """Drop claims that the video's own measurements contradict: exposure and silence claims,
    and any claim timed after the end of the video (``duration_sec`` known).

    The probes return None when they cannot measure (the claim is then kept, never
    dropped on a failed probe). Each drop is counted as ``contradicted_by_measurement``.
    """
    source = items if isinstance(items, list) else []
    silences: list[tuple[float, float]] | None = None
    silences_loaded = False
    kept: list[dict[str, Any]] = []
    for item in source:
        if not isinstance(item, dict):
            continue
        topic = suggestion_topic(item)
        contradicted = False
        start = _timestamp(item.get("timestamp_start_sec"))
        end = _timestamp(item.get("timestamp_end_sec"))
        if (
            duration_sec is not None and duration_sec > 0 and start is not None
            and start > duration_sec + OUTSIDE_VIDEO_TOLERANCE_SEC
        ):
            if dropped is not None:
                totals = dropped.setdefault(str(item.get("agent") or "ai"), {})
                totals["outside_video"] = totals.get("outside_video", 0) + 1
            continue
        if topic == "exposure" and brightness_probe is not None and start is not None:
            peak = brightness_probe(start, end)
            contradicted = peak is not None and peak < OVEREXPOSURE_MIN_PEAK
        elif topic == "silence" and silence_probe is not None:
            if not silences_loaded:
                silences, silences_loaded = silence_probe(), True
            if silences is not None:
                window = (start, end)
                contradicted = not any(
                    _ranges_overlap(window, (s, e)) for s, e in silences
                )
        if contradicted:
            if dropped is not None:
                totals = dropped.setdefault(str(item.get("agent") or "ai"), {})
                totals["contradicted_by_measurement"] = totals.get("contradicted_by_measurement", 0) + 1
            continue
        kept.append(item)
    return kept


def dedupe_ai_suggestions(
    items: Any,
    dropped: dict[str, dict[str, int]] | None = None,
    *,
    max_items: int = MAX_SUGGESTIONS_PER_VIDEO,
) -> list[dict[str, Any]]:
    """Merge the same suggestion reported by more than one reviewer.

    The first copy in the order visual, brand, audio is kept and gains
    ``also_flagged_by`` with the reviewers whose duplicate was merged away. The
    merged-away reviewer gets a ``duplicate`` count in ``dropped`` (audit only).
    Titles are compared after lower-casing, stripping punctuation and collapsing
    spaces; near-identical titles (Jaccard >= 0.6) merge only when the time
    ranges overlap. Missing end bounds count as a whole-video range.
    """
    source = items if isinstance(items, list) else []
    candidates = [item for item in source if isinstance(item, dict)]
    rank = {agent: index for index, agent in enumerate(AGENT_PRECEDENCE)}
    order = sorted(
        range(len(candidates)),
        key=lambda index: (rank.get(str(candidates[index].get("agent") or ""), len(rank)), index),
    )

    kept: list[dict[str, Any]] = []
    for index in order:
        item = candidates[index]
        duplicate_of = next((row for row in kept if is_duplicate_suggestion(row, item)), None)
        if duplicate_of is None:
            kept.append(item)
            continue

        reviewer = str(item.get("agent") or "ai")
        primary = str(duplicate_of.get("agent") or "ai")
        if reviewer != primary:
            also = duplicate_of.get("also_flagged_by")
            also = [str(agent) for agent in also] if isinstance(also, list) else []
            if reviewer not in also:
                also.append(reviewer)
                duplicate_of["also_flagged_by"] = also
        if dropped is not None:
            reviewer_totals = dropped.setdefault(reviewer, {})
            reviewer_totals["duplicate"] = reviewer_totals.get("duplicate", 0) + 1

    other_count = sum(1 for row in kept if row.get("kind") != "claim")
    if max_items is not None and other_count > max_items:
        scored = sorted(
            [idx for idx, row in enumerate(kept) if row.get("kind") != "claim"],
            key=lambda idx: (
                -len(kept[idx].get("also_flagged_by") or []),
                rank.get(str(kept[idx].get("agent") or ""), len(rank)),
                idx,
            ),
        )
        keep_indices = set(scored[:max_items])
        trimmed: list[dict[str, Any]] = []
        for idx, item in enumerate(kept):
            if idx in keep_indices or item.get("kind") == "claim":
                trimmed.append(item)
            elif dropped is not None:
                reviewer = str(item.get("agent") or "ai")
                reviewer_totals = dropped.setdefault(reviewer, {})
                reviewer_totals["over_limit"] = reviewer_totals.get("over_limit", 0) + 1
        kept = trimmed
    return kept



def build_ai_suggestions_with_drops(
    findings: Any,
    *,
    agent: str,
    model: str | None = None,
) -> tuple[list[dict[str, Any]], dict[str, int]]:
    """Normalise one finder's findings into suggestions plus per-reason drop counts."""
    out: list[dict[str, Any]] = []
    dropped: dict[str, int] = {}
    claims = 0

    def drop(reason: str) -> None:
        dropped[reason] = dropped.get(reason, 0) + 1

    if not isinstance(findings, list):
        return out, dropped
    for finding in findings:
        if not isinstance(finding, dict):
            continue
        if str(finding.get("source") or "") == "measured_loudness":
            continue
        start = _timestamp(finding.get("timestamp_start_sec"))
        if start is None:
            drop("no_timestamp")
            continue
        evidence = evidence_text(finding)
        if not evidence:
            drop("no_evidence")
            continue
        title = str(finding.get("title") or "").strip()
        description = _text(finding.get("description")) or ""
        is_claim = agent == "brand" and finding.get("kind") == "claim"
        forbidden = None if is_claim else never_raise_reason(" ".join((title, description, evidence)))
        if forbidden:
            drop(forbidden)
            continue
        if not is_actionable_title(title):
            drop("not_actionable")
            continue
        over = (claims >= MAX_CLAIM_SUGGESTIONS if is_claim
                else len(out) - claims >= MAX_SUGGESTIONS_PER_REVIEWER)
        if over:
            drop("over_limit")
            continue
        claims += int(is_claim)
        end = _timestamp(finding.get("timestamp_end_sec"))
        out.append({
            **({"kind": "claim"} if is_claim else {}),
            "id": f"ai-{agent}-{len(out) + 1}",
            "source": "ai_finder",
            "agent": agent,
            "model": str(model) if model else None,
            "measured": False,
            "label": AI_SUGGESTION_LABEL,
            "title": title,
            "evidence": evidence,
            "timestamp_start_sec": start,
            "timestamp_end_sec": end,
        })
    return out, dropped


def build_ai_suggestions(
    findings: Any,
    *,
    agent: str,
    model: str | None = None,
) -> list[dict[str, Any]]:
    """The suggestion list, kept for callers that do not need the drop audit."""
    return build_ai_suggestions_with_drops(findings, agent=agent, model=model)[0]

