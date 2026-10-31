"""Boot-aware worker identity and conservative local process validation."""
from __future__ import annotations

import os
import socket
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path


def boot_id() -> str:
    try:
        return Path("/proc/sys/kernel/random/boot_id").read_text(encoding="ascii").strip().replace("-", "")
    except OSError:
        return "unknownboot"


def make_worker_id() -> str:
    return f"{socket.gethostname()}-{boot_id()}-{os.getpid()}-{uuid.uuid4().hex}"


def parse_worker_id(value: str) -> tuple[str, str, int, str] | None:
    try:
        host, boot, pid, nonce = value.rsplit("-", 3)
        if not host or not boot or not nonce:
            return None
        return host, boot, int(pid), nonce
    except (AttributeError, ValueError):
        return None


def process_start_utc(pid: int, proc_root: Path = Path("/proc")) -> datetime:
    raw_stat = (proc_root / str(pid) / "stat").read_text(encoding="ascii")
    # The parenthesized comm field may contain spaces, so split after its final ')'.
    fields_after_comm = raw_stat.rsplit(") ", 1)[1].split()
    start_ticks = int(fields_after_comm[19])  # proc stat field 22; remainder starts at field 3.
    boot_time = next(
        int(line.split()[1])
        for line in (proc_root / "stat").read_text(encoding="ascii").splitlines()
        if line.startswith("btime ")
    )
    return datetime.fromtimestamp(boot_time + start_ticks / os.sysconf("SC_CLK_TCK"), timezone.utc)


def local_worker_is_alive(value: str, started_at: str | datetime | None) -> bool | None:
    parsed = parse_worker_id(value)
    if not parsed:
        return None
    host, worker_boot, pid, _ = parsed
    if host != socket.gethostname():
        return None
    current_boot = boot_id()
    if worker_boot != current_boot:
        return False
    if current_boot == "unknownboot":
        return None
    proc_dir = Path(f"/proc/{pid}")
    if not proc_dir.exists():
        return False
    try:
        cmdline = (proc_dir / "cmdline").read_bytes().replace(b"\x00", b" ").decode("utf-8", "replace")
        entrypoint = os.getenv("WORKER_ENTRYPOINT", "worker.runner")
        if entrypoint not in cmdline:
            return False
        process_started = process_start_utc(pid)
        if not started_at:
            return None
        db_started = started_at if isinstance(started_at, datetime) else datetime.fromisoformat(str(started_at).replace("Z", "+00:00"))
        if db_started.tzinfo is None:
            db_started = db_started.replace(tzinfo=timezone.utc)
        return process_started <= db_started.astimezone(timezone.utc) + timedelta(seconds=60)
    except FileNotFoundError:
        return False
    except (OSError, ValueError, StopIteration, IndexError):
        return None
