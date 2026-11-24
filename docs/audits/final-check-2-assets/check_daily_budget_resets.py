"""Reproduction for RUN 14 finding F2-02: the "daily" Gemini cap resets per worker process.

The worker exits when idle (WORKER_IDLE_EXIT_SEC=60) and is woken per job, so a new
process is the normal case. `CostRouter.spend_today()` summed only `self.records`,
which is per-instance: `usage_events` was written but never read back by the budget
gate, so every wake started the day at $0.

This probe stands in for the database with an in-memory `usage_events` table and
drives the REAL gate twice: process 1 spends over the cap, then a fresh process (a
new `CostRouter`, empty memory) asks the same question. Nothing touches Supabase.

RUN 15 note: the RUN 14 version of this probe built both routers with
`persist=False`. A non-persisting router is by contract a scratch ledger with no
database, so it could never observe the fix. It now injects a shared ledger, which is
exactly what its own `--control` text described ("as a DB-backed gate would").

Run from cosmetics-video-qc/backend with PYTHONPATH=<backend>:
  python ../../docs/audits/final-check-2-assets/check_daily_budget_resets.py
  python ../../docs/audits/final-check-2-assets/check_daily_budget_resets.py --control
"""

from __future__ import annotations

import argparse
import sys
from unittest.mock import MagicMock, patch

from worker.cost_router import CostRouter

# Published rate for the default vision model: $2.00 per 1M input tokens.
USD_PER_INPUT_TOKEN = 2.0 / 1_000_000


class FakeUsageEvents:
    """The `usage_events` table, in memory: insert appends, select sums."""

    def __init__(self) -> None:
        self.rows: list[dict] = []
        self.calls = 0

    # --- write path (CostRouter._persist) ---
    def insert(self, row):
        self.rows.append(dict(row))
        return self

    def execute(self):
        self.calls += 1
        return MagicMock(data=list(self.rows))

    # --- read path (_persisted_spend_today) ---
    def select(self, *_args, **_kwargs):
        return self

    def gte(self, *_args, **_kwargs):
        return self

    def lt(self, *_args, **_kwargs):
        return self

    def table(self, _name):
        return self


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--control", action="store_true", help="carry the records across, as a DB-backed gate would")
    args = parser.parse_args()

    ledger = FakeUsageEvents()
    db = MagicMock()
    db.table.return_value = ledger

    with patch("db.client.get_db", return_value=db):
        first = CostRouter(persist=True)
        budget = first.budget_status().budget_usd
        tokens = int((budget + 1.0) / USD_PER_INPUT_TOKEN)
        first.log_usage(
            job_id="audit-job-1",
            provider="gemini",
            model="gemini-3.1-pro-preview",
            input_tokens=tokens,
        )
        first_status = first.budget_status()

        second = CostRouter(persist=True)
        if args.control:
            second.records = list(first.records)
        second_status = second.budget_status()

    print(f"effective daily budget: ${budget:.2f}")
    print(f"persisted usage_events rows: {len(ledger.rows)}")
    print(f"process 1: spent=${first_status.spent_usd:.2f} blocked={first_status.blocked}")
    print(f"process 2: spent=${second_status.spent_usd:.2f} blocked={second_status.blocked}")

    if not first_status.blocked:
        print("SETUP FAILED: the first process did not reach the budget")
        return 2
    if not second_status.blocked:
        print("FAIL: a fresh worker process starts with the full daily budget again")
        print("The on-demand worker exits when idle, so every wake resets DAILY_BUDGET_USD.")
        return 1
    print("PASS: the new process still sees today's spend")
    return 0


if __name__ == "__main__":
    sys.exit(main())
