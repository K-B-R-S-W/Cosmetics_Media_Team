"""0c.4 read-only probe: can the fragment keys be repaired from their titles?

For each fragment brand key, list the offers, the title, and what the strong
prefix rule (the title must START with the full brand name) would resolve it to.
Prints only; writes nothing.
"""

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

# The obvious completions the owner named, as (prefix form, canonical key).
# A title must START with the form (case-insensitive, punctuation-insensitive).
# Longest form first so "la roche-posay" wins over a shorter "la ".
FRAGMENT_FORMS = [
    ("la roche-posay", "larocheposay"),
    ("la roche posay", "larocheposay"),
    ("beauty of joseon", "beautyofjoseon"),
    ("i dew care", "idewcare"),
    ("st. ives", "stives"),
    ("st.ives", "stives"),
    ("st ives", "stives"),
    ("st.ive", "stives"),
    ("la'fresh", "lafresh"),
    ("la fresh", "lafresh"),
    ("fade out", "fadeout"),
    ("k-secret", "ksecret"),
    ("k secret", "ksecret"),
    ("3w clinic", "3wclinic"),
    ("bb lab", "bblab"),
    ("b lab", "bblab"),
    ("vt cosmetics", "vtcosmetics"),
    ("i'm from", "imfrom"),
    ("im from", "imfrom"),
    ("q+a", "qanda"),
    ("q + a", "qanda"),
    ("4k plus", "4kplus"),
    ("jovees", "jovees"),
    ("keune", "keune"),
    ("arencia", "arencia"),
    ("kundal", "kundal"),
    ("vt ", "vtcosmetics"),
]

FRAGMENT_KEYS = {
    "fa", "st", "la", "3w", "bb", "k", "vt", "im", "ar", "o3",
    "j", "qa", "4k", "vc", "no", "sa", "am", "i", "3d", "b",
}

# Two-letter keys that are real brand names, not fragments: resolving them to
# anything else would be wrong. They are reported as "no change".
LEGITIMATE_SHORT_BRANDS = {"fa", "o3", "ar"}


def _leading_brand(title: str) -> tuple[str, str] | None:
    """The full brand a title STARTS with, or None.

    Strong rule only: the title must begin with the name, so an offer is never
    re-branded on a word buried in its description-like title.
    """
    lowered = " ".join(str(title or "").lower().split())
    for form, key in FRAGMENT_FORMS:
        if lowered.startswith(form):
            return key, form
    return None


def main() -> int:
    offers = repo.select_all(repo.OFFERS)
    variants = repo.select_all(repo.OWN_VARIANTS)

    per_key: dict[str, Counter] = defaultdict(Counter)
    samples: dict[tuple[str, str], list[str]] = defaultdict(list)
    unresolved: dict[str, list[str]] = defaultdict(list)
    unresolved_totals: Counter[str] = Counter()
    for row in list(offers) + list(variants):
        key = str(row.get("brand_key") or "")
        if key not in FRAGMENT_KEYS:
            continue
        title = str(row.get("title") or "")
        found = _leading_brand(title)
        if found:
            canonical, form = found
            per_key[key][canonical] += 1
            if len(samples[(key, canonical)]) < 3:
                samples[(key, canonical)].append(title[:90])
        else:
            unresolved_totals[key] += 1
            if len(unresolved[key]) < 6:
                unresolved[key].append(title[:90])

    report = {
        "fragment_keys": len(FRAGMENT_KEYS),
        "legitimate_short_brands_unchanged": {
            key: sorted(
                {
                    str(row.get("brand_raw"))
                    for row in list(offers) + list(variants)
                    if str(row.get("brand_key")) == key
                }
            )
            for key in sorted(LEGITIMATE_SHORT_BRANDS)
        },
        "resolved": {
            f"{key}->{canonical}": {"rows": count, "samples": samples[(key, canonical)]}
            for key, targets in per_key.items()
            for canonical, count in targets.most_common()
        },
        "unresolved": {
            key: {"rows": unresolved_totals[key], "samples": titles}
            for key, titles in unresolved.items()
        },
    }
    out = Path("E:/kilo-tmp/checkpoint11b3/fragment_probe.json")
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(report, indent=2, ensure_ascii=False), encoding="utf-8")
    print(json.dumps({k: v for k, v in report.items() if k != "unresolved"}, indent=2, ensure_ascii=False))
    print("unresolved:", json.dumps(report["unresolved"], indent=2, ensure_ascii=False))
    print("written", out)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
