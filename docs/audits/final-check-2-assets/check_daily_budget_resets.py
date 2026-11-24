"""Reproduction for RUN 14 finding F2-02: the "daily" Gemini cap resets per worker process.

The worker exits when idle (WORKER_IDLE_EXIT_SEC=60) and is woken per job, so a new
process is the normal case. CostRouter.spend_today() sums only self.records, which is
per-instance; usage_events is written but never read back by the budget gate.

Run from cosmetics-video-qc/backend with PYTHONPATH=<backend>:
  python ../../docs/audits/final-check-2-assets/check_daily_budget_resets.py
  python ../../docs/audits/final-check-2-assets/check_daily_budget_resets.py --control
"""

from __future__ import annotations

import argparse
import sys

from worker.cost_router import CostRouter

# Published rate for the default vision model: $2.00 per 1M input tokens.
USD_PER_INPUT_TOKEN = 2.0 / 1_000_000


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--control", action="store_true", help="carry the records across, as a DB-backed gate would")
    args = parser.parse_args()

    first = CostRouter(persist=False)
    budget = first.budget_status().budget_usd
    tokens = int((budget + 1.0) / USD_PER_INPUT_TOKEN)
    first.log_usage(
        job_id="audit-job-1",
        provider="gemini",
        model="gemini-3.1-pro-preview",
        input_tokens=tokens,
    )
    first_status = first.budget_status()

    second = CostRouter(persist=False)
    if args.control:
        second.records = list(first.records)
    second_status = second.budget_status()

    print(f"effective daily budget: ${budget:.2f}")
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
