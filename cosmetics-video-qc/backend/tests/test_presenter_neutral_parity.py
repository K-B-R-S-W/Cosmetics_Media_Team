"""Face++ removal must not move a single prediction or calibration number.

Face identification came from the Face++ Cloud API. Removing the provider leaves
``PresenterSignature`` as a value object, and the pipeline has always run in this
deployment with the provider UNCONFIGURED — so every video already received

    cluster_id=None, is_new_presenter=False, sample_size=0,
    confidence_spread_multiplier=1.0,
    narrative_note="No on-camera presenter detected or face recognition unconfigured."

These tests pin that the current code reproduces that answer exactly, and that
``prediction/scorer.py`` and ``prediction/calibration.py`` therefore emit the same
output for a video with no face provider. No network, no database.

What would break the contract, and is asserted against here:
* injecting a "New presenter" signal (``is_new_presenter=True``), which would widen
  the range to 1.45x, drop confidence by 0.15 and move a calibration row from
  "Established Talent" to "New Talent";
* injecting an "Established presenter" signal (a non-None ``cluster_id``), which
  would add a positive signal and a different narrative sentence.
"""

from __future__ import annotations

from intelligence.presenter import (
    NO_PRESENTER_NOTE,
    PresenterSignature,
    no_presenter_signature,
)
from intelligence.similarity import NoveltyScoreResult
from prediction.retrieval import ComparablePoolsResult
from prediction.scorer import PerformancePredictor
from prediction.what_if import WhatIfSimulator

# The exact signature the old unconfigured Face++ path returned. Written out here as
# a literal so a future edit to presenter.py cannot quietly redefine "unchanged".
LEGACY_UNCONFIGURED = PresenterSignature(
    cluster_id=None,
    is_new_presenter=False,
    sample_size=0,
    confidence_spread_multiplier=1.0,
    narrative_note="No on-camera presenter detected or face recognition unconfigured.",
)

POOL = [10_000, 20_000, 30_000, 40_000, 50_000, 60_000, 70_000, 80_000, 90_000, 100_000]


def _novelty(risk: str = "LOW") -> NoveltyScoreResult:
    return NoveltyScoreResult(novelty_score=88.0, repetition_risk=risk)


def _forecast(signature: PresenterSignature, novelty: NoveltyScoreResult | None = None):
    return PerformancePredictor.predict_performance(
        platform="tiktok",
        own_post_views=list(POOL),
        competitor_post_views=[],
        novelty_result=novelty or _novelty(),
        presenter_signature=signature,
        timing_score=1.0,
        calibration_factor=1.0,
        qc_passed=True,
        product_category="skincare",
    )


def test_the_neutral_signature_matches_the_legacy_unconfigured_signature_field_for_field():
    current = no_presenter_signature()
    assert current.cluster_id == LEGACY_UNCONFIGURED.cluster_id is None
    assert current.is_new_presenter == LEGACY_UNCONFIGURED.is_new_presenter is False
    assert current.sample_size == LEGACY_UNCONFIGURED.sample_size == 0
    assert current.avg_views == LEGACY_UNCONFIGURED.avg_views == 0
    assert current.median_views == LEGACY_UNCONFIGURED.median_views == 0
    assert current.avg_engagement == LEGACY_UNCONFIGURED.avg_engagement == 0.0
    assert current.confidence_spread_multiplier == LEGACY_UNCONFIGURED.confidence_spread_multiplier == 1.0
    assert current.narrative_note == LEGACY_UNCONFIGURED.narrative_note == NO_PRESENTER_NOTE


def test_the_forecast_is_identical_to_the_legacy_unconfigured_forecast():
    current = _forecast(no_presenter_signature())
    legacy = _forecast(LEGACY_UNCONFIGURED)

    # The numbers a person reads.
    assert current.p25_views == legacy.p25_views
    assert current.p50_views == legacy.p50_views
    assert current.p75_views == legacy.p75_views
    assert current.confidence_score == legacy.confidence_score
    assert current.confidence_range_width == legacy.confidence_range_width
    assert current.presenter_cluster_id == legacy.presenter_cluster_id is None
    assert current.presenter_uncertainty_factor == legacy.presenter_uncertainty_factor == 1.0
    assert current.status == legacy.status == "ok"

    # And the signals/narrative, which is where a new-provider signal would surface.
    assert current.key_positive_signals == legacy.key_positive_signals
    assert current.key_negative_signals == legacy.key_negative_signals
    assert current.narrative_summary == legacy.narrative_summary


def test_no_face_provider_keeps_the_existing_presenter_signal_verbatim():
    """The scorer's presenter signal is EXACTLY the legacy one, "(None)" included.

    This is pre-existing behaviour, not a new choice: with Face++ unconfigured the
    signature was always ``is_new_presenter=False, cluster_id=None``, so the scorer
    has always emitted ``Established presenter (None) with proven audience
    retention.``. Removing the provider must not "improve" that sentence, because
    changing it would change the prediction narrative the owner has seen.
    """
    forecast = _forecast(no_presenter_signature())
    joined = " ".join(forecast.key_positive_signals + forecast.key_negative_signals)

    assert "New presenter" not in joined
    assert "Established presenter (None) with proven audience retention." in joined

    # Identical text to the legacy signature: no reclassification, no rewrite.
    legacy = _forecast(LEGACY_UNCONFIGURED)
    assert forecast.key_positive_signals == legacy.key_positive_signals
    assert forecast.key_negative_signals == legacy.key_negative_signals


def test_removing_facepp_does_not_switch_the_range_to_the_wide_band_or_drop_confidence():
    """The two numeric effects a stray is_new_presenter=True would cause."""
    current = _forecast(no_presenter_signature())
    wrong = _forecast(
        PresenterSignature(cluster_id=None, is_new_presenter=True, confidence_spread_multiplier=1.45)
    )

    assert current.presenter_uncertainty_factor == 1.0
    assert wrong.presenter_uncertainty_factor == 1.45
    # Pin the difference so the guard is not vacuous.
    assert (wrong.p75_views - wrong.p25_views) > (current.p75_views - current.p25_views)
    assert wrong.confidence_score < current.confidence_score


def test_calibration_groups_a_neutral_signature_as_established_talent():
    """calibration.py groups on ``is_new_presenter``; that must not move.

    The grouping predicate is reproduced exactly as calibration reads it
    (``is_new = bool(run.get("is_new_presenter"))``), because the stored column is
    written from this signature. Neutral => "Established Talent".
    """
    run = {"is_new_presenter": no_presenter_signature().is_new_presenter}
    tier = "New Talent" if bool(run.get("is_new_presenter")) else "Established Talent"
    assert tier == "Established Talent"
    # And the legacy signature lands in the same bucket, i.e. no reclassification.
    legacy_run = {"is_new_presenter": LEGACY_UNCONFIGURED.is_new_presenter}
    assert ("New Talent" if bool(legacy_run.get("is_new_presenter")) else "Established Talent") == tier


def test_what_if_defaults_stay_on_the_neutral_presenter():
    """what_if derives its default signature from the forecast, not from a provider.

    With a neutral baseline the derived signature is still
    ``is_new_presenter=False`` (uncertainty 1.0 is not > 1.2), so a timing scenario
    cannot be reported as a new-talent swap.
    """
    forecast = _forecast(no_presenter_signature())
    pools = ComparablePoolsResult(
        own_post_views=list(POOL),
        competitor_post_views=[],
        own_match_tier="exact",
        competitor_match_tier="no_data",
    )
    simulator = WhatIfSimulator(forecast, pools)
    scenario = simulator.simulate_timing_shift(new_timing_score=1.1)

    assert forecast.presenter_cluster_id is None
    assert forecast.presenter_uncertainty_factor == 1.0
    assert scenario is not None
    # The derived presenter must not be relabelled as new talent: what_if only says
    # "New Presenter" when the signature's flag is set, and it is not.
    assert "New Presenter" not in scenario.scenario_name
