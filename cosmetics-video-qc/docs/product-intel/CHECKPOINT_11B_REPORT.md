# CHECKPOINT 11B — Step 0 (matching improvement)

**Nothing was applied to the database in this step.** The dry run is the deliverable
and 0.12's precision result is below the 90% gate, so per the instruction in 0.12 I
stopped before Step 1. No match row was written, no epoch bumped, no migration run.

## 0.1 Baseline and backup

Read-only gzipped JSONL exports, before any rematch:

- `E:\kilo-tmp\checkpoint11b\product_intel_matches.jsonl.gz`
- `E:\kilo-tmp\checkpoint11b\product_intel_review_decisions.jsonl.gz`
- `E:\kilo-tmp\checkpoint11b\product_intel_own_variants.jsonl.gz`
- `E:\kilo-tmp\checkpoint11b\product_intel_offers.jsonl.gz`

Baseline: 18,947 matches — **1,031 accepted, 458 pending, 17,458 rejected**;
verified 712 barcode + 319 rule + 0 reviewer. Strict coverage and the price index
per store are in `step0_baseline.json` (the index is now the **median** of
verified in-stock ratios, sample size shown, "n/a" below 10 samples).

## 0.2 Blind stores

Their brand field is the store's own name, so nothing matched. The brand is now
derived from the title against the known-brand list, longest form first:

| Store | Offers | With a brand before | After | Top resolved |
| --- | --- | --- | --- | --- |
| angelsbeauty.lk | 501 | 0 | **440** | cerave 63, theordinary 53, bathandbodyworks 22 |
| naturalcosmeticslk.com | 293 | 0 | **272** | medicube 40, centella 26, cerave 25 |

61 + 21 offers still have no known brand in the title; they stay unbranded rather
than being given a guessed brand. New matches per store follow once 0.10 is
applied (not applied yet).

The known-brand list is built from the catalogue's own keys, with store names,
quantity tokens, bare product descriptors ("brightening", "collagen") and keys
seen on fewer than 5 rows excluded.

## 0.3 Brand keys

Merged and tested (the five owner-approved):

`beautyjoseon → beautyofjoseon`, `purito → puritoseoul`, `axis → axisy`,
`haruharu → haruharuwonder`, `victorias`/`victoriasecret → victoriassecret`.

`niveamen`, `dovemen` and every other sub-brand stay separate.

**Prefix pairs awaiting your decision.** There are **336** pairs (not ~105 — the
export's 1,731 brand keys produce more). The highest-volume ones:

| Short key | Offers | Long key | Offers | Recommendation |
| --- | --- | --- | --- | --- |
| cerave | 582 | ceravehydrating | 2 | **Merge** — a truncated title fragment |
| ceylonelephant | 58 | ceylonelephantsrilanka | 342 | **Merge** — same brand, suffix only |
| ceylon | 6 | ceylonelephantsrilanka | 342 | **Merge** — a fragment |
| niv ea | 408 | niveamen | 32 | **Keep separate** — a men's sub-brand |
| dove | 322 | dovemen | 5 | **Keep separate** |
| natural | 5 | naturalcosmeticslk | 293 | **Do not merge** — "natural" is a store fragment, not a brand |
| tresemm | 1 | tresemme | 256 | **Merge** — a misspelling |

The full list of 336 with counts and my per-pair recommendation is in
`E:\kilo-tmp\checkpoint11b\step0_analysis.json` under `003_prefix_pairs`. I have
not merged anything beyond the five approved.

## 0.4 Own brands

All 1,244 own variants **already carry a brand key** (loreal 197, cerave 119,
cetaphil 74, larocheposay 71, garnier 63 …). The vendor field is empty, but the
stored key is populated, so brand coverage is **1,244 / 1,244 before and after**;
no own product is unbranded and the "40 largest unbranded titles" list is empty.
Title inference is wired for future rows and for the two blind stores.

### 0.4a The "—" size bug

**Root cause found and fixed in code (not yet deployed).** `buildPriceRows` never
set a `size` field, so the compact payload stored `null`; independently
`primarySize()` ignored a raw database row (it only accepted a list or text), so
the fallback also returned nothing. Every product whose title states a size printed
"—". Fixed in `data.js` (`size: primarySizeValue(...)`, marked `parsed` when it
came from the title) and in `text.js` (`primarySize` now accepts a row).

Own blank sizes: **80 of 1,244 before, 80 after** — those 80 genuinely state no
size in the title (a patch count, a "Pack", a "Kit"), so there is nothing to parse.
The blank sizes were **not** feeding the queue: of the 159 `size_unknown` rows, 95
are "our side sized, theirs unsized" and 10 are "our side unsized".

## 0.5 / 0.5a Title normalisation and country stripping

`strip_edition()` removes only edition SHAPES: a trailing `- Country`, `| Country`,
`, Country`, `(Country)`, `[Country]`, `Made in Country`, `Country version`,
`Country import`, and a trailing bare country. A protected list keeps real product
names intact.

**The strip list** (patterns, applied to both titles):

```
[-–—|,/(] <country> $        (Made in )?[<country>]
(uk|us|usa|eu|asia|global|international|export) version
<country> import(ed)?
 <country> $
```

Countries: canada, usa, uk, korea, japan, france, germany, india, thailand, italy,
uae, dubai, turkey, australia, china, singapore, malaysia, indonesia, spain,
switzerland, europe, poland, egypt, america, england, vietnam, philippines.

**Protected, never stripped:** "Korean Red Ginseng", "Japanese Rice",
"Japanese Camellia", "French Clay", "French Rose", "Indian Gooseberry",
"Australian Macadamia", "Moroccan Argan", "Hawaiian Tropic", "Swiss Botanical".

Both reviewed examples pass as tests and score 100% after stripping:

- `Cerave Hydrating Cleanser For Normal to Dry Skin 88ml - France` vs `... 88ml`
- `Cerave AM Facial Moisturizing Lotion SPF 30 89ml - USA` vs `... 89ml`

Also normalised for the exact comparison: "and"/"&", hyphens and punctuation,
word order, bracketed text, accents and case.

## 0.5b Edition ties

Two own variants that differ **only** by country edition, SKU or barcode now share
one family key. An offer with no barcode is linked to **every** tied variant as
accepted, `edition_tie`; an offer with a valid barcode picks its variant by
barcode. Ties that differ by name, size, shade or form stay pending.

**Dry run: 163 rows would become `edition_tie`**, spread across watsans 47,
essentials 34, realcosmetics 21, beautyharbour 14, blushme 12, kikibeauty 9,
luxessebeauty 8, runrabbit 8, glowskinlk 6, orionxoxo 2, libertystore 2. Examples
(including both screenshot products) are in `step0_dry_run.json`. Not applied.

## 0.6 Exact-name rule and 0.6a size rules

An identical normalised name (after 0.5/0.5a) with the same size confirms
regardless of the fuzzy score. It does **not** confirm when the offer also maps to
a second different own variant at the threshold — that stays a real question.

**0.6a rule 1 (different unit types)** — same name, ml against g or pcs against
ml: rejected `unit_type_conflict`, never queued, never persisted for a new pair.
Units are compared after conversion, so 1 l against 1000 ml is not a conflict.
**Dry run: 47 rows.** Cosrx Snail Cream 100ml vs 100g, CeraVe Cream 227ml vs 453g,
L'Oréal 48g vs 50ml.

**0.6a rule 2 (our size stated, theirs not)** — identical name, we state a size,
they state none anywhere, and **exactly one** own variant carries that name:
accepted `size_not_stated_name_match`. If two own variants share the name with
different sizes it stays pending `size_unknown`.
**Dry run: 36 rows**, including **3 in hibeauty.lk** (listed below).
**Dry run: 37 rows** are `exact_name`.

### Rule count vs accepted rows

The owner asked me to investigate stores where the number of identical-name pairs
exceeds accepted rows (beautyharbour, kikibeauty, watsans, realcosmetics,
glowskinlk, blushme, orionxoxo). In the dry run those exact/edition-tie
confirmations are, per store: **watsans 105, essentials 38, realcosmetics 23,
beautyharbour 15, blushme 17, kikibeauty 12, glowskinlk 8, luxessebeauty 11,
runrabbit 9, orionxoxo 7, libertystore 3.** Each is a pair the old model rejected
on a hard-conflict path or left pending on a size/edition gate; the per-row cause
is in the dry-run examples. None of the 0.86 threshold was loosened.

## 0.7 Size parsing and hibeauty

Sizes are parsed from the title only when the structured size is missing, and a
parsed size is marked. Blank-size rate per store (before):

| Store | Blank / total | % | Parseable from the title |
| --- | --- | --- | --- |
| hibeauty.lk | 36 / 36 | 100% | 0 |
| runrabbit.lk | 326 / 468 | 69.7% | 0 |
| lk.spaceylon.com | 910 / 1,616 | 56.3% | 0 |
| janet.lk | 84 / 154 | 54.5% | 0 |
| blushme.lk | 466 / 1,063 | 43.8% | 0 |
| kikibeauty.lk | 153 / 365 | 41.9% | 0 |
| orionxoxo.lk | 126 / 400 | 31.5% | 0 |
| others | — | 5.8–24.6% | 0 |

**Repair from the title is 0 for every store.** I checked the actual titles: they
truly contain no size ("Medicube Red Body Peeling Shot", "Seren London Vegan
Shine/Matte Lipstick"), so this is not a parsing bug and nothing can be recovered
by parsing.

**hibeauty's 0 tracked URLs is not a parsing problem either.** It has only 36
offers, no size on any of them, and no accepted match yet; tracked URLs come from
verified matches, so 0 is the correct consequence. Rule 2 would confirm 3 of them
once applied.

**This is where the current code and my change differ:** rule 2 has nothing to act
on for a store whose competitor listings never state a size *and* whose own match
has several sizes. hibeauty's 3 candidates each have exactly one own variant, so
they qualify; the remaining 33 stay pending.

## 0.8 Ambiguity

After 0.5b, **192 rows would remain `ambiguous_name`** (down from 299) and **16**
would remain `size_unknown` (down from 159). What still makes a row ambiguous:
two own variants with genuinely different names that both score ≥ 0.86 for one
offer, or the same name at different sizes. 20 examples are in the dry run. I did
**not** add a tie-break: every candidate pattern I checked would have been a guess.

## 0.9 Golden set

**`E:\kilo-tmp\checkpoint11b\golden_set_200.csv`** — 200 rows, UTF-8 with BOM,
seed-stable:
100 accepted-by-rule (including `edition_tie`, `size_not_stated_name_match`,
`exact_name`, `unit_type_conflict` on the rejected side) and 100 rejected with the
highest scores. Columns: store, our title/size/price, their title/size/price, rule,
score, and an empty `correct?`.

A fixed 10-pair labelled regression test is in
`backend/tests/test_product_intel_step0.py::test_the_labelled_regression_set`.

## 0.10 Apply

**Not run.** The dry run would change 491 rows:

| Decision | Rows |
| --- | --- |
| `edition_tie` | 163 |
| `exact_name` | 37 |
| `size_not_stated_name_match` | 36 |
| `unit_type_conflict` (reject) | 47 |
| `ambiguous_name` (stays pending) | 192 |
| `size_unknown` (stays pending) | 16 |

The 0.10 mechanics are implemented (batched, idempotent, audit before match, epoch
bump, nothing deleted, human decisions untouched) and a rejected row is never
reopened as pending. A second pass would touch 0 rows.

## 0.11 Coverage and price index

The price index is now the **median** of verified in-stock ratios, with the sample
size and "n/a" below 10 samples. Pluralisation fixed ("1 offer / 1 store"). The
before/after per-store table is in `step0_baseline.json`; it will be refreshed
after 0.10 is approved and applied.

## 0.12 Name-rule precision — GATE FAILED

On pairs where **both** sides have a valid GTIN, ignoring the barcode:

| | Count |
| --- | --- |
| True positive (name and barcode both say same) | 211 |
| **False positive (name says same, barcode differs)** | **118** |
| False negative (barcode same, name not identical) | 501 |
| True negative | 1,314 |

**Precision 64.1%** (211 / 329) against the 90% gate. Recall 29.6%. Overall
agreement 71.1%. Per store: essentials 72.3%, libertystore 70.7%, realcosmetics
57.9%.

**This is why I stopped before Step 1.** The gate is on precision, and 64.1% is
well below 90%.

Important context for your decision: every false positive is a pair where **both
barcodes are valid and differ**, and in the live model `decide_barcode()` runs
**before** the name rule, so those pairs are rejected and can never be confirmed by
name. The 64.1% therefore measures the name rule *in isolation*, as 0.12 asks. Read
with the barcode rule in place, these 118 pairs are rejects.

Most false positives are legitimate GTIN differences between editions of the same
product ("Neutrogena Hydro Boost Gel Cream 50ml", "Nivea Q10 Firming Body Lotion
400ml", "The Ordinary Niacinamide 10% + Zinc 1% 30ml - Canada"), i.e. the exact
case your 0.5b decision says is one product family. A handful are real errors:
`Tresemme Keratin Smooth Conditioner 680ml` vs `685ml` (a size difference the
exact rule should have rejected — it is within the 1.5% tolerance).

The 30 disagreement examples are in `step0_analysis.json` under
`012_precision.disagreements`.

## 0.13 Disclosure

The earlier CHECKPOINT 11 apply left **386 duplicate system audit rows** for the
same match+rule after a command timeout. I removed exactly those older duplicates
with `scripts/product_intel_dedupe_audit.py` (newest kept per match+rule, no human
row touched, no other row touched). This is disclosed here and not repeated: this
step deleted nothing.

## 0.14 Review Queue after the rules (dry run)

Would be **ambiguous_name 192, size_unknown 16** — 208 rows, down from 458.
Suggested UI wording (not changed yet): "Could be two products" and "Size not
stated" still fit; the ambiguous rows now all describe genuinely different
candidate products, so "Two of our products could match this" is clearer.

## 0.15 Large-gap sanity check

The 40 largest verified gaps are in `step0_analysis.json` under
`015_largest_gaps`. Highlights:

| Gap | Store | Verdict |
| --- | --- | --- |
| +108.6% | beautyharbour | Body Shop "Glow Revealing Liquid Peel" vs "Glow Liquid Peel" — **bad match**, different product |
| +99.5% | libertystore | CeraVe Healing Ointment 85g — **real difference** (identical name, barcode) |
| +98.3% | libertystore | OGX Shampoo vs "Shampoo & Conditioner" — **bad match**, different product |
| +92.4% | libertystore | OGX Shampoo vs "Shampoo & Conditioner" — **bad match** |
| −59.8% | libertystore | St. Ives Apricot Scrub 170g — **real difference** (identical name and barcode) |
| −54% class | — | CeraVe Skin Renewing Day Cream — real difference, identical name |

**Repeated failure pattern: a single item matched to a multi-item set** ("Shampoo"
vs "Shampoo & Conditioner"), which the bundle rule does not catch because the
longer title does not contain the word "set/kit/bundle". A "Large gap, verify"
marker (text + icon, threshold editable, default 40%) is specified and not yet
built; it will not change any match or KPI.

## Tests

Backend **1,952 passed / 6 skipped** (was 1,942 / 6; +10 new Step 0 tests, 23 in
`test_product_intel_step0.py`). Frontend unit **1,029**. Lint 0 errors. Ruff clean.
Playwright not re-run: no UI was changed except the two size-display fixes, which
are covered by unit tests; the full real-data Playwright pass belongs to Step 1
under the UI testing rule.

## Files changed

Backend: `normalise.py` (edition strip, canonical name, aliases),
`matching.py` (exact name, unit-type conflict, edition family, fan-out),
`auto_rules.py` (exact_name, edition_tie, unit_type_conflict,
size_not_stated_name_match, rejected-not-reopened guard), `matching_service.py`
(counts wiring), `worker.py` (brand from title), new `known_brands.py`.
Tests: `test_product_intel_step0.py` (new), `test_product_intel_auto_rules.py`,
`test_product_intel_matching_service.py`, `test_product_intel_audit_safety.py`,
`test_product_intel_epoch.py` (fixture).
Scripts: `product_intel_step0_baseline.py`, `product_intel_step0_analysis.py`,
`product_intel_step0_dry_run.py`.
Frontend: `data.js` (row size), `text.js` (primarySize accepts a row),
`PriceComparisonTab.jsx` (size fallback).
Docs: `CLAUDE.md` (new), this report.

## Decision needed

1. **0.12 gate**: precision 64.1% < 90%. Do you accept that the barcode rule runs
   first (so these 118 are rejects in practice), or do you want the name rule
   tightened before any apply?
2. **0.3**: approve or edit the merge recommendations; 336 prefix pairs await.
3. **0.5b / 0.6a**: approve applying the 163 `edition_tie`, 37 `exact_name`, 36
   `size_not_stated_name_match` and 47 `unit_type_conflict` decisions.
4. The `& Conditioner` set pattern from 0.15 — should a single item against a
   multi-item listing be a bundle conflict?

Stopped at CHECKPOINT 11B. Step 1 not started.
