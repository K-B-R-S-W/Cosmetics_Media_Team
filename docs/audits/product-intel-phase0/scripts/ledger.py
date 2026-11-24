"""The Phase 0 spend ledger: worst-case estimation, refusal, reconciliation.

The rule this module exists to enforce is one sentence long: **no run may start if
``spent + worst_case`` would exceed the allocation that run belongs to, or the total
cap**. Everything else here is bookkeeping in service of that sentence.

Worst case is computed from the actor's OWN verified price, never from an assumption:

  * when the actor accepts ``maxTotalChargeUsd``, the worst case is that cap (the actor
    cannot bill past it), floored at the actor's published minimum charge;
  * otherwise it is ``maxItems * price_per_item + start_fee``, using the price resolved
    for THIS account's plan tier (Apify's pay-per-event prices are tiered).

Scripts default to dry-run. A paid call requires an explicit ``--confirm-spend``.

Run the self-test (no network, no spend):
    python scripts/ledger.py --self-test
Print the current state:
    python scripts/ledger.py --status
"""

from __future__ import annotations

import argparse
import json
import sys
from dataclasses import dataclass
from decimal import Decimal, ROUND_HALF_UP
from pathlib import Path

AUDIT_ROOT = Path(__file__).resolve().parent.parent
LEDGER_PATH = AUDIT_ROOT / "cost_ledger.json"

PHASE0_HARD_CAP_USD = Decimal("15.00")

# Allocation buckets from the Phase 0 brief. A run names exactly one of them.
ALLOCATIONS = {
    "smoke": Decimal("0.50"),      # per actor
    "pilot": Decimal("4.50"),      # per actor
    "difficult": Decimal("1.00"),  # per actor
}
RESERVE_TOTAL_USD = Decimal("3.00")


class BudgetRefused(RuntimeError):
    """A run was refused because it could exceed its allocation or the total cap."""

    def __init__(self, message: str, *, details: dict | None = None):
        super().__init__(message)
        self.details = details or {}


def money(value: Decimal | float | str) -> Decimal:
    """A money value rounded to the cent, so comparisons are exact and reproducible."""
    if not isinstance(value, Decimal):
        value = Decimal(str(value))
    return value.quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)


@dataclass(frozen=True)
class ActorPrice:
    """One actor's verified billing facts, as read from the Apify API."""

    actor: str
    price_per_item_usd: Decimal
    start_fee_usd: Decimal
    primary_event: str
    accepts_max_total_charge: bool
    minimal_max_total_charge_usd: Decimal | None = None
    item_cap_field: str | None = None

    @classmethod
    def from_dict(cls, data: dict) -> ActorPrice:
        return cls(
            actor=data["actor"],
            price_per_item_usd=Decimal(str(data["price_per_item_usd"])),
            start_fee_usd=Decimal(str(data.get("start_fee_usd", "0"))),
            primary_event=data.get("primary_event") or "item",
            accepts_max_total_charge=bool(data.get("accepts_max_total_charge")),
            minimal_max_total_charge_usd=(
                Decimal(str(data["minimal_max_total_charge_usd"]))
                if data.get("minimal_max_total_charge_usd") not in (None, "")
                else None
            ),
            item_cap_field=data.get("item_cap_field"),
        )


def worst_case(
    price: ActorPrice,
    *,
    max_items: int | None,
    max_total_charge_usd: Decimal | None,
) -> Decimal:
    """The most this run can cost, from the actor's own pricing mechanics.

    ``max_total_charge_usd`` is only used when the actor honours it; otherwise the
    item cap is the only ceiling and the estimate must be built from it.
    """
    if price.accepts_max_total_charge and max_total_charge_usd is not None:
        cap = Decimal(str(max_total_charge_usd))
        floor = price.minimal_max_total_charge_usd
        if floor is not None and cap < floor:
            raise BudgetRefused(
                f"{price.actor} cannot cap below its minimum charge: "
                f"asking {money(cap)} but the actor's minimum is {money(floor)}",
                details={"actor": price.actor, "requested_cap": str(cap), "minimum": str(floor)},
            )
        return money(cap)

    if max_items is None:
        raise BudgetRefused(
            f"{price.actor} does not honour maxTotalChargeUsd, so an item cap is "
            "required to bound the cost; no max_items was given",
            details={"actor": price.actor, "accepts_max_total_charge": False},
        )
    items = Decimal(int(max_items))
    return money(items * price.price_per_item_usd + price.start_fee_usd)


class Ledger:
    """The spend ledger: allocations, entries, refusal and reconciliation."""

    def __init__(self, data: dict, path: Path | None = None):
        self.data = data
        self.path = path

    # ------------------------------------------------------------------ loading
    @classmethod
    def load(cls, path: Path | None = None) -> Ledger:
        target = path or LEDGER_PATH
        if not target.exists():
            raise SystemExit(f"Ledger not found: {target}")
        return cls(json.loads(target.read_text(encoding="utf-8")), target)

    def save(self) -> None:
        if self.path is None:
            raise SystemExit("This ledger has no path; refusing to save.")
        self.path.write_text(
            json.dumps(self.data, indent=2, ensure_ascii=False) + "\n", encoding="utf-8"
        )

    # ------------------------------------------------------------------ totals
    @property
    def hard_cap(self) -> Decimal:
        return Decimal(str(self.data.get("phase0_hard_cap_usd", PHASE0_HARD_CAP_USD)))

    @property
    def account_ceiling(self) -> Decimal | None:
        value = self.data.get("account_ceiling_usd")
        return None if value in (None, "") else Decimal(str(value))

    @property
    def effective_cap(self) -> Decimal:
        """The cap that actually binds: the brief's cap, or the account's, whichever is lower."""
        ceiling = self.account_ceiling
        if ceiling is None:
            return self.hard_cap
        return min(self.hard_cap, ceiling)

    def entries(self) -> list[dict]:
        return list(self.data.get("entries") or [])

    def spent_usd(self) -> Decimal:
        """Actual spend so far, from reconciled runs only."""
        total = Decimal("0")
        for entry in self.entries():
            actual = entry.get("actual_usd")
            if actual is not None:
                total += Decimal(str(actual))
        return money(total)

    def reserved_usd(self) -> Decimal:
        """Worst-case money held for runs that have been planned but not reconciled."""
        total = Decimal("0")
        for entry in self.entries():
            if entry.get("status") in ("planned", "running"):
                total += Decimal(str(entry.get("worst_case_usd") or "0"))
        return money(total)

    def spent_for_actor(self, actor: str, bucket: str | None = None) -> Decimal:
        total = Decimal("0")
        for entry in self.entries():
            if entry.get("actor") != actor:
                continue
            if bucket is not None and entry.get("bucket") != bucket:
                continue
            if entry.get("actual_usd") is not None:
                total += Decimal(str(entry["actual_usd"]))
        return money(total)

    def allocated_for(self, actor: str, bucket: str) -> Decimal:
        """The money this actor may still spend inside one bucket."""
        base = ALLOCATIONS.get(bucket)
        if base is None:
            raise BudgetRefused(f"Unknown allocation bucket: {bucket}")
        return money(base)

    # ------------------------------------------------------------------ the gate
    def check(
        self,
        *,
        actor: str,
        bucket: str,
        price: ActorPrice,
        max_items: int | None,
        max_total_charge_usd: Decimal | None,
    ) -> dict:
        """Compute the worst case and REFUSE when it does not fit.

        Returns the accepted plan. Raises BudgetRefused otherwise. No I/O.
        """
        estimate = worst_case(
            price, max_items=max_items, max_total_charge_usd=max_total_charge_usd
        )
        allocation = self.allocated_for(actor, bucket)
        spent_actor_bucket = self.spent_for_actor(actor, bucket)
        already = self.spent_usd() + self.reserved_usd()

        details = {
            "actor": actor,
            "bucket": bucket,
            "worst_case_usd": str(estimate),
            "bucket_allocation_usd": str(allocation),
            "already_spent_in_bucket_usd": str(spent_actor_bucket),
            "total_spent_usd": str(self.spent_usd()),
            "total_reserved_usd": str(self.reserved_usd()),
            "effective_cap_usd": str(self.effective_cap),
        }

        # 1. The bucket must hold this run on top of what the bucket already spent.
        if spent_actor_bucket + estimate > allocation:
            raise BudgetRefused(
                f"REFUSED: {actor} in bucket '{bucket}' needs a worst case of "
                f"{money(estimate)} but only {money(allocation - spent_actor_bucket)} "
                f"remains of the {money(allocation)} allocation",
                details=details,
            )

        # 2. The whole Phase 0 must stay inside the cap that actually binds.
        if already + estimate > self.effective_cap:
            raise BudgetRefused(
                f"REFUSED: {actor} would take total spend to "
                f"{money(already + estimate)}, above the "
                f"{money(self.effective_cap)} cap",
                details=details,
            )

        return details

    # ------------------------------------------------------------------ recording
    def add_plan(self, entry: dict) -> None:
        self.data.setdefault("entries", []).append(entry)

    def reconcile(
        self, run_key: str, *, actual_usd: Decimal | float | str, run_id: str | None = None,
        items: int | None = None, status: str = "reconciled",
    ) -> dict:
        """Record the real cost of a finished run and flag any estimate gap."""
        for entry in self.data.get("entries") or []:
            if entry.get("run_key") != run_key:
                continue
            actual = money(actual_usd)
            estimate = money(entry.get("worst_case_usd") or "0")
            entry["actual_usd"] = str(actual)
            entry["status"] = status
            if run_id:
                entry["run_id"] = run_id
            if items is not None:
                entry["items"] = items
            entry["estimate_gap_usd"] = str(money(actual - estimate))
            # A negative gap means the run cost MORE than the worst case. That is the
            # dangerous direction and must be surfaced, never silently absorbed.
            entry["underestimated"] = actual > estimate
            return entry
        raise BudgetRefused(f"No planned entry with run_key={run_key!r}")


# ---------------------------------------------------------------------- self-test
def self_test() -> int:
    """Prove the gate refuses an over-budget run. Prints every case and exits non-zero
    if any assertion fails, so the output can be pasted into the report."""
    failures = 0
    checks = 0

    def expect_refused(label: str, fn) -> None:
        nonlocal failures, checks
        checks += 1
        try:
            fn()
        except BudgetRefused as exc:
            print(f"  PASS  {label}\n          -> refused: {exc}")
        else:
            failures += 1
            print(f"  FAIL  {label}\n          -> was ALLOWED, but had to be refused")

    def expect_allowed(label: str, fn) -> None:
        nonlocal failures, checks
        checks += 1
        try:
            result = fn()
        except BudgetRefused as exc:
            failures += 1
            print(f"  FAIL  {label}\n          -> was REFUSED: {exc}")
        else:
            print(f"  PASS  {label}\n          -> allowed, worst case {result['worst_case_usd']}")

    # A ledger that mirrors the real account: cap $15, but the account ceiling is $10.
    base = {
        "phase0_hard_cap_usd": "15.00",
        "account_ceiling_usd": "10.00",
        "entries": [],
    }
    cheap = ActorPrice(
        actor="cheap/actor",
        price_per_item_usd=Decimal("0.0007"),
        start_fee_usd=Decimal("0.00005"),
        primary_event="product-scraped",
        accepts_max_total_charge=True,
        minimal_max_total_charge_usd=Decimal("0.05"),
        item_cap_field="maxProductsPerStore",
    )
    no_cap_actor = ActorPrice(
        actor="nocap/actor",
        price_per_item_usd=Decimal("0.006"),
        start_fee_usd=Decimal("0.0001"),
        primary_event="push-product",
        accepts_max_total_charge=False,
        item_cap_field="maxProductResults",
    )
    min_one_dollar = ActorPrice(
        actor="min1/actor",
        price_per_item_usd=Decimal("0.006"),
        start_fee_usd=Decimal("0.0001"),
        primary_event="push-product",
        accepts_max_total_charge=True,
        minimal_max_total_charge_usd=Decimal("1.00"),
    )

    print("Phase 0 spend-ledger self-test")
    print("=" * 66)
    print(f"hard cap {base['phase0_hard_cap_usd']}, account ceiling {base['account_ceiling_usd']}")
    print()

    print("1. A run inside its allocation is allowed")
    ledger = Ledger(json.loads(json.dumps(base)))
    expect_allowed(
        "smoke run: 25 items at $0.006 (=$0.15) fits the $0.50 smoke allocation",
        lambda: ledger.check(
            actor="nocap/actor", bucket="smoke", price=no_cap_actor, max_items=25,
            max_total_charge_usd=None,
        ),
    )

    print()
    print("2. A run that exceeds its bucket allocation is REFUSED")
    expect_refused(
        "smoke run: 500 items at $0.006 (=$3.00) blows the $0.50 smoke allocation",
        lambda: ledger.check(
            actor="nocap/actor", bucket="smoke", price=no_cap_actor, max_items=500,
            max_total_charge_usd=None,
        ),
    )

    print()
    print("3. An unbounded run on an actor without maxTotalChargeUsd is REFUSED")
    expect_refused(
        "no item cap and no honoured charge cap: the cost is unbounded",
        lambda: ledger.check(
            actor="nocap/actor", bucket="pilot", price=no_cap_actor, max_items=None,
            max_total_charge_usd=Decimal("4.00"),
        ),
    )

    print()
    print("4. A cap below the actor's published minimum is REFUSED")
    expect_refused(
        "$0.50 charge cap on an actor whose minimum cap is $1.00",
        lambda: ledger.check(
            actor="min1/actor", bucket="smoke", price=min_one_dollar, max_items=None,
            max_total_charge_usd=Decimal("0.50"),
        ),
    )

    print()
    print("5. The TOTAL cap refuses a run even when the bucket has room")
    near_cap = json.loads(json.dumps(base))
    near_cap["entries"] = [
        {"run_key": "a", "actor": "cheap/actor", "bucket": "pilot",
         "worst_case_usd": "4.00", "actual_usd": "9.90", "status": "reconciled"},
    ]
    spent_ledger = Ledger(near_cap)
    expect_refused(
        "only $0.10 of the $10 account ceiling left, a $1.00 run must be refused",
        lambda: spent_ledger.check(
            actor="cheap/actor", bucket="difficult", price=cheap,
            max_items=None, max_total_charge_usd=Decimal("1.00"),
        ),
    )

    print()
    print("6. Reserved (planned but unreconciled) money counts against the cap")
    reserved_only = json.loads(json.dumps(base))
    reserved_only["entries"] = [
        {"run_key": "b", "actor": "cheap/actor", "bucket": "pilot",
         "worst_case_usd": "9.50", "actual_usd": None, "status": "planned"},
    ]
    reserved_ledger = Ledger(reserved_only)
    expect_refused(
        "a $9.50 plan already holds the cap; a second $1.00 run must be refused",
        lambda: reserved_ledger.check(
            actor="cheap/actor", bucket="pilot", price=cheap,
            max_items=None, max_total_charge_usd=Decimal("1.00"),
        ),
    )

    print()
    print("7. Reconciliation flags an estimate gap, and an underestimate explicitly")
    reconcile_ledger = Ledger(json.loads(json.dumps(base)))
    reconcile_ledger.add_plan({
        "run_key": "c", "actor": "cheap/actor", "bucket": "smoke",
        "worst_case_usd": "0.02", "actual_usd": None, "status": "planned",
    })
    entry = reconcile_ledger.reconcile("c", actual_usd="0.05", items=70, run_id="RUN1")
    checks += 1
    if entry["underestimated"] and entry["estimate_gap_usd"] == "0.03":
        print(f"  PASS  underestimate flagged: worst case $0.02, actual $0.05, "
              f"gap {entry['estimate_gap_usd']}")
    else:
        failures += 1
        print(f"  FAIL  underestimate not flagged: {entry}")

    print()
    print("8. A negative gap (cheaper than the worst case) is recorded, not hidden")
    entry2 = reconcile_ledger.reconcile("c", actual_usd="0.01", items=10)
    checks += 1
    if entry2["underestimated"] is False and entry2["estimate_gap_usd"] == "-0.01":
        print(f"  PASS  cheaper-than-worst-case recorded: gap {entry2['estimate_gap_usd']}")
    else:
        failures += 1
        print(f"  FAIL  cheap run not recorded correctly: {entry2}")

    print()
    print("=" * 66)
    print(f"{checks - failures}/{checks} checks passed")
    if failures:
        print(f"FAILED: {failures} check(s) did not behave as required")
        return 1
    print("All checks passed: the ledger refuses an over-budget run.")
    return 0


def status(ledger: Ledger) -> int:
    spent = ledger.spent_usd()
    reserved = ledger.reserved_usd()
    print(f"hard cap        : ${ledger.hard_cap}")
    print(f"account ceiling : ${ledger.account_ceiling if ledger.account_ceiling is not None else 'n/a'}")
    print(f"effective cap   : ${ledger.effective_cap}")
    print(f"spent           : ${spent}")
    print(f"reserved        : ${reserved}")
    print(f"remaining       : ${money(ledger.effective_cap - spent - reserved)}")
    print()
    entries = ledger.entries()
    if not entries:
        print("no runs recorded")
        return 0
    print(f"{'run_key':22} {'actor':34} {'bucket':10} {'worst':8} {'actual':8} status")
    for entry in entries:
        print(
            f"{str(entry.get('run_key'))[:22]:22} {str(entry.get('actor'))[:34]:34} "
            f"{str(entry.get('bucket'))[:10]:10} "
            f"{str(entry.get('worst_case_usd', '-')):8} "
            f"{str(entry.get('actual_usd', '-')):8} {entry.get('status')}"
        )
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Phase 0 spend ledger")
    parser.add_argument("--self-test", action="store_true", help="prove the gate refuses over-budget runs")
    parser.add_argument("--status", action="store_true", help="print the ledger state")
    args = parser.parse_args(argv)
    if args.self_test:
        return self_test()
    if args.status:
        return status(Ledger.load())
    parser.print_help()
    return 0


if __name__ == "__main__":
    sys.exit(main())
