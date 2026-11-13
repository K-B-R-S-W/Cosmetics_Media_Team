"""
prediction/what_if.py — What-If Counterfactual Scenario Simulator
Master Spec v1 (§16, §19)
"""
from __future__ import annotations

import logging
from dataclasses import dataclass
from datetime import datetime
from typing import Any

from intelligence.presenter import PresenterSignature
from intelligence.similarity import NoveltyScoreResult
from prediction.retrieval import (
    ComparablePoolsResult,
    fetch_comparable_pools,
    normalize_platform,
)
from prediction.limits import MIN_SAMPLE
from prediction.scorer import PerformancePredictor, PredictionForecast
from prediction.timing import get_timing_fit

logger = logging.getLogger("prediction.what_if")


def _pool_is_enough(pools: ComparablePoolsResult | None) -> bool:
    if not pools:
        return False
    return (
        len(pools.own_post_views) >= MIN_SAMPLE
        or len(pools.competitor_post_views) >= MIN_SAMPLE
    )


@dataclass
class ScenarioOutcome:
    scenario_name: str
    scenario_type: str
    variable_changed: str
    old_val: Any
    new_val: Any
    p25_views: int
    p50_views: int
    p75_views: int
    delta_p50_pct: float
    delta_p50_views: int
    confidence_score: float
    narrative: str


class WhatIfSimulator:
    """Simulates performance impact across creative, talent, format, and timing counterfactuals."""

    def __init__(self, base_forecast: PredictionForecast, base_pools: ComparablePoolsResult):
        if base_pools is None:
            raise ValueError("base_pools (ComparablePoolsResult) is required for WhatIfSimulator.")
        if getattr(base_forecast, "status", "ok") == "insufficient_data":
            raise ValueError("What-If scenarios require a scoreable baseline; the real pool is insufficient.")
        self.base_forecast = base_forecast
        self.base_pools = base_pools

    def simulate_presenter_swap(
        self,
        new_presenter_signature: PresenterSignature,
        novelty_result: NoveltyScoreResult | None = None,
    ) -> ScenarioOutcome:
        active_novelty = novelty_result or NoveltyScoreResult(
            novelty_score=85.0 if self.base_forecast.novelty_risk == "LOW" else (50.0 if self.base_forecast.novelty_risk == "MODERATE" else 25.0),
            repetition_risk=self.base_forecast.novelty_risk,
        )

        sim_forecast = PerformancePredictor.predict_performance(
            platform=self.base_forecast.platform,
            own_post_views=self.base_pools.own_post_views,
            competitor_post_views=self.base_pools.competitor_post_views,
            novelty_result=active_novelty,
            presenter_signature=new_presenter_signature,
            timing_score=1.0,
            calibration_factor=getattr(self.base_forecast, "calibration_factor", 1.0),
            qc_passed=True,
        )

        delta_pct = round(((sim_forecast.p50_views - self.base_forecast.p50_views) / float(self.base_forecast.p50_views)) * 100.0, 1) if self.base_forecast.p50_views > 0 else 0.0
        delta_views = sim_forecast.p50_views - self.base_forecast.p50_views
        talent_name = new_presenter_signature.cluster_id or ("New Presenter" if new_presenter_signature.is_new_presenter else "Voiceover")

        return ScenarioOutcome(
            scenario_name=f"Swap Presenter to {talent_name}",
            scenario_type="presenter",
            variable_changed="presenter",
            old_val=self.base_forecast.presenter_cluster_id or "Current Talent",
            new_val=talent_name,
            p25_views=sim_forecast.p25_views,
            p50_views=sim_forecast.p50_views,
            p75_views=sim_forecast.p75_views,
            delta_p50_pct=delta_pct,
            delta_p50_views=delta_views,
            confidence_score=sim_forecast.confidence_score,
            narrative=(
                f"Swapping presenter shifts expected range to {sim_forecast.p25_views:,} - {sim_forecast.p75_views:,} views "
                f"({'+' if delta_pct >= 0 else ''}{delta_pct}% median views vs baseline)."
            ),
        )

    def simulate_hook_variant(
        self,
        target_novelty_risk: str = "LOW",
        target_novelty_score: float = 90.0,
        presenter_signature: PresenterSignature | None = None,
    ) -> ScenarioOutcome:
        active_presenter = presenter_signature or PresenterSignature(
            cluster_id=self.base_forecast.presenter_cluster_id,
            is_new_presenter=self.base_forecast.presenter_uncertainty_factor > 1.2,
            confidence_spread_multiplier=self.base_forecast.presenter_uncertainty_factor,
        )

        improved_novelty = NoveltyScoreResult(
            novelty_score=target_novelty_score,
            repetition_risk=target_novelty_risk,
        )

        sim_forecast = PerformancePredictor.predict_performance(
            platform=self.base_forecast.platform,
            own_post_views=self.base_pools.own_post_views,
            competitor_post_views=self.base_pools.competitor_post_views,
            novelty_result=improved_novelty,
            presenter_signature=active_presenter,
            timing_score=1.0,
            calibration_factor=getattr(self.base_forecast, "calibration_factor", 1.0),
            qc_passed=True,
        )

        delta_pct = round(((sim_forecast.p50_views - self.base_forecast.p50_views) / float(self.base_forecast.p50_views)) * 100.0, 1) if self.base_forecast.p50_views > 0 else 0.0
        delta_views = sim_forecast.p50_views - self.base_forecast.p50_views

        return ScenarioOutcome(
            scenario_name="Optimized Hook & Novelty Variant",
            scenario_type="hook",
            variable_changed="hook",
            old_val=self.base_forecast.novelty_risk,
            new_val=target_novelty_risk,
            p25_views=sim_forecast.p25_views,
            p50_views=sim_forecast.p50_views,
            p75_views=sim_forecast.p75_views,
            delta_p50_pct=delta_pct,
            delta_p50_views=delta_views,
            confidence_score=sim_forecast.confidence_score,
            narrative=(
                f"Fresh creative hook eliminates repetition risk, delivering {sim_forecast.p25_views:,} - {sim_forecast.p75_views:,} views "
                f"({'+' if delta_pct >= 0 else ''}{delta_pct}% median shift)."
            ),
        )

    def simulate_timing_shift(
        self,
        new_timing_score: float,
        new_target_datetime_str: str = "Peak Window",
        novelty_result: NoveltyScoreResult | None = None,
        presenter_signature: PresenterSignature | None = None,
    ) -> ScenarioOutcome:
        active_novelty = novelty_result or NoveltyScoreResult(
            novelty_score=85.0 if self.base_forecast.novelty_risk == "LOW" else 50.0,
            repetition_risk=self.base_forecast.novelty_risk,
        )
        active_presenter = presenter_signature or PresenterSignature(
            cluster_id=self.base_forecast.presenter_cluster_id,
            is_new_presenter=self.base_forecast.presenter_uncertainty_factor > 1.2,
            confidence_spread_multiplier=self.base_forecast.presenter_uncertainty_factor,
        )

        sim_forecast = PerformancePredictor.predict_performance(
            platform=self.base_forecast.platform,
            own_post_views=self.base_pools.own_post_views,
            competitor_post_views=self.base_pools.competitor_post_views,
            novelty_result=active_novelty,
            presenter_signature=active_presenter,
            timing_score=new_timing_score,
            calibration_factor=getattr(self.base_forecast, "calibration_factor", 1.0),
            qc_passed=True,
        )

        delta_pct = round(((sim_forecast.p50_views - self.base_forecast.p50_views) / float(self.base_forecast.p50_views)) * 100.0, 1) if self.base_forecast.p50_views > 0 else 0.0
        delta_views = sim_forecast.p50_views - self.base_forecast.p50_views

        return ScenarioOutcome(
            scenario_name=f"Shift Timing to {new_target_datetime_str}",
            scenario_type="timing",
            variable_changed="timing",
            old_val="Baseline Time",
            new_val=new_target_datetime_str,
            p25_views=sim_forecast.p25_views,
            p50_views=sim_forecast.p50_views,
            p75_views=sim_forecast.p75_views,
            delta_p50_pct=delta_pct,
            delta_p50_views=delta_views,
            confidence_score=sim_forecast.confidence_score,
            narrative=(
                f"Publishing during {new_target_datetime_str} adjusts distribution to {sim_forecast.p25_views:,} - {sim_forecast.p75_views:,} views "
                f"({'+' if delta_pct >= 0 else ''}{delta_pct}% median views)."
            ),
        )

    def simulate_platform_shift(
        self,
        new_platform: str,
        target_pools: ComparablePoolsResult,
        novelty_result: NoveltyScoreResult | None = None,
        presenter_signature: PresenterSignature | None = None,
        calibration_factor: float | None = None,
    ) -> ScenarioOutcome:
        if not target_pools or not isinstance(target_pools, ComparablePoolsResult):
            raise ValueError("target_pools (ComparablePoolsResult) is strictly required for platform shift simulation.")
        if not _pool_is_enough(target_pools):
            raise ValueError("Platform shift needs a real target pool of at least 10 posts.")

        norm_plat = normalize_platform(new_platform)
        active_novelty = novelty_result or NoveltyScoreResult(
            novelty_score=85.0 if self.base_forecast.novelty_risk == "LOW" else 50.0,
            repetition_risk=self.base_forecast.novelty_risk,
        )
        active_presenter = presenter_signature or PresenterSignature(
            cluster_id=self.base_forecast.presenter_cluster_id,
            is_new_presenter=self.base_forecast.presenter_uncertainty_factor > 1.2,
            confidence_spread_multiplier=self.base_forecast.presenter_uncertainty_factor,
        )

        cal_factor = calibration_factor if calibration_factor is not None else getattr(self.base_forecast, "calibration_factor", 1.0)

        sim_forecast = PerformancePredictor.predict_performance(
            platform=norm_plat,
            own_post_views=target_pools.own_post_views,
            competitor_post_views=target_pools.competitor_post_views,
            novelty_result=active_novelty,
            presenter_signature=active_presenter,
            timing_score=1.0,
            calibration_factor=cal_factor,
            qc_passed=True,
        )

        delta_pct = round(((sim_forecast.p50_views - self.base_forecast.p50_views) / float(self.base_forecast.p50_views)) * 100.0, 1) if self.base_forecast.p50_views > 0 else 0.0
        delta_views = sim_forecast.p50_views - self.base_forecast.p50_views

        return ScenarioOutcome(
            scenario_name=f"Deploy on {new_platform.title()}",
            scenario_type="platform",
            variable_changed="platform",
            old_val=self.base_forecast.platform,
            new_val=norm_plat,
            p25_views=sim_forecast.p25_views,
            p50_views=sim_forecast.p50_views,
            p75_views=sim_forecast.p75_views,
            delta_p50_pct=delta_pct,
            delta_p50_views=delta_views,
            confidence_score=sim_forecast.confidence_score,
            narrative=(
                f"Distributing across {new_platform.title()} benchmarks expected reach at {sim_forecast.p25_views:,} - {sim_forecast.p75_views:,} views "
                f"({'+' if delta_pct >= 0 else ''}{delta_pct}% vs current platform baseline)."
            ),
        )

    def simulate_format_shift(
        self,
        new_content_type: str,
        target_pools: ComparablePoolsResult,
        new_product_category: str | None = None,
        novelty_result: NoveltyScoreResult | None = None,
        presenter_signature: PresenterSignature | None = None,
        calibration_factor: float | None = None,
    ) -> ScenarioOutcome:
        if not target_pools or not isinstance(target_pools, ComparablePoolsResult):
            raise ValueError("target_pools (ComparablePoolsResult) is strictly required for format shift simulation.")
        if not _pool_is_enough(target_pools):
            raise ValueError("Format shift needs a real format pool of at least 10 posts.")

        c_type = str(new_content_type).strip().lower()
        active_novelty = novelty_result or NoveltyScoreResult(
            novelty_score=85.0 if self.base_forecast.novelty_risk == "LOW" else 50.0,
            repetition_risk=self.base_forecast.novelty_risk,
        )
        active_presenter = presenter_signature or PresenterSignature(
            cluster_id=self.base_forecast.presenter_cluster_id,
            is_new_presenter=self.base_forecast.presenter_uncertainty_factor > 1.2,
            confidence_spread_multiplier=self.base_forecast.presenter_uncertainty_factor,
        )

        cal_factor = calibration_factor if calibration_factor is not None else getattr(self.base_forecast, "calibration_factor", 1.0)

        sim_forecast = PerformancePredictor.predict_performance(
            platform=self.base_forecast.platform,
            own_post_views=target_pools.own_post_views,
            competitor_post_views=target_pools.competitor_post_views,
            novelty_result=active_novelty,
            presenter_signature=active_presenter,
            timing_score=1.0,
            calibration_factor=cal_factor,
            qc_passed=True,
        )

        delta_pct = round(((sim_forecast.p50_views - self.base_forecast.p50_views) / float(self.base_forecast.p50_views)) * 100.0, 1) if self.base_forecast.p50_views > 0 else 0.0
        delta_views = sim_forecast.p50_views - self.base_forecast.p50_views

        return ScenarioOutcome(
            scenario_name=f"Shift Format to {c_type.title()}",
            scenario_type="format",
            variable_changed="content_type",
            old_val="Current Format",
            new_val=c_type,
            p25_views=sim_forecast.p25_views,
            p50_views=sim_forecast.p50_views,
            p75_views=sim_forecast.p75_views,
            delta_p50_pct=delta_pct,
            delta_p50_views=delta_views,
            confidence_score=sim_forecast.confidence_score,
            narrative=(
                f"Shifting creative format to {c_type.title()} projects reach of {sim_forecast.p25_views:,} - {sim_forecast.p75_views:,} views "
                f"({'+' if delta_pct >= 0 else ''}{delta_pct}% median views)."
            ),
        )

    def generate_matrix_scenarios(
        self,
        talent_options: list[PresenterSignature] | None = None,
        peak_timing_score: float | None = None,
        alternative_platforms: dict[str, ComparablePoolsResult] | None = None,
        alternative_formats: dict[str, ComparablePoolsResult] | None = None,
    ) -> list[ScenarioOutcome]:
        scenarios: list[ScenarioOutcome] = []

        # 1. Presenter Alternatives
        if talent_options:
            for talent in talent_options[:2]:
                if talent.cluster_id != self.base_forecast.presenter_cluster_id:
                    scenarios.append(self.simulate_presenter_swap(talent))

        # 2. Hook & Novelty Variant
        if self.base_forecast.novelty_risk != "LOW":
            scenarios.append(self.simulate_hook_variant(target_novelty_risk="LOW", target_novelty_score=90.0))

        # 3. Peak Timing Window: only a caller-supplied measured score.
        if peak_timing_score is not None and peak_timing_score != 1.0:
            scenarios.append(self.simulate_timing_shift(new_timing_score=peak_timing_score, new_target_datetime_str="Measured time bucket"))

        # 4. Alternative Platform Benchmarks
        if alternative_platforms:
            for plat_name, pools in alternative_platforms.items():
                if normalize_platform(plat_name) != normalize_platform(self.base_forecast.platform) and _pool_is_enough(pools):
                    scenarios.append(self.simulate_platform_shift(plat_name, target_pools=pools))

        # 5. Alternative Formats
        if alternative_formats:
            for fmt_name, pools in alternative_formats.items():
                if _pool_is_enough(pools):
                    scenarios.append(self.simulate_format_shift(fmt_name, target_pools=pools))

        return scenarios


def create_preproduction_baseline(
    platform: str = "instagram",
    content_type: str = "product",
    product_category: str = "general",
    presenter_signature: PresenterSignature | None = None,
    target_datetime: datetime | None = None,
    repetition_risk: str = "LOW",
    novelty_score: float = 85.0,
    db: Any = None,
) -> tuple[PredictionForecast, ComparablePoolsResult]:
    """
    Constructs a baseline forecast for pre-production planning without an existing video.
    """
    norm_plat = normalize_platform(platform)
    pools = fetch_comparable_pools(
        platform=norm_plat,
        content_type=content_type,
        product_category=product_category,
        db=db,
    )

    timing_score = 1.0
    try:
        t_fit = get_timing_fit(platform=norm_plat, content_type=content_type, posting_time=target_datetime)
        pct = t_fit.get("percentile_vs_other_buckets")
        if pct is not None:
            timing_score = 0.9 + (float(pct) / 100.0) * 0.2
    except Exception as e:
        logger.warning("Timing fit calculation failed in create_preproduction_baseline: %s", e)

    active_presenter = presenter_signature or PresenterSignature(
        cluster_id="talent_001",
        is_new_presenter=False,
        confidence_spread_multiplier=0.80,
    )

    novelty_result = NoveltyScoreResult(
        novelty_score=novelty_score,
        repetition_risk=repetition_risk,
    )

    forecast = PerformancePredictor.predict_performance(
        platform=norm_plat,
        own_post_views=pools.own_post_views,
        competitor_post_views=pools.competitor_post_views,
        novelty_result=novelty_result,
        presenter_signature=active_presenter,
        timing_score=timing_score,
        qc_passed=True,
        product_category=product_category,
    )

    return forecast, pools


def run_preproduction_simulation(
    platform: str = "instagram",
    content_type: str = "product",
    product_category: str = "general",
    presenter_signature: PresenterSignature | None = None,
    target_datetime: datetime | None = None,
    repetition_risk: str = "LOW",
    novelty_score: float = 85.0,
    alternative_presenters: list[PresenterSignature] | None = None,
    db: Any = None,
) -> dict[str, Any]:
    """
    Runs full pre-production planning simulation, returning baseline forecast and counterfactual scenarios.
    """
    forecast, pools = create_preproduction_baseline(
        platform=platform,
        content_type=content_type,
        product_category=product_category,
        presenter_signature=presenter_signature,
        target_datetime=target_datetime,
        repetition_risk=repetition_risk,
        novelty_score=novelty_score,
        db=db,
    )

    if getattr(forecast, "status", "ok") == "insufficient_data":
        return {
            "baseline": {
                "platform": forecast.platform,
                "status": "insufficient_data",
                "reason": forecast.reason,
                "p25": None,
                "p50": None,
                "p75": None,
                "confidence": None,
                "benchmark_own": forecast.benchmark_own,
                "benchmark_competitor": forecast.benchmark_competitor,
                "novelty_risk": forecast.novelty_risk,
                "narrative": forecast.reason,
                "own_match_tier": pools.own_match_tier,
                "competitor_match_tier": pools.competitor_match_tier,
            },
            "scenarios": [],
        }

    simulator = WhatIfSimulator(base_forecast=forecast, base_pools=pools)

    # Prepare alternative platform pools
    alt_platforms = {}
    for alt_p in ["tiktok", "instagram", "youtube"]:
        if normalize_platform(alt_p) != normalize_platform(platform):
            alt_pools = fetch_comparable_pools(platform=alt_p, content_type=content_type, product_category=product_category, db=db)
            alt_platforms[alt_p] = alt_pools

    # Prepare alternative format pools
    alt_formats = {}
    for alt_f in ["tutorial", "ugc_review", "transformation"]:
        if alt_f != content_type:
            alt_f_pools = fetch_comparable_pools(platform=platform, content_type=alt_f, product_category=product_category, db=db)
            alt_formats[alt_f] = alt_f_pools

    scenarios = simulator.generate_matrix_scenarios(
        talent_options=alternative_presenters,
        peak_timing_score=None,
        alternative_platforms=alt_platforms,
        alternative_formats=alt_formats,
    )

    return {
        "baseline": {
            "platform": forecast.platform,
            "status": "ok",
            "reason": None,
            "p25": forecast.p25_views,
            "p50": forecast.p50_views,
            "p75": forecast.p75_views,
            "confidence": forecast.confidence_score,
            "benchmark_own": forecast.benchmark_own,
            "benchmark_competitor": forecast.benchmark_competitor,
            "novelty_risk": forecast.novelty_risk,
            "narrative": forecast.narrative_summary,
            "own_match_tier": pools.own_match_tier,
            "competitor_match_tier": pools.competitor_match_tier,
        },
        "scenarios": [
            {
                "scenario_name": s.scenario_name,
                "scenario_type": s.scenario_type,
                "variable_changed": s.variable_changed,
                "old_val": str(s.old_val),
                "new_val": str(s.new_val),
                "p25": s.p25_views,
                "p50": s.p50_views,
                "p75": s.p75_views,
                "delta_p50_pct": s.delta_p50_pct,
                "delta_p50_views": s.delta_p50_views,
                "confidence_score": s.confidence_score,
                "narrative": s.narrative,
            }
            for s in scenarios
        ],
    }
