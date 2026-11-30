import subprocess
import sys
from pathlib import Path

BACKEND = Path(__file__).resolve().parents[1]
HELPER = Path(__file__).with_name("fake_queue_worker.py")


def run_helper(*args):
    return subprocess.run(
        [sys.executable, str(HELPER), *args],
        cwd=BACKEND,
        capture_output=True,
        text=True,
        timeout=40,
    )


def _sleeps_after_last(result) -> int:
    for line in result.stdout.splitlines():
        if line.startswith("SLEEPS_AFTER_LAST "):
            return int(line.split()[1])
    raise AssertionError("missing SLEEPS_AFTER_LAST")


def _last_poll(result) -> float:
    for line in result.stdout.splitlines():
        if line.startswith("LAST_POLL "):
            return float(line.split()[1])
    raise AssertionError("missing LAST_POLL")


def test_the_main_loop_marks_each_poll_for_the_heartbeat():
    result = run_helper("--idle-exit", "0.02")
    assert result.returncode == 0, result.stderr
    # The helper pins runner.time.time() to 1000.0 and stubs _ping_heartbeat, so
    # this value can only come from the MAIN loop's _mark_poll().
    assert _last_poll(result) == 1000.0


def test_a_queued_job_is_claimed_finished_and_the_process_exits_zero():
    result = run_helper("--idle-exit", "0.02")
    assert result.returncode == 0, result.stderr
    assert "PROCESSED job-1" in result.stdout
    assert "EXIT 0" in result.stdout
    assert _sleeps_after_last(result) >= 18


def test_a_second_job_arriving_during_the_grace_is_also_processed():
    result = run_helper("--idle-exit", "0.02", "--second-during-grace")
    assert result.returncode == 0, result.stderr
    assert "PROCESSED job-1" in result.stdout
    assert "PROCESSED job-2" in result.stdout
    assert "EXIT 0" in result.stdout
    assert _sleeps_after_last(result) >= 18


def test_a_scraper_run_also_gets_a_full_grace_after_finishing():
    result = run_helper("--idle-exit", "0.02", "--scraper-run")
    assert result.returncode == 0, result.stderr
    assert "PROCESSED scraper run-1" in result.stdout
    assert "EXIT 0" in result.stdout
    assert _sleeps_after_last(result) >= 18


def test_a_product_intel_store_job_is_claimed_by_the_same_loop():
    """CHECKPOINT 17: one worker claims product_intel_scan_jobs when idle.

    The helper starts with no analysis job and no scraper run, only a queued
    Product Intel store job, so the store can only be processed by the Product
    Intel branch. It must also keep the loop from exiting before the claim.
    """
    result = run_helper("--idle-exit", "0.02", "--product-intel-run")
    assert result.returncode == 0, result.stderr
    assert "PROCESSED pi-1" in result.stdout
    # No analysis job was queued, so this can only be the Product Intel branch.
    assert "PROCESSED job-1" not in result.stdout
    assert "EXIT 0" in result.stdout
    assert result.stdout.index("PROCESSED pi-1") < result.stdout.index("EXIT 0")
    assert _sleeps_after_last(result) >= 18


def test_with_the_flag_unset_the_loop_keeps_running_until_stopped():
    result = run_helper("--idle-exit", "0", "--stop-after-sleeps", "5")
    assert result.returncode == 0, result.stderr
    assert "PROCESSED job-1" in result.stdout
    assert "SLEEPS 5" in result.stdout
    assert "EXIT 0" in result.stdout
