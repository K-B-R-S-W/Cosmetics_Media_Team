"""
agents/event_extractor.py — Structured Event & Effects Parser
Master Spec v1 (§8, §10) — Parser-only module (Zero additional API calls)
"""
from __future__ import annotations

import logging
import re
from dataclasses import dataclass, field
from typing import Any

logger = logging.getLogger("agents.event_extractor")


@dataclass
class VisualEvent:
    # 'CAMERA_MOTION', 'EDITORIAL_TRANSITION', 'EFFECT' (P3.2 whole-video pass),
    # plus the legacy parser buckets 'TRANSITION', 'EFFECT', 'TEXT', 'GRAPHIC', 'PRODUCT'.
    category: str
    start_sec: float
    end_sec: float
    description: str
    confidence: float
    raw_text: str
    is_editorial_effect: bool = False
    # Specific movement/transition type (zoom_in, hard_cut, ...) for the report.
    event_type: str = ""
    # Deterministic evidence attached afterwards (e.g. OpenCV motion interval).
    evidence: dict[str, Any] = field(default_factory=dict)
    # P3.2 merge metadata: "opencv" | "gemini" | "" (legacy parser events).
    source: str = ""
    confirmed_by: list[str] = field(default_factory=list)
    unconfirmed_by_opencv: bool = False


# Permissive regex for lines formatted as:
# - [MM:SS-MM:SS] CATEGORY: description (confidence=0.XX)
EVENT_LINE_RE = re.compile(
    r"^[-*•]?\s*\[\s*(\d{1,2}):(\d{2}(?:\.\d+)?)\s*(?:--|—|–|-)\s*(\d{1,2}):(\d{2}(?:\.\d+)?)\s*\]\s*"
    r"([A-Z_]+)\s*:\s*(.*?)\s*\(\s*(?:confidence\s*=\s*)?([\d.]+)\s*\)\s*$",
    re.IGNORECASE,
)


class EventExtractor:
    """
    Parses structured event lines and detected effects from the unified Gemini visual response.
    Never initiates a separate LLM call.
    """

    @staticmethod
    def parse_event_lines(raw_text: str) -> list[VisualEvent]:
        events: list[VisualEvent] = []
        if not raw_text:
            return events

        for line in raw_text.splitlines():
            line = line.strip()
            if not line:
                continue

            m = EVENT_LINE_RE.match(line)
            if not m:
                continue

            m1, s1, m2, s2, category, desc, conf_str = m.groups()
            category = category.upper()
            if category not in ("TRANSITION", "EFFECT", "TEXT", "GRAPHIC", "PRODUCT"):
                continue

            start_sec = int(m1) * 60 + float(s1)
            end_sec = int(m2) * 60 + float(s2)
            conf = float(conf_str) if conf_str else 0.85

            events.append(VisualEvent(
                category=category,
                start_sec=round(start_sec, 3),
                end_sec=round(end_sec, 3),
                description=desc.strip(),
                confidence=conf,
                raw_text=line,
                is_editorial_effect=(category in ("TRANSITION", "EFFECT"))
            ))

        logger.info("Extracted %d visual events from multimodal output", len(events))
        return events

    @staticmethod
    def parse_visual_response(response_dict: dict[str, Any]) -> dict[str, Any]:
        """Normalizes findings, detected effects, and parsed events from the visual agent's response."""
        raw_events_text = response_dict.get("raw_events_text", "")
        events = EventExtractor.parse_event_lines(raw_events_text)

        detected_effects = response_dict.get("detected_effects", [])
        if not detected_effects:
            # Extract effects from parsed events
            detected_effects = [
                {
                    "type": ev.category.lower(),
                    "description": ev.description,
                    "start_sec": ev.start_sec,
                    "end_sec": ev.end_sec,
                    "confidence": ev.confidence
                }
                for ev in events if ev.is_editorial_effect
            ]

        return {
            "events": events,
            "detected_effects": detected_effects,
            "text_overlays": [ev for ev in events if ev.category == "TEXT"],
            "graphics": [ev for ev in events if ev.category == "GRAPHIC"],
            "products": [ev for ev in events if ev.category == "PRODUCT"]
        }
