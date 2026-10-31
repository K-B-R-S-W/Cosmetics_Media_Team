from datetime import datetime, timezone
from pathlib import Path
from unittest.mock import patch

from worker.identity import local_worker_is_alive, parse_worker_id, process_start_utc


def test_worker_id_parser_supports_hyphenated_hosts():
    assert parse_worker_id("host-a-deadbeef-42-abcd") == ("host-a", "deadbeef", 42, "abcd")
    assert parse_worker_id("malformed") is None


def test_process_start_conversion_handles_spaces_in_linux_comm(tmp_path):
    proc_root = tmp_path / "proc"
    process_dir = proc_root / "42"
    process_dir.mkdir(parents=True)
    fields_3_to_21 = ["S"] + ["0"] * 18
    (process_dir / "stat").write_text(f"42 (python worker runner) {' '.join(fields_3_to_21)} 250 0\n", encoding="ascii")
    (proc_root / "stat").write_text("cpu 1 2 3\nbtime 1000\n", encoding="ascii")

    with patch("worker.identity.os.sysconf", return_value=100, create=True):
        assert process_start_utc(42, proc_root) == datetime.fromtimestamp(1002.5, timezone.utc)


def test_local_worker_start_tolerance_and_unreadable_proc(tmp_path):
    proc_dir = tmp_path / "42"
    proc_dir.mkdir()
    (proc_dir / "cmdline").write_bytes(b"python\x00-m\x00worker.runner\x00")
    started_at = datetime(2026, 1, 1, tzinfo=timezone.utc)

    with patch("worker.identity.socket.gethostname", return_value="host"), patch(
        "worker.identity.boot_id", return_value="boot"
    ), patch("worker.identity.Path", side_effect=lambda value: proc_dir if value == "/proc/42" else Path(value)), patch(
        "worker.identity.process_start_utc", return_value=started_at.replace(second=59)
    ):
        assert local_worker_is_alive("host-boot-42-nonce", started_at) is True

    with patch("worker.identity.socket.gethostname", return_value="host"), patch(
        "worker.identity.boot_id", return_value="boot"
    ), patch("worker.identity.Path", side_effect=lambda value: proc_dir if value == "/proc/42" else Path(value)), patch(
        "worker.identity.process_start_utc", return_value=started_at.replace(minute=1, second=1)
    ):
        assert local_worker_is_alive("host-boot-42-nonce", started_at) is False

    with patch("worker.identity.socket.gethostname", return_value="host"), patch(
        "worker.identity.boot_id", return_value="boot"
    ), patch("worker.identity.Path", side_effect=lambda value: proc_dir if value == "/proc/42" else Path(value)), patch(
        "worker.identity.process_start_utc", side_effect=PermissionError
    ):
        assert local_worker_is_alive("host-boot-42-nonce", started_at) is None

    with patch("worker.identity.socket.gethostname", return_value="host"), patch(
        "worker.identity.boot_id", return_value="unknownboot"
    ):
        assert local_worker_is_alive("host-unknownboot-42-nonce", started_at) is None
