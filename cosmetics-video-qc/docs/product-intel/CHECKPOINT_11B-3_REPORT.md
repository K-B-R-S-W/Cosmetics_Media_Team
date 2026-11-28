# CHECKPOINT 11B-3 — Step 0c (gate failed; nothing applied)

Date: 27 Nov 2026
Base commit: `18ff008` + this checkpoint's working tree
Gate threshold: **90%**, per D5. **Result: 73.5%. Nothing was applied.**

## 0c.1 — Gate recompute under D1

The 11B-2 report was self-contradictory exactly as you said: it published 58.2%
under "your definition" while calling every false positive an edition pair. The
cause was that "the name rule says same" was scored as *any* non-rejection,
including pairs the rule leaves **pending**. A pending pair is not a confirmed
match, so it cannot be a false positive. Recomputing with the predicted positive
being what the name rule actually **accepts** (barcode evidence removed) gives:

| | Strict D1 truth | Disclosure variant B |
|---|---:|---:|
| True positive | 97 | 107 |
| False positive | **35** | 25 |
| False negative | 725 | 725 |
| True negative | 1,287 | 1,287 |
| **Precision** | **73.5%** | **81.1%** |
| Recall | 11.8% | 12.9% |

Variant B counts a `size_not_stated_name_match` accept as truth, because D2
approves that rule as a full match and it cannot simultaneously fail the gate
that gates it. **Even variant B is below 90%.** Neither reading passes.

Per store (strict):

| Store | TP | FP | FN | Precision |
|---|---:|---:|---:|---:|
| essentials.lk | 26 | 16 | 223 | 61.9% |
| libertystore.lk | 69 | 19 | 492 | 78.4% |
| realcosmetics.lk | 2 | 0 | 10 | 100.0% |

**Every one of the 35 false positives, with why D1 did not cover it:**

* **19 fail `name_identical_v2`** — accepted by the 0.86 score, not the exact
  rule. The titles differ by a real word: "Anti-Dandruff" vs "1% Anti-Dandruff",
  "Total Repair 5 Restoring Conditioner" vs "Total Repair 5 Conditioner",
  "Hydra Pure 72H Conditioner" vs "Hydra Pure 72H Rehydrating Conditioner",
  "Scalp and Hair Strengthening Oil" vs "Mielle Organics … Scalp & Hair
  Strengthening Oil", "Body Oil" vs "Healthy Body Oil", "Daily Wash & Shampoo"
  vs "Daily Moisture Wash & Shampoo", "Moisturising Lotion for Normal to Dry
  Skin" vs "Moisturising Lotion Dry To Normal, Sensitive Skin", "Invisible
  fresh 72h" vs "Invisible Fresh". These are genuinely different strings; D1
  requires identical.
* **16 fail `size_equal`**, in two distinct shapes:
  * **6 are a real near-miss:** 236ml vs 237ml, 680ml vs 685ml (three
    occurrences), 237ml vs 236ml. D1 says no tolerance, so they stay out.
  * **10 are "we state a size, they state none"** (355ml, 50ml, 150ml, 30ml,
    473ml). These are the *guarded* `size_not_stated_name_match` case, **not** a
    D1 edition pair. Variant B above counts these as truth, which is why it
    reaches 81.1% instead of 73.5%.

So the false positives are not one problem: 19 are name-token differences, 6
are near-miss sizes, and 10 are the unsized case that D2 handles by a different
rule and D1 deliberately excludes.

**A normalisation bug this exposed and fixed.** One of the 20 name failures was
"Neutrogena Clear & Radiant Face Wash 200ml - **Greece**": `greece` was missing
from the country list, so the suffix survived and the pair could not match. The
country list now also carries Greece, the Netherlands, Belgium, Sweden, Norway,
Denmark, Ireland, Portugal, Austria, Brazil, Mexico, Russia, Israel, Hungary,
Romania, Czech and Finland. That moved the gate from 72.7% to 73.5% and is the
only rule change in this checkpoint.

Full rows (both titles, both sizes, both barcodes, the failing condition) are in
`gate.json → false_positives`.

**The 175 → 220 reconciliation (122 pairs here).** Both barcodes valid and
different, score ≥ 0.86, not covered by D1:

| Cause | Count |
|---|---:|
| size not exactly equal | 61 |
| a genuine token difference in the name | 61 |

Your 220 counted every barcode-different pair with a high score. My 122
additionally requires that the *exact* name rule fire. The difference is pairs
whose score is high but whose normalised names differ, or whose sizes disagree.

**D5 is triggered: apply NOTHING, report, stop.** The database confirms it —
1,031 accepted / 458 pending / 17,458 rejected, and **0 rows** carrying
`edition_match_different_barcode`.

## 0c.2 — D1 implemented behind a flag (not enabled in the worker)

Files: `backend/product_intel/experiments.py` (`EDITION_MATCH_RULE`, default
**False**), `backend/product_intel/auto_rules.py` (`decide_barcode` now accepts
an own variant and an offer, `edition_match_conditions`,
`edition_match_failure`, `RULE_EDITION_MATCH`), `backend/product_intel/matching.py`
(`size_equal_strict`, `with_edition_evidence`),
`backend/product_intel/matching_service.py` and `scripts/product_intel_apply_rules.py`
(stamp the evidence and recompute the hash).

The evidence field records `edition_match = {reason:
"edition_match_different_barcode", ours_barcode, theirs_barcode, edition}`.

**A real bug the tests caught:** D1 says "no size tolerance", but I first used
`size_agreement`, which allows 1.5%. That let **680ml/685ml, 454g/453g and
236ml/237ml** through as edition matches — 9 wrong pairs. `size_equal_strict`
now requires exact equality inside a unit family (1l = 1000ml, but 680ml ≠
685ml) and leaves a g/ml pair to the unit-label rule.

14 tests in `test_product_intel_step0c_edition.py` cover: the two named pairs
(Neutrogena Hydro Boost 50ml, CeraVe Moisturizing Cream 453g) matching; SPF,
shade, size, bundle and number conflicts keeping the veto; an unsized offer not
satisfying `size_equal`; an equal barcode never overridden; the rule off by
default; a rejected row being **accepted** (never reopened as pending); and a
human decision surviving.

No migration was needed: `decision_detail` (045) and `evidence` already carry
everything, so there is **no schema change in this checkpoint**.

## 0c.3 — NOT APPLIED

Per D5, nothing was written. The steps below are a **projection** from the
current rows, not stored state. Rollback file was therefore not created; the
path the owner specified is `E:\kilo-tmp\checkpoint11b3\rollback.jsonl`, and it
will be written before any future apply.

| Step | Newly accepted | Accepted | Pending | Rejected |
|---|---:|---:|---:|---:|
| (before) | — | 1,031 | 458 | 17,458 |
| unit-label rule | 0 direct (see below) | 1,031 | 458 | 17,458 |
| exact_name | 62 | 1,093 | 443 | 17,411 |
| edition_tie | 172 | 1,265 | 299 | 17,383 |
| size_not_stated_name_match | 36 | 1,301 | 265 | 17,381 |
| D1 edition | 110 | **1,411** | **265** | **17,271** |

Projected final: own products covered **629 → 687**, price index **95.29
(n=634) → 93.77 (n=893)**.

**The unit-label rule is a size modifier, not a decision of its own**, so it
shows 0 new rows directly. Measured against the pairs the *legacy* rule rejects
on unit type (the 47 rows from 11B-2):

| Fate | Rows |
|---|---:|
| → accepted `exact_name` | 15 |
| → accepted `edition_tie` | 9 |
| → still rejected `size_conflict` | 21 |
| → pending `ambiguous_name` | 2 |
| **total** | **47** |

New accepts per store are in `projection.json → projected_new_accepts_by_store`.
No manual data fixes; nothing unexpected was written because nothing was written.

## 0c.4 — Brand key repair (dry run only, gate failed)

129 offers would be re-branded from their titles:

| Fragment → brand | Offers |
|---|---:|
| st → stives | 29 |
| some → somebymi | 29 |
| la → larocheposay | 20 |
| 3w → 3wclinic | 15 |
| k → ksecret | 7 |
| fade → fadeout | 6 |
| vt → vtcosmetics | 6 |
| bb → bblab | 5 |
| im → imfrom | 4 |
| qa → qanda | 2 |
| 4k → 4kplus | 2 |
| tresemm → tresemme | 1 |
| la → lafresh | 1 |
| b → bblab | 1 |
| i → idewcare | 1 |

**7 offers stay unresolved and are listed with their titles:** `bb` 4 ("BB
cream - Deep Sandal" — the key is the product type, not a brand), `j` 2
("J/Cricket Sun Block", "J/Dandruff Clear Shampoo"), `ice` 1 (an ice roller).
They are deliberately left alone.

**Legitimate short brands not touched:** `fa` (48 offers), `o3` (3), `ar` (3).

Brand keys **850 → 838**. The script defaults to a dry run and writes only with
`--apply`; since the gate failed it was not applied.

**Other junk keys found (reported, not fixed):** `naturalcosmeticslk` 293,
`libertystorelk` 50, `essentialslk` 7. These are store names stored in the
brand field. They are not fragment keys and fixing them means deciding whether
those 350 offers have a derivable brand, which is a data decision, so they are
left for your call.

## 0c.5 — Watch list for `size_not_stated` matches (report only)

**6 projected matches exceed 40% either way.** They stay matched meanwhile.

| Store | Product | Our size | Their price | Gap |
|---|---|---|---:|---:|
| glowskinlk.com | Cosrx Advanced Snail 92 All in One Cream | 100ml | 3,750 | −62.3% |
| glowskinlk.com | Cosrx Salicylic Acid Daily Gentle Cleanser | 150ml | 2,850 | −62.0% |
| realcosmetics.lk | Cosrx Salicylic Acid Daily Gentle Cleanser | 150ml | 3,750 | −50.0% |
| realcosmetics.lk | Mielle Rosemary Mint Scalp and Hair Strengthening Oil | 59ml | 5,150 | −42.5% |
| glowskinlk.com | Cosrx Advanced Snail 92 All in One Cream | 100ml | 5,900 | −40.7% |
| glowskinlk.com | Cosrx Advanced Snail 92 All in One Cream | 100ml | 5,900 | −40.7% |

The COSRX and Mielle cases look like **genuine price differences on in-stock
products**, not a pack-size mismatch: the competitor lists no size at all, and
the other stores listing the same title carry the same size we do. I found no
case where another store lists a different pack size for the same title, so on
this data none of the six is a different pack size on the competitor side. Full
rows, including the sizes other stores list, are in
`projection.json → 0c5_watch_list`.

## 0c.6 — Ambiguous name queue (report only)

**187 rows** would remain `ambiguous_name`. Causes:

| Cause | Rows | Why it is not accepted | Proposed fix | Would resolve |
|---|---:|---|---|---:|
| several own variants, different sizes | 107 | the offer maps to two or more of our sizes at ≥0.86, so the size cannot be inferred | none safe; these are genuine "which size is it" questions | 0 |
| duplicate own variants, same name and size | 46 | our catalogue holds two rows for one product (same name, same size), so the offer maps to both | deduplicate our own catalogue, then the offer resolves to one | 46 |
| one offer maps to several own variants | 34 | the offer's title is broad enough to hit several of our products | needs a human or a finer own-side title | 0 |

Five examples per cause are in `projection.json → 0c6_ambiguous.examples`.
**Nothing was applied**, so all 187 stay pending.

## 0c.7 — Edition badge data check

* **110** projected edition matches (strict D1).
* **19** own variants would receive more than one edition match.
* 10 examples are in `projection.json → 0c7_edition.examples` with the price
  used. The price rule is unchanged: **the cheapest verified in-stock offer per
  own variant**, and the edition shown is the own variant whose price was used.
* **Price stability:** the 30 already-accepted, untouched products were compared
  before and after; **0 changed**.

## 0c.8 — Golden set v3

`E:\kilo-tmp\checkpoint11b3\golden_set_v3.csv` — **40 unique rows**, UTF-8
**BOM verified** (`239,187,191`), **0 duplicates**:

* `d1_edition_match` — 20
* `unit_label_compatible` — 20

Columns include both barcodes, both URLs, the price gap, `state_before`,
`state_after_projected`, and an empty `correct?`.

The regression harness gained the two new families (5 D1 pairs, 5 unit-label
pairs) in `test_product_intel_step0b.py`, and `test_product_intel_step0c_edition.py`
holds the 14 D1 rule cases.

## 0c.9 — Suites

| Suite | Before (11B-2) | After |
|---|---|---|
| Backend | 2,041 passed / 6 skipped | **2,066 passed / 6 skipped** |
| Frontend unit | 1,033 | **1,033** |
| Lint | 0 errors | **0 errors** (116 pre-existing warnings) |
| Playwright (stale-port pre-flight) | 392 | **392 passed** |
| ruff (changed files) | clean | **clean** |

None dropped. The Playwright run includes the untouched Dashboard and Competitor
Intel suites.

## Files changed

Modified: `backend/product_intel/experiments.py`, `auto_rules.py`, `matching.py`,
`matching_service.py`, `scripts/product_intel_apply_rules.py`,
`backend/tests/test_product_intel_step0b.py`.

New: `backend/tests/test_product_intel_step0c_edition.py`,
`scripts/product_intel_step0c_gate.py`, `product_intel_step0c_fp_guard.py`,
`product_intel_step0c_projection.py`, `product_intel_step0c_fragments.py`,
`product_intel_step0c_unit_label.py`, `product_intel_brand_repair.py`,
`docs/product-intel/CHECKPOINT_11B-3_REPORT.md`.

## Migrations

**None in this checkpoint.** Migration 031 was not applied or recorded;
`migration_014` was not touched. The earlier 046 (brand alias rows) remains as
reported in 11B-2.

## Disclosures

* **Nothing was applied.** 1,031 accepted / 458 pending / 17,458 rejected is
  unchanged, and no row carries `edition_match_different_barcode`.
* **No row was deleted or manually fixed.**
* The 60-row and then 36-row false-positive counts changed because I first used
  the 1.5% size band and then corrected it to D1's exact equality. The stricter
  number is the one reported.
* A gate script that measured D1 *through the rule being tested* produced 100%
  precision. That is circular, so I deleted it rather than report it.

## Decisions needed before Step 1

1. **The gate is 72.7% (80.3% variant B), below 90%.** D5 says nothing is
   applied. Confirm the gate stands, or tell me which of the 36 false positives
   should count as same-product (each is listed with its failing condition).
2. If the gate is to pass, the levers are the **20 name-token differences**
   (marketing/qualifier words), the **6 near-miss sizes** (236 vs 237ml, 680 vs
   685ml), and the **10 unsized** pairs that belong to the separate
   `size_not_stated` rule. Each needs an explicit owner decision; I will not
   choose a tolerance or a token-stripping list on my own.
3. **Brand repair (129 offers)** is independent of the gate and ready to apply
   on your word.
4. **Store-name brand keys** (`naturalcosmeticslk`, `libertystorelk`,
   `essentialslk`, 350 offers) need a decision.
