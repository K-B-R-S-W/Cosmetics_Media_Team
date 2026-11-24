"""Verify the arithmetic of the revised Step C plan quoted in REPORT.md §11 Q1."""

from __future__ import annotations

from decimal import Decimal as D

PRICE = D("0.00045")

ROWS = [
    ("1b", 25, D("0.05")),
    ("2", 25, D("0.05")),
    ("3", 50, D("0.05")),
    ("4", 50, D("0.05")),
    ("5", 274, D("0.16")),
    ("6", 623, D("0.35")),
    ("7", 1239, D("0.70")),
    ("8", 1196, D("0.68")),
    ("9", 2716, D("1.53")),
    ("10", 510, D("0.29")),
    ("11", 386, D("0.22")),
]

SPENT = D("0.292450")
BUDGET = D("4.41")
CAP = D("5.00")


def main() -> int:
    total_caps = D("0")
    total_expected = D("0")
    print(f"{'run':4} {'items':>6} {'expected':>10} {'cap':>7}")
    for name, items, cap in ROWS:
        expected = PRICE * D(items)
        total_caps += cap
        total_expected += expected
        print(f"{name:4} {items:6} {expected:>10.4f} {cap:>7}")

    print()
    print(f"sum of caps            : {total_caps}")
    print(f"sum of expected cost   : {total_expected.quantize(D('0.0001'))}")
    print(f"Step C budget          : {BUDGET}")
    print(f"caps fit the budget    : {total_caps <= BUDGET}")
    print(f"spent so far           : {SPENT}")
    print(f"planned + spent        : {total_caps + SPENT}")
    print(f"fits the $5.00 cap     : {(total_caps + SPENT) <= CAP}")
    print()
    print(f"runs 1b-4 caps only     : {D('0.05') * 4}")
    print(f"runs 1b-4 expected cost : {(PRICE * D(150)).quantize(D('0.0001'))}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
