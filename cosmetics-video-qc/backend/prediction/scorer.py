"""
prediction/scorer.py — real-data-only weighted percentile predictor.

The scorer never substitutes a built-in view list and never applies a view floor.
When the selected real pool is below MIN_SAMPLE it returns
``status="insufficient_data"`` with a reason and no p25/p50/p75/confidence.
"""
from __future__ import annotations

import logging
from dataclasses import dataclass, field

from intelligence.presenter import PresenterSignature
from intelligence.similarity import NoveltyScoreResult
from prediction.limits import MIN_SAMPLE

logger = logging.getLogger("prediction.scorer")


def percentile(data: list[int | float], p: float) -> int:
    if not data:
        return 0
    s_data = sorted(data)
    idx = (len(s_data) - 1) * p / 100.0
    lo, hi = int(idx), min(int(idx) + 1, len(s_data) - 1)
    return int(s_data[lo] + (s_data[hi] - s_data[lo]) * (idx - lo))


def _positive_views(values: list[int] | list[float] | None) -> list[int]:
    return [int(value) for value in (values or []) if value is not None and float(value) > 0]


@dataclass
class PredictionForecast:
    platform: str
    p25_views: int | None
    p50_views: int | None
    p75_views: int | None
    confidence_score: float | None
    confidence_range_width: float | None
    benchmark_own: int | None
    benchmark_competitor: int | None
    novelty_penalty_pct: float
    novelty_risk: str
    presenter_cluster_id: str | None
    presenter_uncertainty_factor: float
    calibration_factor: float = 1.0
    key_positive_signals: list[str] = field(default_factory=list)
    key_negative_signals: list[str] = field(default_factory=list)
    narrative_summary: str = ""
    status: str = "ok"
    reason: str | None = None
    selected_pool: str | None = None
    selected_pool_size: int = 0
    own_pool_size: int = 0
    competitor_pool_size: int = 0
    min_sample: int = MIN_SAMPLE


class PerformancePredictor:
    """Predicts performance ranges from real comparable pools only."""

    @staticmethod
    def predict_performance(
        platform: str,
        own_post_views: list[int],
        competitor_post_views: list[int],
        novelty_result: NoveltyScoreResult,
        presenter_signature: PresenterSignature,
        timing_score: float = 1.0,
        calibration_factor: float = 1.0,
        qc_passed: bool = True,
        product_category: str = "general",
    ) -> PredictionForecast:
        if not qc_passed:
            raise ValueError("Prediction cannot be calculated while QC has unresolved Must-Fix issues.")

        if novelty_result is None or presenter_signature is None:
            raise ValueError("Prediction requires both novelty_result and presenter_signature. Cannot omit.")

        own = _positive_views(own_post_views)
        competitor = _positive_views(competitor_post_views)
        if len(own) >= MIN_SAMPLE:
            pool = own
            selected_pool = "own"
        elif len(competitor) >= MIN_SAMPLE:
            pool = competitor
            selected_pool = "competitor"
        else:
            found = max(len(own), len(competitor))
            reason = (
                f"Not enough data to forecast: found {found} of {MIN_SAMPLE} needed "
                f"{platform} {product_category} posts "
                f"(own {len(own)}, competitor {len(competitor)})."
            )
            return PredictionForecast(
                platform=platform,
                p25_views=None,
                p50_views=None,
                p75_views=None,
                confidence_score=None,
                confidence_range_width=None,
                benchmark_own=percentile(own, 50) if own else None,
                benchmark_competitor=percentile(competitor, 50) if competitor else None,
                novelty_penalty_pct=0.0,
                novelty_risk=getattr(novelty_result, "repetition_risk", "UNKNOWN"),
                presenter_cluster_id=getattr(presenter_signature, "cluster_id", None),
                presenter_uncertainty_factor=float(getattr(presenter_signature, "confidence_spread_multiplier", 1.0) or 1.0),
                calibration_factor=float(calibration_factor) if calibration_factor is not None else 1.0,
                key_positive_signals=[],
                key_negative_signals=[],
                narrative_summary=reason,
                status="insufficient_data",
                reason=reason,
                selected_pool=None,
                selected_pool_size=0,
                own_pool_size=len(own),
                competitor_pool_size=len(competitor),
                min_sample=MIN_SAMPLE,
            )

        raw_p25 = percentile(pool, 25)
        raw_p50 = percentile(pool, 50)
        raw_p75 = percentile(pool, 75)

        own_bench = percentile(own, 50) if own else None
        comp_bench = percentile(competitor, 50) if competitor else None

        novelty_penalty = 0.0
        pos_signals = []
        neg_signals = []

        if novelty_result.repetition_risk == "HIGH":
            novelty_penalty = 0.22
            neg_signals.append(f"High repetition risk (novelty score {novelty_result.novelty_score:.0f}/100) - similar to recent post.")
        elif novelty_result.repetition_risk == "MODERATE":
            novelty_penalty = 0.10
            neg_signals.append("Moderate repetition risk - product/format overlap with recent posts.")
        else:
            pos_signals.append(f"Fresh creative angle (novelty score {novelty_result.novelty_score:.0f}/100).")

        spread_mult = presenter_signature.confidence_spread_multiplier
        if presenter_signature.is_new_presenter:
            neg_signals.append("New presenter without historical baseline expands prediction uncertainty.")
        else:
            pos_signals.append(f"Established presenter ({presenter_signature.cluster_id}) with proven audience retention.")

        cal_factor = float(calibration_factor) if calibration_factor is not None else 1.0
        if cal_factor > 1.05:
            pos_signals.append(f"Historical calibration uplift applied (+{round((cal_factor - 1.0) * 100)}%).")
        elif cal_factor < 0.95:
            neg_signals.append(f"Historical calibration discount applied (-{round((1.0 - cal_factor) * 100)}%).")

        base_multiplier = (1.0 - novelty_penalty) * timing_score * cal_factor
        adj_p50 = int(raw_p50 * base_multiplier)
        # Real range only: no 500 floor and no +1000 minimum width.
        adj_p25 = max(0, int((raw_p50 - (raw_p50 - raw_p25) * spread_mult) * base_multiplier))
        adj_p75 = max(adj_p50, int((raw_p50 + (raw_p75 - raw_p50) * spread_mult) * base_multiplier))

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
            narrative_summary=narrative,
            status="ok",
            reason=None,
            selected_pool=selected_pool,
            selected_pool_size=len(pool),
            own_pool_size=len(own),
            competitor_pool_size=len(competitor),
            min_sample=MIN_SAMPLE,
        )
