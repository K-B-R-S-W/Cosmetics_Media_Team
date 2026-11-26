"""Sample CPU and RSS of a worker process once a second and summarise it."""

from __future__ import annotations

import json
import subprocess
import sys
import time

import psutil


def main() -> int:
    command = sys.argv[1:]
    if not command:
        raise SystemExit("usage: sample_worker.py <command...>")
    started = time.monotonic()
    process = subprocess.Popen(command)
    proc = psutil.Process(process.pid)
    cpu_samples = []
    rss_samples = []
    proc.cpu_percent(None)
    while process.poll() is None:
        try:
            cpu_samples.append(psutil.cpu_count() and proc.cpu_percent(None))
            rss_samples.append(proc.memory_info().rss)
        except psutil.Error:
            break
        time.sleep(1)
    wall = round(time.monotonic() - started, 1)
    cpu = [value for value in cpu_samples if value is not None]
    summary = {
        "command": command,
        "wall_sec": wall,
        "cpu_samples": len(cpu),
        "cpu_avg_pct": round(sum(cpu) / len(cpu), 1) if cpu else None,
        "cpu_peak_pct": round(max(cpu), 1) if cpu else None,
        "rss_avg_mb": round(sum(rss_samples) / len(rss_samples) / 1048576, 1)
        if rss_samples
        else None,
        "rss_peak_mb": round(max(rss_samples) / 1048576, 1) if rss_samples else None,
        "exit_code": process.returncode,
    }
    print(json.dumps(summary, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
