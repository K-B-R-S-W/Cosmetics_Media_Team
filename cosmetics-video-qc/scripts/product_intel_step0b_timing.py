"""Timing check: the Step 0b flags must add no measurable cost to the live path."""

from __future__ import annotations

import statistics
import sys
import time
from pathlib import Path

BACKEND = Path("backend").resolve()
sys.path.insert(0, str(BACKEND))

from dotenv import load_dotenv  # noqa: E402

load_dotenv(BACKEND / ".env")

from product_intel import repository as repo  # noqa: E402
from product_intel.matching import build_candidate, exact_name_match  # noqa: E402

variants = {str(r.get("id")): r for r in repo.select_all(repo.OWN_VARIANTS)}
offers = {str(r.get("id")): r for r in repo.select_all(repo.OFFERS)}

# A fixed, representative slice: 20 own variants x every offer of one store.
store_id = None
for offer in offers.values():
    store_id = str(offer.get("store_id"))
    break
sample_offers = [offer for offer in offers.values() if str(offer.get("store_id")) == store_id][:300]
own = list(variants.values())[:20]

pairs = [(ours, theirs) for ours in own for theirs in sample_offers]
print("pairs per run:", len(pairs))

rounds = []
for _ in range(5):
    started = time.perf_counter()
    count = 0
    for ours, theirs in pairs:
        if build_candidate(ours, theirs) is not None:
            count += 1
        exact_name_match(ours, theirs)
    rounds.append((time.perf_counter() - started) * 1000)
print("ms per run (with the flag checks):", [round(value, 1) for value in rounds])
print("median ms:", round(statistics.median(rounds), 1))

# The flag itself is one string comparison. Prove it by bypassing the dispatcher
# and timing the same pairs with the title function replaced by the raw title.
from product_intel import matching  # noqa: E402

original = matching._rule_title
matching._rule_title = matching._title
try:
    without = []
    for _ in range(5):
        started = time.perf_counter()
        for ours, theirs in pairs:
            build_candidate(ours, theirs)
            exact_name_match(ours, theirs)
        without.append((time.perf_counter() - started) * 1000)
finally:
    matching._rule_title = original
print("ms per run (flag dispatch bypassed):", [round(value, 1) for value in without])
print("median ms:", round(statistics.median(without), 1))
print("candidates:", count)
