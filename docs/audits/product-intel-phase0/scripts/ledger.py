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

# Run 16b allocations. One paid actor, so the buckets are no longer per-actor
# smoke/pilot/difficult. ``step_c`` is everything left under the cap after the manual
# run, less a small reserve for one re-run after fixing an input:
#   cap $5.00 - manual $0.292 = $4.708  ->  $4.41 Step C  +  $0.30 reserve
ALLOCATIONS = {
    "step_c": Decimal("4.41"),
    "reserve": Decimal("0.30"),
}
RESERVE_TOTAL_USD = Decimal("0.30")


class BudgetRefused(RuntimeError):
    """A run was refused because it could exceed its allocation or the total cap."""

    def __init__(self, message: str, *, details: dict | None = None):
        super().__init__(message)
        self.details = details or {}


def money(value: Decimal | float | str) -> Decimal:
    """A BUDGET value rounded to the cent, so allocations compare exactly.

    Caps and allocations are chosen by a human and are whole cents. Do NOT use this for
    an actual charge: ``topapi`` bills $0.00045 per product, which this would round to
    $0.00 and silently understate the ledger.
    """
    if not isinstance(value, Decimal):
        value = Decimal(str(value))
    return value.quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)


#: Six decimal places — enough for the cheapest observed billing event ($0.00005 start
#: fee on owlabee, $0.00045 on topapi) without pretending to more precision than Apify
#: reports. Actual costs use this; budgets use ``money()``.
ACTUAL_QUANTUM = Decimal("0.000001")


def precise(value: Decimal | float | str) -> Decimal:
    """An ACTUAL charge, rounded to 6 dp rather than to the cent."""
    if not isinstance(value, Decimal):
        value = Decimal(str(value))
    return value.quantize(ACTUAL_QUANTUM, rounding=ROUND_HALF_UP)


def precise_str(value: Decimal | float | str) -> str:
    """A stored actual as a plain decimal string: ``$0.05`` not ``$0.050000``.

    ``Decimal.quantize`` pads to the quantum, so ``str()`` turns 5 cents into
    "0.050000". Normalising strips those trailing zeros and keeps the ledger readable
    without losing the sub-cent precision a $0.00045 charge needs.
    """
    text = format(precise(value), "f")
    if "." in text:
        text = text.rstrip("0").rstrip(".")
    return text or "0"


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
        """The brief's own ceiling, from either ledger shape (Run 16 or Run 16b)."""
        caps = self.data.get("caps") or {}
        for raw in (
            self.data.get("phase0_hard_cap_usd"),
            caps.get("phase0_brief_cap_usd"),
        ):
            if raw not in (None, ""):
                return Decimal(str(raw))
        return PHASE0_HARD_CAP_USD

    @property
    def account_ceiling(self) -> Decimal | None:
        """The Apify-side ceiling, wherever the ledger happens to record it.

        Run 16 wrote a flat ``account_ceiling_usd``; Run 16b records the two FREE-plan
        limits under ``caps`` because the binding one is the smaller of usage credits
        and the hard monthly ceiling. Both shapes are read so an older ledger cannot be
        silently misread as having no ceiling.
        """
        value = self.data.get("account_ceiling_usd")
        if value not in (None, ""):
            return Decimal(str(value))
        caps = self.data.get("caps") or {}
        candidates = []
        for key in ("account_monthly_usage_credits_usd", "account_max_monthly_usage_usd"):
            raw = caps.get(key)
            if raw not in (None, ""):
                candidates.append(Decimal(str(raw)))
        return min(candidates) if candidates else None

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
        """Actual spend so far, from reconciled runs only.

        Kept at 6 dp, NOT rounded to the cent: a run that costs $0.00045 must not read
        as $0.00, or the ledger understates spend and the cap check drifts.
        """
        total = Decimal("0")
        for entry in self.entries():
            actual = entry.get("actual_usd")
            if actual is not None:
                total += Decimal(str(actual))
        return precise(total)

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
            actual = precise(actual_usd)
            estimate = money(entry.get("worst_case_usd") or "0")
            entry["actual_usd"] = precise_str(actual)
            entry["status"] = status
            if run_id:
                entry["run_id"] = run_id
            if items is not None:
                entry["items"] = items
            entry["estimate_gap_usd"] = precise_str(actual - estimate)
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

    # Mirrors the real Run 16b account: brief $15, but the FREE plan's usage credits ($5)
    # bind below maxMonthlyUsageUsd ($10).
    base = {
        "caps": {
            "phase0_brief_cap_usd": "15.00",
            "account_monthly_usage_credits_usd": "5.00",
            "account_max_monthly_usage_usd": "10.00",
        },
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

    print("Phase 0 spend-ledger self-test (Run 16b caps)")
    print("=" * 66)
    print("brief cap $15.00, account credits $5.00, account hard ceiling $10.00")
    print(f"-> effective cap {Ledger(json.loads(json.dumps(base))).effective_cap}")
    print()

    print("1. A run inside its allocation is allowed")
    ledger = Ledger(json.loads(json.dumps(base)))
    expect_allowed(
        f"step_c run: 25 items at $0.006 (=$0.15) fits the "
        f"${ALLOCATIONS['step_c']} budget",
        lambda: ledger.check(
            actor="nocap/actor", bucket="step_c", price=no_cap_actor, max_items=25,
            max_total_charge_usd=None,
        ),
    )

    print()
    print("2. A run that exceeds its bucket allocation is REFUSED")
    expect_refused(
        f"step_c run: 5,000 items at $0.006 (=$30.00) blows the "
        f"${ALLOCATIONS['step_c']} budget",
        lambda: ledger.check(
            actor="nocap/actor", bucket="step_c", price=no_cap_actor, max_items=5000,
            max_total_charge_usd=None,
        ),
    )

    print()
    print("3. An unbounded run on an actor without maxTotalChargeUsd is REFUSED")
    expect_refused(
        "no item cap and no honoured charge cap: the cost is unbounded",
        lambda: ledger.check(
            actor="nocap/actor", bucket="step_c", price=no_cap_actor, max_items=None,
            max_total_charge_usd=Decimal("4.00"),
        ),
    )

    print()
    print("4. A cap below the actor's published minimum is REFUSED")
    expect_refused(
        "$0.50 charge cap on an actor whose minimum cap is $1.00",
        lambda: ledger.check(
            actor="min1/actor", bucket="step_c", price=min_one_dollar, max_items=None,
            max_total_charge_usd=Decimal("0.50"),
        ),
    )

    print()
    print("5. The TOTAL cap refuses a run even when the bucket has room")
    # The spend is attributed to a DIFFERENT actor, so this actor's own bucket is still
    # empty: only the total ceiling can refuse the run. Without that split the bucket
    # check fires first and the total-cap path is never actually exercised.
    near_cap = json.loads(json.dumps(base))
    near_cap["entries"] = [
        {"run_key": "a", "actor": "other/actor", "bucket": "step_c",
         "worst_case_usd": "4.00", "actual_usd": "4.90", "status": "reconciled"},
    ]
    spent_ledger = Ledger(near_cap)
    checks += 1
    try:
        spent_ledger.check(
            actor="cheap/actor", bucket="step_c", price=cheap,
            max_items=None, max_total_charge_usd=Decimal("1.00"),
        )
    except BudgetRefused as exc:
        if "above the" in str(exc) and "cap" in str(exc):
            print(f"  PASS  only $0.10 of the $5.00 credit ceiling left, a $1.00 run in an "
                  f"EMPTY bucket is still refused\n          -> refused: {exc}")
        else:
            failures += 1
            print(f"  FAIL  refused, but not by the total cap: {exc}")
    else:
        failures += 1
        print("  FAIL  was ALLOWED, but the total cap had only $0.10 left")

    print()
    print("6. Reserved (planned but unreconciled) money counts against the cap")
    reserved_only = json.loads(json.dumps(base))
    reserved_only["entries"] = [
        {"run_key": "b", "actor": "other/actor", "bucket": "step_c",
         "worst_case_usd": "4.90", "actual_usd": None, "status": "planned"},
    ]
    reserved_ledger = Ledger(reserved_only)
    checks += 1
    try:
        reserved_ledger.check(
            actor="cheap/actor", bucket="step_c", price=cheap,
            max_items=None, max_total_charge_usd=Decimal("1.00"),
        )
    except BudgetRefused as exc:
        if "above the" in str(exc) and "cap" in str(exc):
            print(f"  PASS  a $4.90 PLAN already holds the cap; a second $1.00 run is "
                  f"refused\n          -> refused: {exc}")
        else:
            failures += 1
            print(f"  FAIL  refused, but not by the reserved total: {exc}")
    else:
        failures += 1
        print("  FAIL  was ALLOWED although $4.90 was reserved")

    print()
    print("7. The FREE-plan credits bind BELOW the hard ceiling")
    credits_bind = Ledger(json.loads(json.dumps(base)))
    checks += 1
    if credits_bind.effective_cap == Decimal("5.00") and credits_bind.hard_cap == Decimal("15.00"):
        print("  PASS  credits $5.00 bind under the $10.00 ceiling while the brief says "
              "$15.00 -> effective $5.00")
    else:
        failures += 1
        print(f"  FAIL  effective cap {credits_bind.effective_cap}, "
              f"brief cap {credits_bind.hard_cap}")

    print()
    print("8. Reconciliation flags an estimate gap, and an underestimate explicitly")
    reconcile_ledger = Ledger(json.loads(json.dumps(base)))
    reconcile_ledger.add_plan({
        "run_key": "c", "actor": "cheap/actor", "bucket": "step_c",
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
    print("9. A negative gap (cheaper than the worst case) is recorded, not hidden")
    entry2 = reconcile_ledger.reconcile("c", actual_usd="0.01", items=10)
    checks += 1
    if entry2["underestimated"] is False and entry2["estimate_gap_usd"] == "-0.01":
        print(f"  PASS  cheaper-than-worst-case recorded: gap {entry2['estimate_gap_usd']}")
    else:
        failures += 1
        print(f"  FAIL  cheap run not recorded correctly: {entry2}")

    print()
    print("10. A sub-cent charge is recorded exactly, not rounded to $0.00")
    # Run 1 of the real pilot cost $0.00045 (one product at topapi's price). Rounding
    # that to cents reported '$0.00' and left spent_usd short, so this is pinned.
    subcent = Ledger(json.loads(json.dumps(base)))
    subcent.add_plan({
        "run_key": "sub", "actor": "cheap/actor", "bucket": "step_c",
        "worst_case_usd": "0.50", "actual_usd": None, "status": "planned",
    })
    sub_entry = subcent.reconcile("sub", actual_usd="0.00045", items=1)
    checks += 1
    if sub_entry["actual_usd"] == "0.00045" and subcent.spent_usd() == Decimal("0.00045"):
        print(f"  PASS  $0.00045 recorded as {sub_entry['actual_usd']}, "
              f"spent total {subcent.spent_usd()}")
    else:
        failures += 1
        print(f"  FAIL  sub-cent charge lost: entry={sub_entry['actual_usd']}, "
              f"spent={subcent.spent_usd()}")

    print()
    print("11. Budget caps stay cent-precise while actuals keep 6 dp")
    checks += 1
    if money("0.00045") == Decimal("0.00") and precise("0.00045") == Decimal("0.00045"):
        print("  PASS  money() rounds a budget to the cent; precise() keeps an actual exact")
    else:
        failures += 1
        print("  FAIL  the budget/actual rounding split is not behaving")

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
