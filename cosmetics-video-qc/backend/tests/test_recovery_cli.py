from unittest.mock import MagicMock, patch

import pytest

from worker.recovery_cli import main


def test_force_reclaim_rejects_current_host_before_database_access():
    with patch("worker.recovery_cli.socket.gethostname", return_value="active-host"), patch(
        "worker.recovery_cli.get_db"
    ) as get_db, pytest.raises(RuntimeError, match="current host"):
        main(["force-reclaim-host", "--hostname", "active-host", "--dry-run"])
    get_db.assert_not_called()


def test_force_reclaim_apply_requires_exact_confirmation():
    with patch("worker.recovery_cli.socket.gethostname", return_value="active-host"), patch(
        "worker.recovery_cli.get_db"
    ) as get_db, pytest.raises(RuntimeError, match="confirm-host"):
        main(["force-reclaim-host", "--hostname", "retired-host", "--apply", "--confirm-host", "wrong-host"])
    get_db.assert_not_called()


def test_force_reclaim_dry_run_lists_only_exact_host(capsys):
    jobs = MagicMock()
    jobs.select.return_value.in_.return_value.execute.return_value.data = [
        {"id": "job-1", "video_id": "video-1", "status": "running", "worker_id": "retired-host-boot-1-a", "attempts": 0},
        {"id": "job-2", "video_id": "video-2", "status": "running", "worker_id": "retired-hostname-boot-2-b", "attempts": 0},
    ]
    scrapers = MagicMock()
    scrapers.select.return_value.in_.return_value.execute.return_value.data = []
    db = MagicMock()
    db.table.side_effect = lambda name: jobs if name == "analysis_jobs" else scrapers

    with patch("worker.recovery_cli.socket.gethostname", return_value="active-host"), patch(
        "worker.recovery_cli.get_db", return_value=db
    ):
        assert main(["force-reclaim-host", "--hostname", "retired-host", "--dry-run"]) == 0

    output = capsys.readouterr().out
    assert "id=job-1" in output
    assert "job-2" not in output
    assert "mode=dry-run" in output
