"""RUN 2 / W8: per-job optional QC checks.

Two gatekeepers read the thresholds file (``run_qc_checks`` and
``issue_gate.registered_checks``). Before this, a job could not enable a check
without enabling it globally, and a per-job issue would be dropped by the gate or
lost on a later re-validation. These tests pin the allow-list, the intersection
rule, and the saved snapshot that keeps history stable.
"""

from __future__ import annotations

import copy

import pytest

from preprocessor.issue_gate import approved_issues, registered_checks
from preprocessor.qc_checks import (
    OPTIONAL_CHECKS,
    optional_check_snapshot,
    resolve_job_config,
)

BASE = {
    "checks": {
        "true_peak_headroom": {"enabled": False, "severity": "RECOMMENDED", "thresholds": {"max_dbtp": 1.0}},
        "duration_limit": {"enabled": False, "severity": "MUST_FIX", "thresholds": {"limits": None}},
        "resolution": {"enabled": True, "severity": "MUST_FIX", "thresholds": {}},
        "hard_clipping": {"enabled": True, "severity": "MUST_FIX", "thresholds": {}},
    }
}


def test_the_allow_list_is_exactly_the_two_certified_checks():
    assert OPTIONAL_CHECKS == ("true_peak_headroom", "duration_limit")


def test_no_selection_leaves_every_global_setting_alone():
    config = resolve_job_config(None, BASE)
    assert config["checks"]["true_peak_headroom"]["enabled"] is False
    assert config["checks"]["duration_limit"]["enabled"] is False
    assert config["checks"]["resolution"]["enabled"] is True


def test_a_selection_enables_only_what_it_names():
    config = resolve_job_config(["true_peak_headroom"], BASE)
    assert config["checks"]["true_peak_headroom"]["enabled"] is True
    assert config["checks"]["duration_limit"]["enabled"] is False


def test_a_selection_can_enable_both():
    config = resolve_job_config(["true_peak_headroom", "duration_limit"], BASE)
    assert config["checks"]["true_peak_headroom"]["enabled"] is True
    assert config["checks"]["duration_limit"]["enabled"] is True


@pytest.mark.parametrize("bogus", ["resolution", "hard_clipping", "no_such_check", "", None, 42])
def test_an_id_outside_the_allow_list_can_never_be_enabled(bogus):
    config = resolve_job_config([bogus], BASE)
    for optional in OPTIONAL_CHECKS:
        assert config["checks"][optional]["enabled"] is False, "an unknown id enabled a check"
    # A globally enabled check stays enabled: the selection cannot disable safety.
    assert config["checks"]["resolution"]["enabled"] is True


def test_an_explicit_selection_does_not_mutate_the_caller():
    base = copy.deepcopy(BASE)
    resolve_job_config(["duration_limit"], base)
    assert base == BASE, "resolve_job_config must not mutate its input"


def test_the_snapshot_records_the_state_the_job_ran_with():
    config = resolve_job_config(["duration_limit"], BASE)
    assert optional_check_snapshot(config) == {
        "true_peak_headroom": False,
        "duration_limit": True,
    }
    assert optional_check_snapshot(BASE) == {
        "true_peak_headroom": False,
        "duration_limit": False,
    }


def test_the_gate_and_the_runner_agree_on_the_same_config():
    config = resolve_job_config(["true_peak_headroom"], BASE)
    assert set(registered_checks(config)) == {"true_peak_headroom", "resolution", "hard_clipping"}
    assert "duration_limit" not in registered_checks(config)


def test_history_keeps_a_per_job_issue_after_the_global_flag_is_off(monkeypatch):
    # The saved report was produced with duration_limit on for that job.
    finding = {
        "source": "qc_check",
        "check_id": "duration_limit",
        "severity": "MUST_FIX",
        "title": "Too long",
        "description": "61 s",
        "evidence": {"status": "measured", "values": {"duration_sec": 61, "limit_sec": 60}},
    }
    artifacts = {"findings": {"items": [finding]}, "optional_checks": {"duration_limit": True}}

    # Today's global file has it off; the snapshot must win for old issues.
    monkeypatch.setattr("preprocessor.issue_gate.load_thresholds", lambda: copy.deepcopy(BASE))
    assert len(approved_issues(artifacts)) == 1, "a per-job issue must survive re-validation"


def test_a_report_without_a_snapshot_keeps_the_old_behaviour(monkeypatch):
    finding = {
        "source": "qc_check",
        "check_id": "duration_limit",
        "severity": "MUST_FIX",
        "title": "Too long",
        "description": "61 s",
        "evidence": {"status": "measured", "values": {"duration_sec": 61}},
    }
    artifacts = {"findings": {"items": [finding]}}
    monkeypatch.setattr("preprocessor.issue_gate.load_thresholds", lambda: copy.deepcopy(BASE))
    assert approved_issues(artifacts) == [], "no snapshot means the global file decides"


def test_an_ai_finding_still_never_enters_issues():
    artifacts = {
        "findings": {"items": [{
            "source": "visual_review",
            "check_id": "true_peak_headroom",
            "title": "AI says something",
            "evidence": {"status": "measured", "values": {"x": 1}},
        }]},
        "optional_checks": {"true_peak_headroom": True},
    }
    assert approved_issues(artifacts) == []
