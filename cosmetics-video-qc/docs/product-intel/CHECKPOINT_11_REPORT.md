# CHECKPOINT 11 — Stage 1

Final matching model, brand hygiene and the four-tab redesign. **No merge, no
deploy, no Fly command, no wake, no schedule.** Stage 2 not started.

Everything below is Product Intel only. No file in `frontend/src/app/components`,
`frontend/src/app/page.jsx`, `globals.css`, `NavLinks.jsx`, `fly.toml`,
`fly.worker.toml` or any other feature's directory changed.

## A. Matching rules (final model)

### What changed

| Item | Before | After |
| --- | --- | --- |
| Numbers | `"none"` (neither title has a number) counted as a conflict, blocking **466** rows | `numbers_conflict()` is true only on a real disagreement (`differ`) |
| Variant | `variant None` vs `"30ml"` fired as a shade conflict | A variant that is only a size is stripped before comparison |
| Both GTINs | 28 pending rows with a valid GTIN on both sides | Equal → accepted `barcode_verified`; different → rejected `barcode_conflict`. A barcode also overrides a title size typo and an unstated edition |
| Country edition | `mismatch`/`unverified` blocked a name confirmation | Ignored everywhere: not a conflict, not a blocker |
| Hard conflicts | Queued as name candidates | Never persisted for a new pair; existing rows are rejected. Not queued |
| Ambiguity | Either side's count, across all stores | Only the **offer** side, **inside one store**. Several offers for the same own variant are allowed |
| Missing size | Fell into the name buckets | Stays pending with `size_unknown` |
| Below 0.86 | Queued as weak/medium | Rejected `below_threshold`; a NEW below-threshold pair is not persisted at all |
| Reason values | 036 CHECK only | Legacy `reason` keeps a value 036 accepts; the precise cause is in the new `decision_detail` column |

The hard-conflict decision is deliberately "do not create the row" rather than
"create a rejected row". A 50-shade product against 50 competitor listings is 2,500
cross pairs for one product in one store; storing them would grow the table with
the square of the variant count and the UI reads the whole table.

### Both-GTIN investigation (A.3)

28 pending rows carried a valid GTIN on both sides. Cause: the builder accepted a
barcode match even when the titles disagreed, but only after passing a
`size_state is False` and `edition == "unverified"` gate, which put 28 equal-barcode
pairs into `size_ambiguous` / `edition_unverified` instead of accepting them.
Fixed inside the rules: the barcode now decides first.

### Dry run (before anything was written)

`scripts/product_intel_apply_rules.py` printed this plan over 18,947 rows:

| Rule | Rows |
| --- | --- |
| `below_threshold` | 6,003 |
| `size_conflict` | 7,111 |
| `form_conflict` | 2,474 |
| `number_conflict` | 438 |
| `barcode_conflict` | 1,432 |
| `barcode_match` (accepted) | 93 |
| `name_confirmed` (accepted) | 271 |
| pending `size_unknown` | 159 |
| pending `ambiguous_name` | 299 |

40 confirmation examples and the 40 highest-scoring below-threshold rejections were
printed and reviewed before applying. Per-store breakdown was printed for all 12
stores; the full JSON is in the run output.

### Apply

Batches of 5,000, audit row written **before** the match row, no deletes, epoch
bumped at the end. **271 confirmed + 93 barcode matches accepted; 16,026 rejected.**
A second pass was run to prove idempotence: **0 rows touched**, only the 458 genuine
questions remained.

One incident, disclosed: the first apply was killed by a command timeout after
writing ~305 rows, and a later batch left 386 duplicate system audit rows for the
same decisions. `scripts/product_intel_dedupe_audit.py` removed exactly those older
duplicates (keeping the newest per match+rule) and nothing else. Final audit check:
**1 decided match with no audit row: 0**.

Migration 045 is additive only (`ALTER TABLE ... ADD COLUMN IF NOT EXISTS
decision_detail`). Migration 031 was held out of the folder for the apply and
restored byte-for-byte immediately after, exactly as in previous checkpoints.

### Row counts, product_intel_matches by state

| State | Before | After |
| --- | --- | --- |
| pending | 16,848 | **458** |
| accepted | 667 | **1,031** |
| rejected | 1,432 | **17,458** |
| **total** | **18,947** | **18,947** |

By state / confidence, after:

| State / confidence | Rows |
| --- | --- |
| accepted / barcode_verified | 712 |
| accepted / confirmed | 319 |
| pending / name_strong | 299 |
| pending / name_medium | 159 |
| rejected / name_weak | 10,436 |
| rejected / name_medium | 5,171 |
| rejected / barcode_conflict | 1,432 |
| rejected / name_strong | 419 |

Verified by method: **712 by barcode, 319 confirmed by rule, 0 confirmed by a
reviewer.** No row's total count changed.

### Review Queue composition after the rules

| Reason | Rows | Score bucket |
| --- | --- | --- |
| `ambiguous_name` | 299 | all ≥ 0.86 |
| `size_unknown` | 159 | all ≥ 0.86 |
| **Total waiting for a person** | **458** | |

The 1,199-row ≥0.86 backlog from CHECKPOINT 10 is gone: 741 were decided (48 old
rule confirmations plus the new ones), and the rest became either confirmations or
the 458 genuine questions.

## B. Export for review

Zip: **`E:\kilo-tmp\product_intel_review_export.zip`**

Five CSVs, UTF-8 with BOM (verified `EF BB BF` so Excel opens them):

| File | Rows | Contents |
| --- | --- | --- |
| `offers_by_store.csv` | 16,539 | Store, title, raw brand field, derived brand key, brand source (field/title/url), size, price, availability, URL |
| `brand_summary.csv` | 1,731 | Brand key, stores carrying it, offer count, in stock, whether we carry it, own product count |
| `candidate_junk_brands.csv` | 923 | Quantity tokens, store names/domains and generic words currently stored as brands, with where each came from |
| `own_products.csv` | 1,244 | Our records with brand |
| `match_counts.csv` | — | Per-store match counts by decision |

### Why "cosmetics.lk" appeared as a brand

It is **`Natural Cosmetics LK`** from **`naturalcosmeticslk.com`**: that store puts
its **own name in the product feed's brand/vendor field** for **293 offers**. The
normaliser stripped it to `naturalcosmeticslk`, which then appeared as a brand in
Brand Presence and in the brand summary. It is the store's own name, not a brand of
product, and C.1 now excludes it.

The junk report also shows `angelsbeauty` (501 offers), `libertystorelk` (50),
`janet` (40), `luxessebeauty` (13), `runrabbit` (7), `essentialslk` (7),
`glowskin` (4), `1pc`/`12pcs`/`13pcs` (3), and `cosmetic`/`gift`/`best` (5).

## C. Brand data hygiene

`backend/product_intel/normalise.py` now returns `""` (mapped to
**Unbranded/Unknown**, excluded from brand views) for:

- a quantity: `12pcs`, `1 pc`, `100ml`, `2 x 30ml`, `24 patches`;
- a store name or domain: `LibertyStore.lk`, `Natural Cosmetics LK`,
  `cosmetics.lk`, `Angels Beauty`, `runrabbit`, `janet.lk`, `watsans.lk`;
- a single generic word: `beauty`, `cosmetic`, `gift`, `best`, `serum`, `shampoo`.

A brand store's own label is the documented exception: `Spa Ceylon Sri Lanka` maps
to `spaceylon`, because that store sells that brand. `SKIN1004` is kept as its own
brand rather than folded into `Centella`.

The 31 priority brands are aliased from the spellings the stores actually use and
are tested against them: Anua, Arencia, Aveeno, AXIS-Y, Cantu, Centella,
Centellian24, CeraVe, Cetaphil, COSRX, Dr.Althea, Garnier, Gluta White, Jovees,
Keune, K-Secret, La Roche-Posay, Loreal, Medicube, Mielle, Neutrogena, Nivea, OGX,
Olay, Olifair, Palmers, Savol, St. Ives, The Ordinary, Tresemme, Vaseline.

The list lives in **`public.settings`, key `product_intel_priority_brands`**, so it
can be edited without a deploy. The row is confirmed present with 31 brands.

| Brand count | Before | After |
| --- | --- | --- |
| Distinct brand keys (offers + own) | 870 | **857** |
| Rows that stop being a brand | — | **918** |

The key count falls only slightly because the excluded names were few keys with
many rows each (`angelsbeauty` 501, `naturalcosmeticslk` 293).

## D. Snapshot safety

- **`SNAPSHOT_SCHEMA_VERSION = 2`** is written into every snapshot payload by
  `withSchemaVersion()` and checked by `isCurrentSchema()` in
  `readThroughSnapshot`, the Overview/Prices/Brands read-through and the brands
  route. A payload written by older code is recomputed, never served.
- **The "Based on 0 of 0 stores" banner** was caused by computing verification from
  the own-variant page in hand: a short or filtered page left the count at zero.
  `computeVerification()` now counts from the **full** match list
  (`allMatches`), so the denominator is the store list, not the page. The sentence
  moved into the Price Comparison header, next to the tab it describes.
- **Unreferenced files deleted:** `OverviewTab.jsx`, `StoresScansTab.jsx`,
  `ScanDialog.jsx`, `ScanProgressDialog.jsx`. `MatchTrustControl.jsx` was already
  deleted in CHECKPOINT 9 and nothing else referenced it.

## E. Redesign

Exactly four tabs. Old `?tab=overview` and `?tab=stores` bookmarks open Price
Comparison; `?trust=expanded` is still ignored silently.

| Area | Change |
| --- | --- |
| Header | Title + info icon, one-line subtitle, primary Scan button (the Dashboard's red-pink gradient), one status line with a small icon refresh. Duplicate chips and buttons removed |
| Scan popup | Replaces Stores & Scans, the scan dialog and the progress dialog. Our catalogue separate at the top; per-competitor badge, last scan, mode, product count, tracked URL count with "tracked from verified matches only"; Scan all / selected / per row / Stop / rescan failed; error expander; toast; last 10 runs. All safeguards kept |
| Price Comparison | One toolbar: search, position chips with counts, brand and store dropdowns, More filters popover. Columns Product / Our price / Cheapest competitor / Gap / In stock at / Our stock. Price once. Verification line in the header |
| Brand Presence | Explanation line, matrix with ours first and tinted, cell `in stock / total`, dash + tooltip, legend, priority default + Show all, expandable ranked stores with our rank, mobile cards |
| Price Changes | Summary chips with counts, date presets, stock transition instead of a fake delta, icon links, joined title ("Unknown product" when truly missing), small-slice note |
| Review Queue | "Needs your decision (N)", barcode conflicts first, only the three real questions, "Decided by rules" with Undo and "System" attribution, empty state with the last automatic decisions |
| Design scope | `.pi-shell` only. Form controls inherit Plus Jakarta Sans there; no underline anywhere; tabular numbers; no label below 11 px; no visible id |

`How matching works` now reads: barcode first; two different valid barcodes mean not
the same product; a name match of 86% or higher with no conflicts is confirmed
automatically; everything else is reviewed by a person; price is never used. No
sample size and no accuracy figure; "checked by the team".

### Strict coverage and price index per store (after)

| Store | Verified records | Coverage | Price index | Samples |
| --- | --- | --- | --- | --- |
| libertystore.lk | 482 | 38.7% | 101.5 | 249 |
| essentials.lk | 245 | 19.7% | 99.9 | 163 |
| watsans.lk | 111 | 8.9% | 97.8 | 74 |
| realcosmetics.lk | 56 | 4.5% | 82.6 | 53 |
| beautyharbour.lk | 36 | 2.9% | 109.0 | 32 |
| blushme.lk | 31 | 2.5% | 85.4 | 24 |
| kikibeauty.lk | 18 | 1.4% | 83.0 | 17 |
| glowskinlk.com | 17 | 1.4% | 65.5 | 7 |
| luxessebeauty.lk | 14 | 1.1% | 68.5 | 11 |
| runrabbit.lk | 5 | 0.4% | 98.2 | 4 |
| orionxoxo.lk | 1 | 0.1% | — | 0 |

**11 of 16 competitor stores contribute verified numbers.** Coverage is a share of
all 1,244 own variants. Before/after: accepted 667 → 1,031, so the numbers rest on
more verified records than at CHECKPOINT 10; the per-store coverage percentages
move with that.

### Tracked URLs per custom store

| Store | Before | After |
| --- | --- | --- |
| watsans.lk | 21 | **113** |
| beautyharbour.lk | 5 | **37** |
| hibeauty.lk | 0 | **0** |

Tracked selection is unchanged (verified matches only); the count rose because far
more matches are verified now.

## F. Tests

| Suite | Result |
| --- | --- |
| Backend | **1,929 passed, 6 skipped** (was 1,905 / 6) |
| Frontend unit | **1,029** (was 1,025) |
| Lint | **0 errors** (11 pre-existing warnings in e2e helpers) |
| Playwright | **392 passed** (was 381), including the untouched Dashboard and Competitor Intel suites |
| Ruff | clean on every changed backend and script file |

New tests: hard-conflict and below-threshold behaviour, the numbers and variant
bug, the 0.86 boundary at 0.859/0.86/1.0, per-store ambiguity, the rule universe,
stale candidate retirement, audit-first crash simulation, the "System" label, the
priority brands against real spellings, the snapshot schema version, the empty
selection, and the four-tab rule.

The rule-selection tests also assert that changing every price changes no decision.

## Screenshots

27 PNGs at 1440 / 820 / 390 px plus `design-checks.json`.
Zip: **`E:\kilo-tmp\product-intel-screenshots.zip`** (6.76 MB).

`design-checks.json` is **empty**: no overflow, no clipped text, no control outside
the viewport, no unlabelled control, no label under 11 px, no underlined action, no
visible UUID and no raw internal key.

## Docs

`UI_UX_SPEC.md` (four tabs, final rule model, Scan popup, design scope),
`WORKER_ISOLATION.md` (Scan popup instead of Stores & Scans), `PR_DESCRIPTION.md`
(four tabs), `DESIGN_REVIEW.md` (rewritten), and this report.

## Gaps disclosed

- `price_index` is a simple mean of verified in-stock offer/own-price ratios, so a
  store with a handful of samples (glowskinlk 7, orionxoxo 0) is not comparable to
  one with 249. The table shows the sample size for this reason.
- `candidate_junk_brands.csv` reports values already stored; the normaliser now
  excludes them at match time, so the 923 rows will fall away as offers are
  re-read rather than being rewritten in place.
- 16,026 rejections are new `rejected` rows. Any consumer that counts "all rows"
  rather than "accepted rows" must read the new state split.
- The 6 skipped backend tests are unchanged from previous checkpoints.

Stopped at CHECKPOINT 11. Stage 2 (Dashboard section and incremental matching) not
started.
