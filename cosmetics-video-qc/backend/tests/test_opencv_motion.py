"""
tests/test_opencv_motion.py — Verification of Motion Intervals and Consensus Judge
Master Spec v1 (§8)
"""
from preprocessor.consensus_judge import ConsensusJudge


def test_consensus_judge_direct_agreement():
    # When OpenCV and Gemini agree, returns immediately with agreement type and 0 extra calls
    verdict = ConsensusJudge.adjudicate(
        category="focus",
        deterministic_label="sharp",
        deterministic_metric=82.5,
        threshold=50.0,
        semantic_label="sharp",
        semantic_reasoning="Subject and background crisp and clear."
    )
    assert verdict.adjudication_type == "agreement"
    assert verdict.final_label == "sharp"
    assert verdict.is_defect is False


def test_consensus_judge_invokes_judge_on_disagreement():
    mock_judge_called = False

    def mock_judge(payload):
        nonlocal mock_judge_called
        mock_judge_called = True
        return {
            "decision": "intentional_softness",
            "confidence": 0.90,
            "reasoning": "Dreamy beauty glow aesthetic, not a camera defect.",
            "is_defect": False
        }

    verdict = ConsensusJudge.adjudicate(
        category="focus",
        deterministic_label="soft_focus",
        deterministic_metric=38.0,  # Below 50 threshold
        threshold=50.0,
        semantic_label="intentional_bokeh",
        semantic_reasoning="Stylistic soft lighting on model's face.",
        judge_call_fn=mock_judge
    )

    assert mock_judge_called is True
    assert verdict.adjudication_type == "judge_adjudicated"
    assert verdict.final_label == "intentional_softness"
    assert verdict.is_defect is False
