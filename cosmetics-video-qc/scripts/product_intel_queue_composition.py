"""CHECKPOINT 9 C.3 - pending queue composition by reason and score bucket."""

from __future__ import annotations

import json
import sys
from collections import Counter, defaultdict
from pathlib import Path

BACKEND = Path(__file__).resolve().parents[1] / "backend"
sys.path.insert(0, str(BACKEND))

from dotenv import load_dotenv  # noqa: E402

load_dotenv(BACKEND / ".env")

from product_intel import repository as repo  # noqa: E402
from product_intel.auto_rules import _score  # noqa: E402

BUCKETS = ("lt_0.40", "0.40_0.55", "0.55_0.75", "0.75_0.86", "gte_0.86", "unknown")


def bucket(score):
    if score is None:
        return "unknown"
    if score >= 0.86:
        return "gte_0.86"
    if score >= 0.75:
        return "0.75_0.86"
    if score >= 0.55:
        return "0.55_0.75"
    if score >= 0.40:
        return "0.40_0.55"
    return "lt_0.40"


matches = repo.select_all(repo.MATCHES)
stores = {str(row.get("id")): row.get("domain") for row in repo.list_stores(enabled_only=False)}

by_reason = Counter()
grid = defaultdict(Counter)
by_store = Counter()
for match in matches:
    if str(match.get("state")) != "pending":
        continue
    reason = str(match.get("reason") or "unknown")
    by_reason[reason] += 1
    grid[reason][bucket(_score(match))] += 1
    by_store[stores.get(str(match.get("store_id")), "?")] += 1

payload = {
    "pending_total": sum(by_reason.values()),
    "by_reason": dict(by_reason.most_common()),
    "by_store": dict(by_store.most_common()),
    "reason_by_bucket": {
        reason: {name: counts.get(name, 0) for name in BUCKETS if counts.get(name, 0)}
        for reason, counts in sorted(grid.items())
    },
    "bucket_totals": {
        name: sum(counts.get(name, 0) for counts in grid.values()) for name in BUCKETS
    },
}
print(json.dumps(payload, indent=2))
