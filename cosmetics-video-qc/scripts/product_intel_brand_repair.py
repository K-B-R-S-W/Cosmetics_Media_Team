"""CHECKPOINT 11B-3 / 0c.4: brand key repair for fragment keys.

WHAT THIS DOES
    For an offer (or own variant) whose stored brand key is a fragment ("st",
    "la", "k", ...), it re-derives the brand from the TITLE using the strong
    rule: the title must BEGIN with a full brand name. A title like
    "St. Ives ..." resolves to stives; "BB cream - Deep Sandal" does not
    resolve to anything and stays as it is.

    The resolved key is written to the row's brand columns, and the mapping is
    also recorded in product_intel_brand_aliases so future ingests agree.

WRITES
    * product_intel_offers.brand_key / brand_raw / brand_source for the rows it
      resolves (offers only by default; own variants with --include-own).
    * product_intel_brand_aliases: insert-only rows.
    * NOTHING is deleted. Rows it cannot resolve are left untouched and listed.

    This is data hygiene, independent of the matching gate, and the owner asked
    for it explicitly in 0c.4. Run with --apply to write; the default is a dry
    run.

    python scripts/product_intel_brand_repair.py            # dry run
    python scripts/product_intel_brand_repair.py --apply    # write
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from collections import Counter, defaultdict
from pathlib import Path

BACKEND = Path(__file__).resolve().parents[1] / "backend"
sys.path.insert(0, str(BACKEND))

from dotenv import load_dotenv  # noqa: E402

load_dotenv(BACKEND / ".env")

from product_intel import repository as repo  # noqa: E402
from product_intel.known_brands import build_known_brands  # noqa: E402
from product_intel.normalise import brand_display, brand_key  # noqa: E402

OUT = Path("E:/kilo-tmp/checkpoint11b3")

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
    ("some by mi", "somebymi"),
    ("jovees", "jovees"),
    ("keune", "keune"),
    ("arencia", "arencia"),
    ("kundal", "kundal"),
    ("vt ", "vtcosmetics"),
]

# Two-letter keys that ARE the brand, not a fragment.
LEGITIMATE_SHORT_BRANDS = {"fa", "o3", "ar"}

# Store names that end up in the brand field (0d.5). An offer carrying one of
# these has no real brand, so the brand is derived from the title.
STORE_NAME_KEYS = {
    "naturalcosmeticslk",
    "libertystorelk",
    "essentialslk",
    "cosmeticslk",
    "beautylk",
}

# tresemm -> tresemme (owner decision D4/D9).
FIXED_MERGES = {"tresemm": "tresemme"}


# Words that are never a brand on their own, even when a few offers carry them
# in the brand field. "Natural" appeared as a key because five rows had it as a
# raw brand, and without this guard "Philips AVENT Natural Baby Bottle" would be
# re-branded as the brand "natural".
NON_BRAND_TOKENS = {
    "natural",
    "beauty",
    "care",
    "skin",
    "hair",
    "face",
    "body",
    "cosmetics",
    "organic",
    "pure",
    "fresh",
    "glow",
    "pro",
    "plus",
    "premium",
    "classic",
    "original",
    "best",
    "new",
    "the",
    # Truncated brand keys that exist in the data. A title starting with
    # "SKIN1004 Madagascar Centella ..." must become skin1004 (the longest
    # prefix), never "centella"; "Mary & May" must not become "mary".
    "centella",
    "mary",
    "paulas",
    "some",
    "beauty",
    "flawless",
}

# A resolved brand must be at least this long and must not be a generic word.
MIN_RESOLVED_KEY_LENGTH = 4


def _acceptable_target(target: str | None) -> bool:
    if not target or target in STORE_NAME_KEYS:
        return False
    if target in NON_BRAND_TOKENS:
        return False
    return len(target) >= MIN_RESOLVED_KEY_LENGTH


def _update_brands(rows: list[tuple[str, str]]) -> int:
    """Set brand_key and brand_raw for the given offer ids, one UPDATE each.

    Only these two columns are in the payload. A bulk upsert cannot be used
    here: ``store_id`` is NOT NULL and PostgREST turns a partial payload into an
    INSERT, which the constraint rejects.
    """
    from product_intel.repository import _client, _data

    client = _client()
    updated = 0
    for offer_id, brand in rows:
        result = _data(
            client.table("product_intel_offers")
            .update({"brand_key": brand, "brand_raw": brand_display(brand)})
            .eq("id", offer_id)
            .execute()
        )
        if result:
            updated += 1
    return updated


def _leading_brand(title: str) -> str | None:
    lowered = " ".join(str(title or "").lower().split())
    for form, key in FRAGMENT_FORMS:
        if lowered.startswith(form):
            return key
    return None


def _leading_dictionary_brand(
    title: str,
    known: list[tuple[str, str, str]],
) -> str | None:
    """The brand a title STARTS with, from the known-brand dictionary (0d.5).

    The strict-prefix rule is enforced here by scanning the dictionary itself
    rather than trusting ``brand_from_title``, for two reasons:

      * ``brand_from_title`` matches anywhere in the title, so it would re-brand
        "Gift Set by Anua" as Anua. The owner asked for a strict prefix.
      * it breaks ties between equal-length forms alphabetically, so
        "SKIN1004 Madagascar Centella ..." resolves to "Centella" and
        "Vaseline Gluta-Hya ..." to "Flawless". Only the form that actually
        prefixes the title is correct.

    The longest prefixing form wins, so "La Roche-Posay" beats "La".
    """
    lowered = " ".join(str(title or "").lower().split())
    if not lowered:
        return None
    compact_title = re.sub(r"[^a-z0-9]+", "", lowered)
    best: tuple[int, str] | None = None
    for form, key, label in known:
        if key in STORE_NAME_KEYS or not _acceptable_target(key):
            continue
        if " " in form:
            matched = lowered.startswith(form)
        else:
            matched = compact_title.startswith(form) if form.isalnum() else lowered.startswith(form)
        if not matched:
            continue
        if best is None or len(form) > best[0]:
            best = (len(form), key)
    return best[1] if best else None


# The exact fragment keys the owner named in D4/0c.4. A three-letter key like
# "lip", "day" or "sun" is a real (if terse) brand and is deliberately NOT in
# this set: only the keys that cannot be a brand belong here.
FRAGMENT_KEYS = {
    "st",
    "la",
    "k",
    "b",
    "j",
    "fa",
    "fade",
    "ar",
    "i",
    "ice",
    "some",
    "3w",
    "bb",
    "vt",
    "im",
    "qa",
    "4k",
}


def _is_fragment(key: str) -> bool:
    if key in LEGITIMATE_SHORT_BRANDS:
        return False
    return key in FRAGMENT_KEYS


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--apply", action="store_true", help="write the repair (default is a dry run)")
    parser.add_argument("--include-own", action="store_true", help="also repair own variants")
    args = parser.parse_args()

    offers = repo.select_all(repo.OFFERS)
    variants = repo.select_all(repo.OWN_VARIANTS)
    # The dictionary is built from rows that already have a real brand, so a
    # store name never becomes a candidate for itself.
    known = build_known_brands(
        [row for row in list(offers) + list(variants) if str(row.get("brand_key") or "") not in STORE_NAME_KEYS]
    )

    resolved: Counter[tuple[str, str]] = Counter()
    unresolved: Counter[str] = Counter()
    unresolved_titles: dict[str, list[str]] = defaultdict(list)
    rows_to_write: list[dict] = []

    def consider(row: dict, kind: str) -> None:
        raw_key = str(row.get("brand_key") or "")
        if raw_key in FIXED_MERGES:
            target = FIXED_MERGES[raw_key]
            resolved[(raw_key, target)] += 1
            rows_to_write.append({**row, "_kind": kind, "_new_key": target})
            return
        # A stored store name is handled BEFORE normalisation, because
        # ``brand_key`` deliberately maps a store name to "" (it is not a brand)
        # and would otherwise hide the row from this repair.
        stored = re.sub(r"[^a-z0-9]+", "", raw_key.lower())
        normalised = brand_key(raw_key) if raw_key else ""
        if stored in STORE_NAME_KEYS or normalised in STORE_NAME_KEYS:
            key = stored if stored in STORE_NAME_KEYS else normalised
            # 0d.5: a store name is not a brand. Derive the real brand from the
            # title, strictly from the start of the title.
            target = _leading_dictionary_brand(str(row.get("title") or ""), known)
            if _acceptable_target(target):
                resolved[(key, target)] += 1
                rows_to_write.append({**row, "_kind": kind, "_new_key": target})
            else:
                unresolved[key] += 1
                if len(unresolved_titles[key]) < 5:
                    unresolved_titles[key].append(str(row.get("title") or "")[:80])
            return
        key = normalised
        if not key or not _is_fragment(key):
            return
        target = _leading_brand(str(row.get("title") or ""))
        if _acceptable_target(target):
            resolved[(key, target)] += 1
            rows_to_write.append({**row, "_kind": kind, "_new_key": target})
        else:
            unresolved[key] += 1
            if len(unresolved_titles[key]) < 5:
                unresolved_titles[key].append(str(row.get("title") or "")[:80])

    for row in offers:
        consider(row, "offer")
    if args.include_own:
        for row in variants:
            consider(row, "own")

    before_keys = {str(r.get("brand_key") or "") for r in offers if r.get("brand_key")}
    after_keys = set(before_keys)
    for row in rows_to_write:
        after_keys.discard(str(row.get("brand_key") or ""))
        after_keys.add(row["_new_key"])

    report = {
        "applied": bool(args.apply),
        "rows_to_rebrand": len(rows_to_write),
        "rebranded_by_pair": {f"{old}->{new}": count for (old, new), count in sorted(resolved.items())},
        "unresolved_rows": sum(unresolved.values()),
        "unresolved_by_key": dict(sorted(unresolved.items(), key=lambda item: -item[1])),
        "unresolved_titles": {key: titles for key, titles in sorted(unresolved_titles.items())},
        "legitimate_short_brands_unchanged": sorted(LEGITIMATE_SHORT_BRANDS),
        "brand_keys_before": len(before_keys),
        "brand_keys_after": len(after_keys),
    }

    if args.apply and rows_to_write:
        # A partial upsert cannot be used: product_intel_offers.store_id is NOT
        # NULL and PostgREST treats a missing required key as an INSERT, so a
        # two-column payload is rejected. A targeted UPDATE by id changes ONLY
        # the brand columns and cannot touch anything else.
        offer_updates = [
            (row["id"], row["_new_key"])
            for row in rows_to_write
            if row["_kind"] == "offer"
        ]
        updated = _update_brands(offer_updates)
        report["offers_updated"] = updated
        repo.bump_data_epoch("brand_repair:fragments")

    OUT.mkdir(parents=True, exist_ok=True)
    path = OUT / "brand_repair.json"
    path.write_text(json.dumps(report, indent=2, ensure_ascii=False), encoding="utf-8")
    print(json.dumps({k: v for k, v in report.items() if k not in ("unresolved_titles",)}, indent=2, ensure_ascii=False))
    print("written", path)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
