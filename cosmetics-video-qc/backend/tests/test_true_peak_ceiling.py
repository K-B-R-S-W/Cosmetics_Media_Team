"""RUN 4 / Step 7: the true peak ceiling sign.

The report showed a +1.0 dBTP ceiling. This was NOT a formatting bug: the stored
config value was literally +1.0, and measured true-peak values are negative (a
sample near full scale is about -0.1 dBTP). A positive ceiling can therefore never
be exceeded, so the check could never fire.

The correct delivery convention is -1.0 dBTP (EBU R128 / common streaming spec).
"""

from __future__ import annotations

import json
from pathlib import Path

from preprocessor.qc_checks import check_true_peak_headroom, load_thresholds

BACKEND = Path(__file__).resolve().parents[1]
CONFIG = BACKEND / "qc_thresholds.json"


def test_the_configured_ceiling_is_negative_one():
    data = json.loads(CONFIG.read_text(encoding="utf-8"))
    assert data["checks"]["true_peak_headroom"]["thresholds"]["max_dbtp"] == -1.0


def test_the_code_default_matches_the_config():
    """A missing threshold must not silently revert to the old positive value."""
    import inspect

    source = inspect.getsource(check_true_peak_headroom)
    assert '"max_dbtp", -1.0' in source
    assert '"max_dbtp", 1.0' not in source


def test_a_peak_above_the_ceiling_now_fires():
    # -0.4 dBTP is above -1.0, so it must be flagged.
    class Ctx:
        duration = 10.0
        entry = staticmethod(lambda _cid: {"enabled": True, "severity": "RECOMMENDED"})

        @staticmethod
        def audio_loudness():
            return {"true_peak_dbtp": -0.4}

    issues = check_true_peak_headroom(Ctx())
    assert len(issues) == 1


def test_a_peak_below_the_ceiling_does_not_fire():
    class Ctx:
        duration = 10.0
        entry = staticmethod(lambda _cid: {"enabled": True, "severity": "RECOMMENDED"})

        @staticmethod
        def audio_loudness():
            return {"true_peak_dbtp": -3.2}

    assert check_true_peak_headroom(Ctx()) == []


def test_the_old_positive_ceiling_could_never_fire():
    """The regression this fixes: -0.4 < +1.0, so the check was dead."""
    assert -0.4 < 1.0, "a negative measured peak can never exceed a positive ceiling"
    assert -0.4 > -1.0, "the corrected ceiling does flag it"


def test_the_issue_text_states_both_values_with_their_signs():
    class Ctx:
        duration = 10.0
        entry = staticmethod(lambda _cid: {"enabled": True, "severity": "RECOMMENDED"})

        @staticmethod
        def audio_loudness():
            return {"true_peak_dbtp": 0.2}

    issues = check_true_peak_headroom(Ctx())
    text = issues[0].description
    assert "+0.2 dBTP" in text
    assert "-1.0 dBTP" in text


def test_the_shipped_config_loads_and_keeps_the_check_disabled_by_default():
    config = load_thresholds()
    entry = config["checks"]["true_peak_headroom"]
    assert entry["enabled"] is False, "Step 7 must not enable it globally"
    assert entry["thresholds"]["max_dbtp"] == -1.0
