"""
prediction/scorer.py — Weighted Percentile Predictor with Novelty & Presenter Adjustments
Master Spec v1 (§10, §15)
"""
from __future__ import annotations

import logging
from dataclasses import dataclass, field

from intelligence.presenter import PresenterSignature
from intelligence.similarity import NoveltyScoreResult

logger = logging.getLogger("prediction.scorer")


def percentile(data: list[int | float], p: float) -> int:
    if not data:
        return 0
    s_data = sorted(data)
    idx = (len(s_data) - 1) * p / 100.0
    lo, hi = int(idx), min(int(idx) + 1, len(s_data) - 1)
    return int(s_data[lo] + (s_data[hi] - s_data[lo]) * (idx - lo))


@dataclass
class PredictionForecast:
    platform: str
    p25_views: int
    p50_views: int
    p75_views: int
    confidence_score: float
    confidence_range_width: float
    benchmark_own: int
    benchmark_competitor: int
    novelty_penalty_pct: float
    novelty_risk: str
    presenter_cluster_id: str
    presenter_uncertainty_factor: float
    calibration_factor: float = 1.0
    key_positive_signals: list[str] = field(default_factory=list)
    key_negative_signals: list[str] = field(default_factory=list)
    narrative_summary: str = ""


class PerformancePredictor:
    """Predicts content performance ranges using comparable retrieval, novelty penalty, presenter tuning, and calibration."""

    @staticmethod
    def predict_performance(
        platform: str,
        own_post_views: list[int],
        competitor_post_views: list[int],
        novelty_result: NoveltyScoreResult,
        presenter_signature: PresenterSignature,
        timing_score: float = 1.0,
        calibration_factor: float = 1.0,
        qc_passed: bool = True
    ) -> PredictionForecast:
        """
        Calculates confidence-aware view range (p25, p50, p75).
        MANDATORY: Requires novelty_result and presenter_signature inputs.
        """
        if not qc_passed:
            raise ValueError("Prediction cannot be calculated while QC has unresolved Must-Fix issues.")

        if novelty_result is None or presenter_signature is None:
            raise ValueError("Prediction requires both novelty_result and presenter_signature. Cannot omit.")

        # Baseline views from own historical posts (or competitor pool fallback)
        pool = own_post_views if len(own_post_views) >= 10 else (competitor_post_views or [10000, 20000, 35000])
        raw_p25 = percentile(pool, 25)
        raw_p50 = percentile(pool, 50)
        raw_p75 = percentile(pool, 75)

        own_bench = percentile(own_post_views, 50) if own_post_views else raw_p50
        comp_bench = percentile(competitor_post_views, 50) if competitor_post_views else raw_p50

        # 1. Freshness / Repetition Penalty (Master Spec §10, §15)
        novelty_penalty = 0.0
        pos_signals = []
        neg_signals = []

        if novelty_result.repetition_risk == "HIGH":
            novelty_penalty = 0.22  # 22% penalty for high repetition
            neg_signals.append(f"High repetition risk (novelty score {novelty_result.novelty_score:.0f}/100) - similar to recent post.")
        elif novelty_result.repetition_risk == "MODERATE":
            novelty_penalty = 0.10
            neg_signals.append("Moderate repetition risk - product/format overlap with recent posts.")
        else:
            pos_signals.append(f"Fresh creative angle (novelty score {novelty_result.novelty_score:.0f}/100).")

        # 2. Presenter Uncertainty Adjustment (Master Spec §13, §15)
        spread_mult = presenter_signature.confidence_spread_multiplier
        if presenter_signature.is_new_presenter:
            neg_signals.append("New presenter without historical baseline expands prediction uncertainty.")
        else:
            pos_signals.append(f"Established presenter ({presenter_signature.cluster_id}) with proven audience retention.")

        # 3. Calibration Signal
        cal_factor = float(calibration_factor) if calibration_factor is not None else 1.0
        if cal_factor > 1.05:
            pos_signals.append(f"Historical calibration uplift applied (+{round((cal_factor - 1.0) * 100)}%).")
        elif cal_factor < 0.95:
            neg_signals.append(f"Historical calibration discount applied (-{round((1.0 - cal_factor) * 100)}%).")

        # Base multiplier combining freshness penalty, timing score, and historical calibration
        base_multiplier = (1.0 - novelty_penalty) * timing_score * cal_factor
        adj_p50 = int(raw_p50 * base_multiplier)

        # Apply spread multiplier to bounds
        half_range = (raw_p75 - raw_p25) / 2.0 * spread_mult
        adj_p25 = max(500, int(adj_p50 - half_range))
        adj_p75 = max(adj_p25 + 1000, int(adj_p50 + half_range))

        confidence = 0.85
        if presenter_signature.is_new_presenter:
            confidence -= 0.15
        if novelty_result.repetition_risk == "HIGH":
            confidence -= 0.10

        narrative = (
            f"Expected {platform} views range between {adj_p25:,} and {adj_p75:,} (median ~{adj_p50:,}). "
            f"{presenter_signature.narrative_note} "
            f"{'Freshness penalty applied due to recent overlap.' if novelty_penalty > 0 else 'Creative angle is well differentiated.'}"
        )

        return PredictionForecast(
            platform=platform,
            p25_views=adj_p25,
            p50_views=adj_p50,
            p75_views=adj_p75,
            confidence_score=round(max(0.3, min(0.98, confidence)), 2),
            confidence_range_width=round(float(adj_p75 - adj_p25), 1),
            benchmark_own=own_bench,
            benchmark_competitor=comp_bench,
            novelty_penalty_pct=round(novelty_penalty * 100, 1),
            novelty_risk=novelty_result.repetition_risk,
            presenter_cluster_id=presenter_signature.cluster_id,
            presenter_uncertainty_factor=spread_mult,
            calibration_factor=cal_factor,
            key_positive_signals=pos_signals,
            key_negative_signals=neg_signals,
            narrative_summary=narrative
        )
