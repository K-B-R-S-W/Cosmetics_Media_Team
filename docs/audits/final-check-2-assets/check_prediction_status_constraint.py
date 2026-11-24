"""Reproduction for RUN 14 finding F2-01: reports.prediction_status CHECK vs the worker.

Reads the canonical schema and the worker source; fails when any value the worker
can write is outside the CHECK list. The control run adds 'UNAVAILABLE' to the
allowed set and must pass, proving the check can detect the mismatch.

Run from anywhere:
  python docs/audits/final-check-2-assets/check_prediction_status_constraint.py
  python docs/audits/final-check-2-assets/check_prediction_status_constraint.py --control
"""

from __future__ import annotations

import argparse
import re
import sys
from pathlib import Path

REPO = Path(__file__).resolve().parents[3]
BACKEND = REPO / "cosmetics-video-qc" / "backend"
SCHEMA = BACKEND / "db" / "supabase_schema.sql"
ORCH = BACKEND / "worker" / "orchestrator.py"
RUNNER = BACKEND / "worker" / "runner.py"


def allowed_values() -> set[str]:
    text = SCHEMA.read_text(encoding="utf-8")
    match = re.search(
        r"prediction_status\s+TEXT\s+NOT\s+NULL\s+DEFAULT\s+'[A-Z_]+'\s*\n?\s*"
        r"CHECK\s*\(\s*prediction_status\s+IN\s*\(([^)]*)\)\s*\)",
        text,
    )
    if not match:
        raise SystemExit("could not find the prediction_status CHECK in the schema")
    return set(re.findall(r"'([A-Z_]+)'", match.group(1)))


def written_values() -> set[str]:
    """Every literal the worker can store, plus the runner's fallback."""
    values: set[str] = set()
    for path in (ORCH, RUNNER):
        for line in path.read_text(encoding="utf-8").splitlines():
            if "prediction_status" in line or "must_fix_count" in line:
                values.update(re.findall(r'"(UNLOCKED|LOCKED_MUST_FIX|UNAVAILABLE)"', line))
    return values


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--control", action="store_true")
    args = parser.parse_args()

    allowed = allowed_values()
    if args.control:
        allowed = allowed | {"UNAVAILABLE"}
    written = written_values()
    illegal = sorted(written - allowed)

    print(f"schema CHECK allows: {sorted(allowed)}")
    print(f"worker can write:    {sorted(written)}")
    if illegal:
        print(f"FAIL: the worker can insert {illegal}, which the CHECK rejects")
        print("A rejected insert makes write() raise after 3 attempts (runner.py:438-447),")
        print("so the job fails and the completed analysis is not saved.")
        return 1
    print("PASS: every value the worker writes is allowed")
    return 0


if __name__ == "__main__":
    sys.exit(main())
