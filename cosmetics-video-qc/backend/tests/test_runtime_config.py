import pytest

from worker.runtime_config import RuntimeConfig


def test_runtime_config_defaults_obey_reclaim_invariant(monkeypatch):
    for name in (
        "WORKER_JOB_HARD_TIMEOUT_SEC", "WORKER_SCRAPER_HARD_TIMEOUT_SEC",
        "WORKER_RECLAIM_AFTER_SEC", "WORKER_RECLAIM_SAFETY_MARGIN_SEC",
        "VIDEO_JOB_TIMEOUT_SEC", "SCRAPER_TIMEOUT_SEC", "JOB_STALE_AFTER_SEC",
    ):
        monkeypatch.delenv(name, raising=False)
    config = RuntimeConfig.from_env()
    assert config.reclaim_after_sec >= config.job_hard_timeout_sec + config.reclaim_safety_margin_sec


def test_runtime_config_rejects_unsafe_reclaim(monkeypatch):
    monkeypatch.setenv("WORKER_JOB_HARD_TIMEOUT_SEC", "100")
    monkeypatch.setenv("WORKER_RECLAIM_AFTER_SEC", "110")
    monkeypatch.setenv("WORKER_RECLAIM_SAFETY_MARGIN_SEC", "20")
    with pytest.raises(RuntimeError, match="must be at least"):
        RuntimeConfig.from_env()
