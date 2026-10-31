from scripts.check_health_payload import is_expected_health
from pathlib import Path


def payload(**updates):
    value = {
        "version": 1, "status": "ok", "reason": "ready", "worker": "online",
        "deployPaused": False, "heartbeatFreshness": "fresh", "timestamp": "2026-09-28T00:00:00Z",
    }
    value.update(updates)
    return value


def test_deploy_rejects_http_200_payload_that_is_not_semantically_ready():
    assert is_expected_health(payload(), "ready")
    assert not is_expected_health(payload(worker="offline"), "ready")
    assert not is_expected_health(payload(status="error"), "ready")
    assert not is_expected_health("not-json-object", "ready")


def test_deploy_accepts_paused_online_only_before_resume():
    paused = payload(status="degraded", reason="deployment_paused", deployPaused=True)
    assert is_expected_health(paused, "paused")
    assert not is_expected_health(paused, "ready")


def test_deploy_requires_lock_provenance_and_approved_git_ref():
    root = Path(__file__).resolve().parents[2]
    script = (root / "deploy.sh").read_text(encoding="utf-8")
    lock_header = (root / "backend" / "requirements.lock").read_text(encoding="utf-8").splitlines()[0]
    assert lock_header == "# LOCK-PROVENANCE: ubuntu-24.04 python-3.11"
    assert "git merge-base --is-ancestor" in script
    assert "DEPLOY_APPROVED_REF:-origin/main" in script
