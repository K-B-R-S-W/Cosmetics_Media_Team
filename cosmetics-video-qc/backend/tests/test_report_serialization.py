from datetime import datetime, timezone
from pathlib import Path

import pytest

from intelligence.presenter import PresenterSignature
from intelligence.similarity import NoveltyScoreResult
from worker.runner import to_json_safe


def test_full_report_artifacts_are_strictly_json_safe():
    data = {
        "artifacts": {
            "intelligence": {
                "novelty_result": NoveltyScoreResult(novelty_score=90.0, repetition_risk="LOW"),
                "presenter_signature": PresenterSignature(cluster_id="cluster-1", is_new_presenter=False),
                "generated_at": datetime(2026, 9, 28, tzinfo=timezone.utc),
                "frame_path": Path("frames/example.jpg"),
                "tags": {"skin", "beauty"},
            }
        }
    }
    output = to_json_safe(data)
    intelligence = output["artifacts"]["intelligence"]
    assert intelligence["novelty_result"]["novelty_score"] == 90.0
    assert intelligence["presenter_signature"]["cluster_id"] == "cluster-1"
    assert intelligence["generated_at"] == "2026-09-28T00:00:00+00:00"
    assert intelligence["frame_path"] == "frames/example.jpg"
    assert sorted(intelligence["tags"]) == ["beauty", "skin"]


def test_report_serialization_rejects_unknown_objects_instead_of_stringifying_them():
    with pytest.raises(TypeError, match="Unsupported report value type"):
        to_json_safe({"unsafe": object()})
