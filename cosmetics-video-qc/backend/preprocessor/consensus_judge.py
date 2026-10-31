"""
preprocessor/consensus_judge.py — 3-Layer AI-Consensus Adjudication Pattern
Master Spec v1 (§8)
"""
from __future__ import annotations

import logging
from collections.abc import Callable
from dataclasses import dataclass
from typing import Any

logger = logging.getLogger("preprocessor.consensus_judge")


@dataclass
class ConsensusVerdict:
    final_label: str
    confidence: float
    adjudication_type: str    # 'agreement' or 'judge_adjudicated'
    reasoning: str
    is_defect: bool
    evidence: dict[str, Any]


class ConsensusJudge:
    """
    Adjudicates between deterministic measurements (OpenCV) and semantic interpretation (Gemini).
    Fires the Judge Agent ONLY when OpenCV and Gemini disagree.
    """

    @staticmethod
    def adjudicate(
        category: str,
        deterministic_label: str,
        deterministic_metric: float,
        threshold: float,
        semantic_label: str,
        semantic_reasoning: str,
        judge_call_fn: Callable[[dict[str, Any]], dict[str, Any]] | None = None
    ) -> ConsensusVerdict:
        """
        Adjudicates a single event interval.
        - If deterministic and semantic agree: returns immediately at 0 additional cost.
        - If they disagree: fires judge_call_fn (targeted Gemini Judge prompt) to resolve.
        """
        # Check agreement
        if deterministic_label == semantic_label:
            return ConsensusVerdict(
                final_label=deterministic_label,
                confidence=0.95,
                adjudication_type="agreement",
                reasoning=f"OpenCV ({deterministic_metric:.2f}) and Gemini agree on {deterministic_label}.",
                is_defect=(deterministic_label in ("out_of_focus", "motion_blur")),
                evidence={
                    "metric": deterministic_metric,
                    "threshold": threshold,
                    "semantic_reasoning": semantic_reasoning
                }
            )

        logger.info(
            "Consensus mismatch for %s: OpenCV=%s (%.2f vs thresh %.2f), Gemini=%s. Invoking Judge Agent...",
            category, deterministic_label, deterministic_metric, threshold, semantic_label
        )

        if judge_call_fn:
            payload = {
                "category": category,
                "opencv_measurement": deterministic_label,
                "opencv_score": deterministic_metric,
                "threshold": threshold,
                "gemini_interpretation": semantic_label,
                "gemini_reasoning": semantic_reasoning
            }
            try:
                judge_res = judge_call_fn(payload)
                return ConsensusVerdict(
                    final_label=judge_res.get("decision", semantic_label),
                    confidence=float(judge_res.get("confidence", 0.85)),
                    adjudication_type="judge_adjudicated",
                    reasoning=judge_res.get("reasoning", "Judge resolved disagreement"),
                    is_defect=bool(judge_res.get("is_defect", False)),
                    evidence=payload
                )
            except Exception as e:
                logger.error("Judge Agent call failed: %s. Falling back to semantic interpretation.", e)

        # Fallback if Judge Agent is unavailable or fails: semantic interpretation with lower confidence
        return ConsensusVerdict(
            final_label=semantic_label,
            confidence=0.75,
            adjudication_type="fallback_semantic",
            reasoning=f"Disagreement (OpenCV={deterministic_label}, Gemini={semantic_label}); fallback to semantic.",
            is_defect=(semantic_label in ("out_of_focus", "motion_blur")),
            evidence={"metric": deterministic_metric, "threshold": threshold}
        )
