"""Backend gate: every collected test file once, with one reconciled total.

The old chunked runs could drop a file that fell between two chunk boundaries.
This script collects the node ids, derives the unique test-file list, runs that
exact list in one pytest process, and prints collected == run + skipped.
"""
from __future__ import annotations

import re
import subprocess
import sys
from pathlib import Path

BACKEND = Path(__file__).resolve().parent.parent / "backend"
TIMEOUT_SEC = 900


def _run(args: list[str]) -> subprocess.CompletedProcess:
    return subprocess.run(
        [sys.executable, *args],
        cwd=str(BACKEND),
        capture_output=True,
        text=True,
        timeout=TIMEOUT_SEC,
    )


def _summary(output: str) -> dict[str, int]:
    counts = {"passed": 0, "failed": 0, "skipped": 0, "errors": 0}
    for line in reversed(output.splitlines()):
        if "passed" not in line and "failed" not in line and "skipped" not in line:
            continue
        for key, pattern in {
            "passed": r"(\d+) passed",
            "failed": r"(\d+) failed",
            "skipped": r"(\d+) skipped",
            "errors": r"(\d+) errors?",
        }.items():
            match = re.search(pattern, line)
            if match:
                counts[key] = int(match.group(1))
        if any(counts.values()):
            break
    return counts


def main() -> int:
    collected = _run(["-m", "pytest", "--collect-only", "-q"])
    node_ids = [line for line in collected.stdout.splitlines() if "::" in line]
    files = sorted({line.split("::", 1)[0] for line in node_ids if line.startswith("tests/")})
    print(f"collected={len(node_ids)}")
    print(f"collected_files={len(files)}")

    result = _run(["-m", "pytest", "-q", "--tb=no", *files])
    counts = _summary(result.stdout + "\n" + result.stderr)
    run = counts["passed"] + counts["failed"] + counts["errors"]
    reconciled = run + counts["skipped"]
    print(f"passed={counts['passed']}")
    print(f"failed={counts['failed']}")
    print(f"errors={counts['errors']}")
    print(f"skipped={counts['skipped']}")
    print(f"run={run}")
    print(f"run_plus_skipped={reconciled}")
    print(f"match={'yes' if reconciled == len(node_ids) else 'no'}")
    return 0 if reconciled == len(node_ids) else 1


if __name__ == "__main__":
    raise SystemExit(main())
