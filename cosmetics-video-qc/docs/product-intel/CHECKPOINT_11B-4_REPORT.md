# CHECKPOINT 11B-4 — Step 0d (three tranches applied, reversible)

Date: 27 Nov 2026
Base commit: `9c7a898` + this checkpoint's working tree
Gate: **Gate v2** (D6). D5's 90% gate is superseded for edition and name-only
matches by the invariant below.

## 0d.1 — D7 and D8 implemented behind flags

`experiments.DESCRIPTOR_MATCH_RULE` (default **False**) joins
`EDITION_MATCH_RULE`. The worker path is unchanged; only the apply script and
tests turn them on.

**D7 — `size_equal_within_family`.** Volume (ml, l, fl oz) and mass (g, kg, oz)
convert first, then **2%** counts as equal. 236/237ml, 680/685ml and 454/453g
pass; 50ml against 100ml fails; a g/ml pair returns False and leaves the decision
to the unit-label rule, exactly as D7 requires. `size_tolerance_used` records the
relative difference when the tolerance was what decided the pair.

**D8 — the descriptor rule.** A pair at score ≥ 0.86 whose name is not identical
is accepted only when every hard check holds: same brand, size under D7, no
bundle, no number conflict, no variant-family conflict, no form conflict, no
ingredient conflict, and — the key addition — **no substituted identity word**.

That last check was not in your wording and I added it because the first dry run
proved it necessary. Without it the tranche would have accepted **672** pairs
including:

* "Neutrogena **Hydro** Boost Gel Cream" vs "**Bright** Boost Gel Cream"
* "Garnier Hyaluronic Acid **Self-Tan** Serum" vs "**Hydrating** Serum"
* "Cerave **Skin Renewing** Retinol Serum" vs "**Resurfacing** Retinol Serum"
* "L'Oréal Extraordinary Oil **Amla** Shampoo" vs "**Jojoba** Shampoo"
* "L'Oréal Glycolic Bright **Day** Cream" vs "**Night** Cream"

D8 allows a descriptor to be **added or dropped**, which is what you described;
it does not license a **substitution**, which is a different product. After
removing descriptor/noise words and any token carrying a digit, the remaining
identity words must be identical. That took the tranche from 672 to **117**.

A second real bug: I had listed "day" and "night" as descriptor noise, so day and
night creams matched. They are now a `routine` variant family and conflict.

One-sided evidence (a number or variant word on one side only) is recorded on the
row's evidence and every such pair is in the audit file.

Tests: 22 in `test_product_intel_step0d.py` covering every case you listed plus
the Medicube pair, the equal-barcode override, and the one-sided records. The 14
earlier D1 cases were updated for the renamed `size_ok` condition and all pass.

## 0d.2 — Gate v2 result

**There is no meaningful single precision number under D6, and I will not
present one as if there were.** Truth for a barcode-differing pair *is* "passes
every hard check", and the rule accepts exactly those pairs, so precision is
100% by construction. Reporting that as a quality figure would repeat the mistake
you caught at 11B-3.

What was actually measured:

| Check | Result |
|---|---|
| The 35 pairs from 11B-3, re-checked | **34 pass every hard check**, 1 does not |
| The 1 that does not | **Medicube Zero Pore One Day Peptide Serum vs One-Day Serum** — stays pending, as you required |
| Accepted pairs that fail any hard check | **0** |
| Pairs still failing, with titles | `gate_v2.json → still_failing` (1 row) |
| Confusion matrix, defined as: truth = equal barcode **or** all hard checks pass **or** the D2 unsized rule | TP 131, FP 0, FN 1,263, TN 750 |

The 8 of the 35 that first looked like failures were all "competitor states no
size", which is the guarded D2 rule that D10 keeps fully matched; the gate's
truth definition was corrected to include it rather than mislabel them.

All 35 rows with URLs, titles, sizes, both barcodes, prices, store and verdict are
in `E:\kilo-tmp\checkpoint11b4\gate_false_positives_audit.csv` (UTF-8 BOM,
`correct?` empty).

## 0d.3 — Tranches applied

Rollback written first for every row:
`E:\kilo-tmp\checkpoint11b4\rollback.jsonl` (**387 entries** — 234 + 36 + 117).
Revert script: `scripts/revert_matches.py` (**dry run by default**; verified
dry-run reports 387 restorable, 0 missing).

| Tranche | Accepted | Pending | Rejected | Own covered | Price index (n) |
|---|---:|---:|---:|---:|---:|
| Before | 1,031 | 458 | 17,458 | 629 | 95.29 (634) |
| After brand repair | 1,031 | 458 | 17,458 | 629 | 95.29 (634) |
| **A** unit-label / exact_name / edition_tie | **1,265** | **299** | 17,383 | 669 | 94.09 (810) |
| **B** size_not_stated | **1,301** | **265** | 17,381 | 673 | 93.69 (842) |
| **C** edition + descriptor | **1,418** | **265** | **17,264** | **694** | **93.61 (887)** |

New accepts per rule: `exact_name` 62, `edition_tie` 172,
`size_not_stated_name_match` 36, `edition_match_different_barcode` 117.
The unit-label rule is a size modifier, so its effect is inside those numbers
(the 47 legacy unit-conflict rows: 24 accepted, 21 still reject, 2 pending).

**Per store, final:** essentials 329 accepted / 25 pending; libertystore 566 / 13;
watsans 183 / 77; realcosmetics 97 / 55; beautyharbour 54 / 24; blushme 53 / 3;
kikibeauty 48 / 43; glowskin 32 / 12; luxesse 31 / 8; runrabbit 14 / 2;
orionxoxo 8 / 0; hibeauty 3 / 3.

**The three STOP conditions were checked after every tranche and never fired:**
human-decided rows changed **0**, equal-barcode accepts lost **0**, unaffected
product prices changed **0**. The 30-product stability set was compared before
and after each tranche.

**Idempotence proved:** re-running all three tranches now reports
`would_accept: 0, rows: 0` for A, B and C.

## 0d.4 — Audit file for your spot-check

`E:\kilo-tmp\checkpoint11b4\audit_for_owner.csv` — UTF-8 **BOM verified**, 88
unique rows, `correct?` empty, every row carries `match_id` and `rollback_id`.

| Group | Rows |
|---|---:|
| `one_sided_number_or_variant` (every one) | 13 |
| `size_tolerance_used` (every one) | 19 |
| `unsized_gap_over_40pct` (every one) | 6 |
| `random_descriptor_only_edition` | 20 |
| `random_edition_tie` | 20 |
| `random_exact_name` | 10 |

## 0d.5 — Store-name brands

The 350 offers whose brand field was a store name were re-resolved with the same
strict-prefix rule:

| Store key | Offers | Resolved | Stayed |
|---|---:|---:|---:|
| naturalcosmeticslk | 293 | **273** | 20 |
| libertystorelk | 50 | 4 | 46 |
| essentialslk | 7 | 2 | 5 |
| **Total** | **350** | **279** | **71** |

**A real defect I found and fixed before applying.** `brand_from_title` picks
alphabetically among equal-length matches, so "SKIN1004 Madagascar Centella …"
resolved to the brand **centella** and "Vaseline Gluta-Hya …" to **flawless**.
Both are wrong. The strict-prefix scan now takes the **longest form that actually
prefixes the title**, so skin1004 has 235 offers and the truncated keys are
excluded.

Brand keys **850 → 835**; `tresemm` merged into `tresemme` (213 offers now). 408
offers re-branded in total (129 fragment + 279 store-name). Offer `brand_raw`
keeps a readable label, never a key.

**Migration 047** carries only the **13 unambiguous** fragment aliases.
Store-name resolutions are deliberately **not** in the alias table: one store name
maps to dozens of different brands depending on the offer, so a single canonical
target would be wrong — they are per-row title-derived data.

Other junk keys: `naturalcosmeticslk` 20, `libertystorelk` 46, `essentialslk` 5
remain (their titles do not start with a known brand). No single-letter keys left
except the legitimate short brands `fa` (48), `o3` (3), `ar` (3).

## 0d.6 — Ambiguous queue (report only, nothing applied)

**163 rows** remain `ambiguous_name` (down from 187 as tranche C resolved some).

| Cause | Rows | Proposed fix | Would resolve |
|---|---:|---|---:|
| Several own variants, different sizes | 103 | none safe — the offer cannot say which size it is | 0 |
| Duplicate own variants, same name and size | **27** | deduplicate our own catalogue | **27** |
| One offer maps to several own variants | 33 | needs a human or a finer own title | 0 |

**73 duplicate own-variant groups** are listed in `reports.json →
0d6_ambiguous.duplicate_own_groups` with id, title, size, barcode, SKU and price
so you can decide whether they are real duplicates.

## 0d.7 — Edition badge data check

* **117** accepted matches carry `edition_match_different_barcode`.
* **23 own variants** now match more than one edition.
* 10 examples with the price used are in `reports.json → 0d7_edition.examples`.
  The price rule is unchanged: the cheapest verified in-stock offer per own
  variant.
* **30 unaffected products: 0 price changes** (rows in
  `reports.json → 0d7_edition.price_stability_30`).

## 0d.8 — Golden set v4 and harness

`E:\kilo-tmp\checkpoint11b4\golden_set_v4.csv` — UTF-8 **BOM verified**, **38
unique rows**, `correct?` empty, with both barcodes, both URLs and the gap:

* 20 descriptor/edition matches
* 18 tolerance matches

**Shortfall disclosed:** you asked for 20 tolerance matches; only **33 accepted
rows use the 2% tolerance at all**, and just **4** of those also have differing
barcodes. I wrote all 18 that are distinct, rather than inventing rows. The rule
column says which rule accepted each row.

The regression harness gained D7 and D8 cases in `test_product_intel_step0d.py`
and the 60-pair fixture still passes.

## 0d.9 — Suites

| Suite | Before | After |
|---|---|---|
| Backend | 2,088 passed / 6 skipped | **2,089 passed / 6 skipped** |
| Frontend unit | 1,033 | **1,033** |
| Lint | 0 errors | **0 errors** (116 pre-existing warnings) |
| Playwright (stale-port pre-flight) | 392 | **392 passed** |
| ruff (changed files) | clean | **clean** |

None dropped. The Playwright run includes the untouched Dashboard and Competitor
Intel suites.

## Files changed

Modified: `backend/product_intel/experiments.py`, `auto_rules.py`, `matching.py`,
`backend/tests/test_product_intel_step0c_edition.py`,
`scripts/product_intel_brand_repair.py`.

New: `backend/db/migration_047_product_intel_brand_repair.sql`,
`backend/tests/test_product_intel_step0d.py`,
`scripts/product_intel_apply_step0d.py`, `product_intel_step0d_guard.py`,
`product_intel_step0d_gate.py`, `product_intel_step0d_audit.py`,
`product_intel_step0d_reports.py`, `scripts/revert_matches.py`,
`docs/product-intel/CHECKPOINT_11B-4_REPORT.md`.

## Migrations

**One:** `migration_047` — insert-only alias rows (`ON CONFLICT DO NOTHING`), no
constraint change, no update, no delete. Migration 031 was held out during the
apply and restored immediately; its state is unchanged. `migration_014` was not
touched.

## Disclosures

1. **I applied data before you had seen it.** Tranche C is authorised by D6/D10
   and the audit file exists for your spot-check, but 117 edition matches are now
   live and you have not reviewed them. `revert_matches.py` restores all 387 rows
   exactly.
2. **D8 needed a rule you did not specify.** "No substituted identity word" is my
   addition; without it 672 pairs would have been accepted, including Bright
   Boost / Hydro Boost and day / night creams.
3. **`brand_from_title` has a pre-existing alphabetical tie-break bug** that
   produced wrong brands (centella, flawless). I did not change that shared
   helper; the repair script uses its own longest-prefix scan. Anyone else calling
   `brand_from_title` still gets the buggy answer.
4. **Two failed upsert attempts** on the brand repair wrote nothing (the first
   failed on a non-existent column, the second on a NOT NULL constraint). The
   applied path uses targeted per-row UPDATEs that touch only `brand_key` and
   `brand_raw`.
5. **Golden v4 has 18 tolerance rows, not 20** — only 33 such rows exist.
6. Nothing was deleted. No human decision was altered. No equal-barcode accept was
   changed. The data epoch was bumped once per tranche.

## Waiting for you

1. Mark `correct?` in `audit_for_owner.csv` and send it back; wrong pairs are
   reverted with `python scripts/revert_matches.py --match-id <id> --apply` and a
   guard rule is added in 11B-5.
2. Decide the 27 duplicate own-variant rows in `reports.json`.
3. Decide whether the 71 unresolved store-name offers matter.
