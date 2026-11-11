"""P35: the weekly ingest must not call any AI model."""

from unittest.mock import MagicMock, patch

from competitors import ingest_competitor as ing


def test_ingest_all_never_calls_an_ai_model():
    targets = [{"platform": "instagram", "handle": "https://instagram.com/x", "name": "X", "is_own": False}]
    with patch.object(ing, "_active_targets", return_value=targets), \
         patch.object(ing, "get_db", return_value=MagicMock()), \
         patch.object(ing, "ingest_competitor", return_value={"added": 0, "skipped": False, "run_id": "r", "skipped_items": 0}), \
         patch("agents.base.call_gemini", side_effect=AssertionError("AI call in ingest")) as gemini, \
         patch("agents.competitor.generate_competitor_analysis", side_effect=AssertionError("AI analysis in ingest")) as analysis:
        ing.ingest_all_active_competitors(n=10, force=True)

    gemini.assert_not_called()
    analysis.assert_not_called()
