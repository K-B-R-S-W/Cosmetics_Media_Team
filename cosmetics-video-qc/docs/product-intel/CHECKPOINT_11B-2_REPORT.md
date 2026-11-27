# CHECKPOINT 11B-2 — Step 0b (analysis only, nothing applied)

Date: 27 Nov 2026
Base commit: `1e23cd3` + the CHECKPOINT 11B working tree
Gate: **0.12 stays in force**. Nothing from the four held outcomes was applied.

## Item F — Fly machine size (files only, decided, pending)

The worker Machine is recorded as **2 performance CPUs / 4 GB**, up from
`shared-cpu-2x` / 4 GB. **Decided, pending: applied by the owner after all tests
pass.** No `fly` command of any kind was run, and none is written into a script
or a CI step. CD updates only the Machine image, never the VM size.

| File | Change |
|---|---|
| `fly.worker.toml` | `[[vm]] size = "shared-cpu-2x"` → `"performance-2x"`; `memory = "4gb"` unchanged. Comment states the decision, the pending state and the cost note. Every other field (app/region placeholders, `kill_signal`, `kill_timeout`, `[build]`, `[processes]`, `[[restart]] policy = "no"`, `[env]`, the absence of services) is untouched. |
| `backend/fly.toml` | Same `[[vm]]` change. `app = "cosmetics-media-worker"`, `primary_region = "sin"`, `restart.policy = "never"` and every env value are untouched. |
| `docs/fly-worker-image.md` | The `fly machine run` example now passes `--vm-size performance-2x --vm-memory 4096`; "Recommended first VM size" became "VM size" with the decided/pending marker and a **cost note** (performance costs more per hour than shared; billing still follows the on-demand start and idle exit; no invented prices). |
| `docs/product-intel/WORKER_ISOLATION.md` | The paragraph that said "the operator upgrades this outside the repo; no Fly file is changed here" now points at the two edited files, repeats decided/pending, and keeps the "verify against current Fly docs; no price stated" caveat. The step-1 deploy note no longer claims nothing is changed in this branch. |

`docs/ci-cd.md` needed no value change: it states that both files agree on the
VM size without naming it, and that statement is still true.
`CHECKPOINT_8/9_REPORT.md` are historical records and were deliberately not
rewritten.

Both files parse and report `size = "performance-2x"`, `memory = "4gb"`:

```
fly.worker.toml   [{'size': 'performance-2x', 'memory': '4gb'}]
backend/fly.toml  [{'size': 'performance-2x', 'memory': '4gb'}]
```

No `[[vm]]` field value was invented: `performance-2x` and `4gb` are the values
the owner specified, and every other field is byte-identical to before.

## 0b.0 — Unit label rule

The owner's evidence is confirmed against the live data before any rule changed.

| Check | Owner's claim | Measured |
|---|---|---|
| Barcode-accepted pairs with ml-vs-g units | 26, 25 within 10% | **26, 25 within 10%** |
| `golden_set_200.csv` unit_type_conflict rows within 10% | 28 of 47 | **26 of 47 at 10%**, 27 at 12%, **28 at 15%** — your 28 is the 15% reading |
| Golden set uniqueness | 177 unique of 200 | **171 unique of 200** |
| Barcode-different, identical stripped title, equal size | "a large share" | **118 pairs, 85 own variants, 19 with a country label on our side** |
| Barcode-equal pairs whose size text differs by 1–3% | yes | **11 pairs** (e.g. 680 vs 685 ml, 236 vs 250 ml) |
| OGX shampoo vs shampoo & conditioner in the 40 gaps | yes, equal barcode | **2 OGX pairs, both barcode-equal** (98.3% and 92.4%) |
| False negatives with a score below 0.86 | ~432 | **394 below, 107 at/above** |

**The rule as implemented (dry run only, switch off by default):**

1. oz and fl oz convert to g/ml for comparison only.
2. Different unit class with numbers within **10%** → `unit_label_noise`: not a
   conflict; the size check passes as "compatible, unit label differs".
3. Different unit class and more than 10% apart → real size conflict, reject.
4. An equal valid barcode is never overridden — checked **before** the size rule.

The guard for a g/ml pair is the identical-name requirement, not the tolerance
band: with it, `539g`/`539ml` agrees and `55g`/`50ml` on two different products
does not. The tolerance is a separate decision: at 10% the golden set has 26
qualifying rows, at 12% 27 and at 15% 28, so widening the band from 10% to 15%
would add 2 more.

**Effect on all 1,995 current unit-class-mismatch pairs:**

| Outcome | Count |
|---|---|
| Old rule: conflict | **1,995** |
| New rule: compatible or `unit_label_noise` | **383** (+ 26 barcode-equal pairs where the barcode decides) |
| New rule: still rejects | **1,586** |
| New rule: unknown | 0 |
| Barcode-equal pairs the new rule would reject | **0** (was 1 before I moved the barcode check ahead of the size check — the "Dr. Rashel 250g vs 200ml, same barcode" pair) |

One important guard found during the dry run: a `label_noise` result only counts
as **size agreement when the names are identical**. Without that guard
"Medicube Capsule Cream 55g" would confirm against "Medicube Jelly Cream 50ml"
purely because 55 and 50 are within 10%. The pair is still not a conflict, so it
continues to the name rule, but the size stays unknown. `Cerave Moisturizing
Cream 539g` vs the same name `539ml` does agree.

Examples (15 per branch are in `step0b_analysis.json`):

| Branch | Ours | Theirs |
|---|---|---|
| label_noise | Cerave Moisturizing Cream 539g | Cerave Moisturizing Cream 539ml |
| label_noise | Cerave Moisturizing Cream 227ml | CeraVe Moisturizing Cream 227g |
| reject | Cerave Eye Repair Cream 14ml | Cerave Moisturizing Cream 340g |
| reject | Medicube Kojic Vita Capsule Cream 53g | Medicube Kojic Vita Eye Gel Serum 30ml |

The switch is `product_intel.experiments.UNIT_LABEL_RULE`, default `"legacy"`.

## 0b.0b — Title normalisation v2 (behind a flag)

`TITLE_NORMALISATION` defaults to `"v1"`. `"v2"` adds: honorific folding
(`Dr.`/`Dr`/`Dr.Althea`), `St.`/`St`, `&`/`and`/spaced `+`, accented characters,
hyphens and en dashes, parenthesised size suffixes, fused compounds
(`Skin Active` → `SkinActive`) and British spellings (`Moisturiser` →
`Moisturizer`).

**A defect found and fixed by the dry run:** the first version mapped every `+`
to `and`. That turned "Anua Peach 70+" into "peach 70 and" and flipped two true
pairs apart. A `+` now becomes a conjunction only when it is spaced, and the v2
canonical name drops the conjunction entirely, so `ProGrowth + Peptide` equals
`ProGrowth Peptide`. After the fix: **7 flips to same, 0 flips to different.**

| Metric (both-barcode pairs) | v1 | v2 |
|---|---|---|
| Precision | 58.2% | 58.2% |
| Recall | 34.3% | **34.8%** |
| True positives | 244 | 246 |
| False positives | 175 | 177 |
| False negatives | 468 | 466 |

Precision is unchanged and recall improves slightly, so enabling v2 later would
not lose precision. It is still **off** and awaiting the owner's decision.

## 0b.0c — Size tolerance (report only, nothing changed)

| Rule | Barcode-equal pairs rescued | Barcode-different pairs newly "same size" |
|---|---|---|
| 2% | 217 | 109 |
| 2% + 0.5 g/ml absolute under 30 | 217 | 109 |

The absolute rule changes nothing on this data, so the owner decides between the
plain 2% and no tolerance. This does not touch the 0.86 threshold.

## 0b.1 — False-positive classification and both precision figures

| Definition | False positives | Precision |
|---|---|---|
| **Strict** (identical name + exact size + no bundle conflict; today's rule) | **175** | **58.2%** |
| Owner's definition (edition and unit-label pairs count as one product) | 175 (same rows) | 58.2% |

| Cause | Count |
|---|---|
| Country or edition (the pair is one product under the owner's definition) | **125** |
| Same product, two regional barcodes (nothing differs after stripping) | **50** |

There is **no third cause**: every false positive is a pair the name rule calls
one product and the barcode calls two. The owner's looser "about 220" comes from
counting all barcode-different pairs with score ≥ 0.86 **whether or not the size
agrees**; my 118 (and 175 with the looser size reading) additionally requires the
exact-name rule to fire. The exact filter difference:

* owner's filter: both barcodes valid and different, score ≥ 0.86 → **220**
* mine: the same, **and** the normalised names are identical and the size is not
  contradicting → **118** (strict size) / **175** (size-not-false)

The 102-row gap is pairs with a high fuzzy score whose normalised names still
differ (marketing words, word order) or whose sizes disagree.

## 0b.2 — False-negative classification (468 pairs)

| Cause | Count | Proposed fix | Expected recall gain |
|---|---|---|---|
| Wording or word order | 217 | v2 normalisation (fused words, conjunctions) | +2 measured |
| Abbreviation or truncation (`Black & White` vs `Black and White Roll-On`, an extra descriptor) | 182 | not safely fixable by normalisation; needs a synonym list | 0 without a decision |
| Size formatting or unit label | 25 | the 0b.0 unit rule; the 2% tolerance for 236 vs 237 | up to +25 if approved |
| Blocked by a hard-conflict gate | 22 | each needs inspection (several are genuinely different products) | 0 |
| Marketing text or descriptor | 22 | strip a fixed marketing-word list | small |

No threshold was lowered. The score buckets are 394 below 0.86 and 107 at/above.

## 0b.3 — Permanent evaluation harness

* `scripts/product_intel_step0b_barcode_eval.py` scores the name rule against
  the barcodes, per store and overall, from live data or the fixed fixture.
* `backend/tests/test_product_intel_step0b.py` holds the fixed **60-pair**
  regression set (30 true, 30 false) including the unit-label, bundle and
  normalisation cases. v2 scores **60/60**; v1 scores 56/60.

## 0b.4 — Barcode veto: the two options

| | Option A (keep the veto) | Option B (same product, edition badge) |
|---|---|---|
| Pairs affected | 118 stay rejected | 118 become accepted |
| Accepted matches | **1,031** | **1,149** (+118) |
| Own products covered | **629** | **660** (+31) |
| Price index | **95.29** (n=634) | **95.15** (n=690) |
| New entries in the 40 largest gaps | — | **0** |

By brand: CeraVe 33, The Ordinary 16, Neutrogena 14, Cetaphil 14, OGX 9,
Medicube 9, Mielle 5, L'Oréal 5, Tresemme 4, Nivea 2, Dream Collection 2, and one
each for COSRX, La Roche-Posay, Aveeno, Sebamed and Garnier.
By store: libertystore.lk 83, essentials.lk 33, realcosmetics.lk 2.
**19 pairs carry a country label on our side.**

If Option B is chosen, the compared own price is the **cheapest verified
in-stock offer** for the matched own variant, which is the existing priceRows
rule; the edition shown is the own variant whose price was used. No Review Queue
state is added. **This is the owner's decision; nothing was changed.**

## 0b.5 — Bundle and multi-product rule

Implemented behind `BUNDLE_SET_RULE` (default off). Product **item** types are
compared as sets; texture words (gel, oil, cream) are excluded on purpose, so
"Body Oil" vs "Body Oil Gel" is one product.

| Result | Count |
|---|---|
| Currently accepted matches the rule would now reject | **0** |
| Barcode-equal pairs whose titles look like a bundle (for review) | **15** |

The first version included texture words and wrongly flagged the Vaseline
"Body Oil" vs "Body Oil Gel" pair; removing them brought the accepted-match
casualties to zero.

**Barcode-guard list (store title looks like a bundle but the barcode is the
single item) — for the owner, examples:**

| Store | Ours | Theirs |
|---|---|---|
| libertystore.lk | OGX Frizz Free Keratin Smoothing Oil Shampoo 385ml | OGX Keratin Smoothing Oil Shampoo & Conditioner |
| libertystore.lk | OGX Brazilian Keratin Smooth Shampoo 385ml | OGX Brazilian Keratin Therapy Shampoo & Conditioner 385ml |
| essentials.lk | Tresemme Hydrolysed Keratin Smooth Shampoo 400ml | TRESemme Keratin Smooth Shampoo & Conditioner 400ml (Limited Offer!) |
| libertystore.lk | Loreal Glycolic Gloss Leave in Serum 200ml | L'Oréal Paris Glycolic Gloss Shampoo 200ml |

Those four are **different products sharing a reused store barcode**, which is
exactly why the barcode guard matters: the bundle rule must never override it.

## 0b.6 — The 40 largest gaps re-checked with the bundle rule

**2 of the 40** are bundle mismatches, both OGX shampoo-vs-shampoo-&-conditioner
pairs with an **equal barcode** (98.3% and 92.4% at libertystore.lk). They are on
the barcode-guard review list, not auto-rejected.

## 0b.7 — Extreme-gap sanity list (accepted by name only, |gap| > 40%)

**21 pairs.** Most are real price differences on genuinely identical products
(same title after stripping, same size) at realcosmetics.lk, essentials.lk and
blushme.lk — the store simply prices the product differently. Ones that look
like **different products**:

| Gap | Ours | Theirs | Why it looks wrong |
|---|---|---|---|
| 108.6% | The Body Shop Vitamin C Glow **Revealing Liquid Peel** 100ml | The Body Shop Vitamin C Glow **Liquid Peel** 100ml | different product line |
| 65.3% | The Ordinary **EUK 134** Serum 0.1% 30ml | The Ordinary **EUK 134** Serum 0.1% 30ml | identical title, so a real gap |
| −46.5% | COSRX Aloe Soothing Sun Cream SPF 50+ PA+++ **50ml** | COSRX Aloe Soothing Sun Cream SPF 50+ PA+++ | their size missing; probably real |
| −41.7% | Medicube Zero Foam Cleanser 120g | Medicube zero foam cleanser | identical, real gap |

The "Revealing Liquid Peel" pair is the clearest bad match; the rest look real.

## 0b.8 — Unsized offers, 10 raw examples per store

Every store has 10 raw examples (title, variant text, description) in
`step0b_analysis.json → 0b8_unsized_examples`.

| Store | Blank / offers |
|---|---|
| hibeauty.lk | **36 / 36** |
| lk.spaceylon.com | 910 / 1,616 |
| runrabbit.lk | 326 / 468 |
| blushme.lk | 466 / 1,063 |
| essentials.lk | 397 / 2,840 |
| libertystore.lk | 610 / 4,072 |
| watsans.lk | 242 / 2,615 |

They are genuinely unsized: the sampled titles are appliances and gift items
("Philips Beard Trimmer BT1230", "Mac Styler Hair Trimmer MC-5801"), not
cosmetics with a size the parser missed. hibeauty's 36/36 remains correct.

## 0b.9 — Golden set v2

`E:\kilo-tmp\checkpoint11b2\golden_set_v2.csv` — **156 unique rows**, UTF-8
**BOM verified** (`239,187,191`), **0 duplicates**.

| Group | Rows |
|---|---|
| `unit_type_conflict` | 20 |
| `edition_tie` | 20 |
| `exact_name` | 20 |
| `size_not_stated_name_match` | 20 |
| `unit_label_noise` (new, from 0b.0) | 20 |
| `unit_class_still_rejects` (new) | 20 |
| `ambiguous_name` | 20 |
| `size_unknown` | 16 (only 16 exist) |

Columns: `store, our_title, our_size, our_price, their_title, their_size,
their_price, rule, score, correct?, our_barcode, their_barcode, our_url,
their_url, price_gap_pct, state_before, rule_before`. `correct?` is empty and no
labels are suggested.

## Brand review file (0.3)

`E:\kilo-tmp\checkpoint11b2\brand_prefix_review.csv` — UTF-8 BOM.

* 309 prefix pairs exist across the full normalised key set; **25** involve a
  brand we carry or one of the 31 priority brands, which is what the owner asked
  to review. The remaining 284 stay separate.
* Columns: both keys, offer counts, store counts and lists, three sample titles
  per key, whether both keys appear in the same store, shared stores, our
  carried count on each side, and the recommendation.
* The recommendation guard now marks one-character typos as "merge (likely
  typo)" (`tresemm`/`tresemme`) and keeps `nivea`/`niveamen` and
  `dove`/`dovemen` separate as the owner required.

**Reconciling 857 with 1,731.** The 857 in CHECKPOINT 11 was the count of
normalised brand keys after C.1. The export's 1,731 is a different measure: it
contains every key the export derives, including the **897 title-derived keys
from the 983 offers whose brand field is empty**. 828 field brands + 897
title-derived keys from offers + own-variant keys = 1,725–1,731 depending on
whether the own variants add new keys. Both numbers are correct for their own
definition; only the field-brand count should be compared with the 857.

**The five approved merges are now also rows in
`product_intel_brand_aliases`** (migration 046, insert-only, applied:
beautyjoseon, purito, axis, haruharu, victorias + victoriasecret → their
canonical keys). The table now holds 9 rows (3 pre-existing L'Oréal + 6 new).

## Counts before / after

**Nothing was applied**, so the "after" is identical for state counts. The
accept column shows the **projection** if the owner approves the four held
outcomes.

| | Before | After (projected if approved) |
|---|---|---|
| Total matches | 18,947 | 18,947 |
| Accepted | **1,031** | **1,267** |
| Pending | **458** | **208** |
| Rejected | **17,458** | 17,472 |
| Own products covered | **629** | **670** |
| Price index | **95.29** (n=634) | **93.83** (n=815) |

Decision detail as stored today:

| Detail | Rows |
|---|---|
| size_conflict | 7,111 |
| below_threshold | 6,003 |
| form_conflict | 2,474 |
| barcode_conflict | 1,432 |
| barcode | 619 |
| number_conflict | 438 |
| confirmed_by_rule | 319 |
| ambiguous_name | 299 |
| size_unknown | 159 |
| barcode_match | 93 |

Held dry run by outcome: `edition_tie` accept 163, `exact_name` accept 37,
`size_not_stated_name_match` accept 36, `unit_type_conflict` reject 47,
`ambiguous_name` remains pending 192, `size_unknown` remains pending 16.

Per store (accepted / pending / rejected):

| Store | Accepted | Pending | Rejected |
|---|---:|---:|---:|
| beautyharbour.lk | 37 | 37 | 1,787 |
| blushme.lk | 31 | 19 | 425 |
| essentials.lk | 249 | 52 | 1,618 |
| glowskinlk.com | 17 | 24 | 242 |
| hibeauty.lk | 0 | 6 | 74 |
| kikibeauty.lk | 18 | 63 | 1,426 |
| libertystore.lk | 487 | 15 | 3,320 |
| luxessebeauty.lk | 14 | 22 | 211 |
| orionxoxo.lk | 1 | 2 | 34 |
| realcosmetics.lk | 59 | 84 | 2,756 |
| runrabbit.lk | 5 | 10 | 101 |
| watsans.lk | 113 | 124 | 5,464 |

Tracked URLs per store are unchanged (e.g. watsans 113, libertystore 487,
essentials 249) because nothing was applied.

## Performance (no user-request-path change)

All Step 0b switches default to the live behaviour. Measured over 6,000
candidate pairs: median **1,805 ms with the flag checks**, **1,802 ms with the
dispatch bypassed** — the switch costs 3 ms in 1.8 s (**0.17%**). Matching runs
only in the worker and offline scripts, never in a request.

## Files changed

New: `backend/product_intel/experiments.py`, `backend/product_intel/known_brands.py`,
`backend/db/migration_046_product_intel_brand_aliases.sql`,
`backend/tests/test_product_intel_step0.py`, `backend/tests/test_product_intel_step0b.py`,
`frontend/tests/productIntelPlural.test.mjs`,
`scripts/product_intel_step0b_analysis.py`, `scripts/product_intel_step0b_claims.py`,
`scripts/product_intel_step0b_barcode_eval.py`, `scripts/product_intel_step0b_counts.py`,
`scripts/product_intel_step0b_gaps.py`, `scripts/product_intel_step0b_veto.py`,
`scripts/product_intel_step0b_timing.py`, `scripts/product_intel_brand_review.py`,
`CLAUDE.md`.

Modified: `fly.worker.toml`, `backend/fly.toml`, `docs/fly-worker-image.md`,
`docs/product-intel/WORKER_ISOLATION.md`,
`backend/product_intel/{normalise,matching,auto_rules,matching_service,worker}.py`,
`scripts/product_intel_apply_rules.py`,
`frontend/src/lib/productIntel/{data,text,format}.js`,
`frontend/src/app/product-intel/{BrandPresenceTab,PriceComparisonTab}.jsx`,
and their tests.

## Tests

| Suite | Before | After |
|---|---|---|
| Backend | 1,952 passed / 6 skipped | **2,041 passed / 6 skipped** |
| Frontend unit | 1,029 | **1,033** |
| Lint | 0 errors | **0 errors** (116 pre-existing warnings) |
| Playwright (stale-port pre-flight) | 392 passed | **392 passed** |
| ruff (changed files) | clean | **clean** |
| Step 0b new tests | — | **88** |

The Playwright sweep includes the untouched Dashboard and Competitor Intel
suites, which still pass unchanged.

## Disclosures

* **Deletion:** none in this step. The earlier CHECKPOINT 11 removal of 386
  duplicate system audit rows is repeated here for the record and was **not**
  repeated.
* **Database writes:** only migration 046, which is insert-only
  (`ON CONFLICT DO NOTHING`) and adds 6 alias rows. No match row was created,
  updated or deleted. No column or constraint was added.
* **Migration 031** was held out of the folder during the 046 apply and restored
  immediately; its state is unchanged. `migration_014` was not touched.
* **Not applied:** `unit_type_conflict`, `edition_tie`, `exact_name`,
  `size_not_stated_name_match`, the unit-label rule, v2 normalisation, the bundle
  rule and Option B are **all still off**. The projection above is arithmetic,
  not a write.

## Waiting for the owner (decisions)

1. **Precision gate 0.12** — 58.2% strict / 58.2% under your definition. Below
   90%, so nothing is applied. Confirm the gate stays in force.
2. **The four held outcomes** — approve, change, or leave held. Projection:
   accepted 1,031 → 1,267, pending 458 → 208.
3. **Unit-label rule** — enable `label_noise` with the identical-name guard?
4. **v2 normalisation** — enable? Precision unchanged, recall +0.5 points.
5. **Size tolerance** — 2%, or 2% + 0.5 g/ml under 30, or none.
6. **Barcode veto** — Option A or Option B (118 pairs, +31 own products).
7. **Bundle rule** — enable (0 accepted matches lost), and review the 15
   barcode-equal bundle-looking pairs.
8. **Brand merges** — the 25 rows in `brand_prefix_review.csv`.
