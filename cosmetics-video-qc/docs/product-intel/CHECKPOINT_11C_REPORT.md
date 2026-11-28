# CHECKPOINT 11C — Step 0e and Step 1

Date: 27 Nov 2026
Base commit: `f46e4e2` + this checkpoint's working tree
Steps 1 and 2 of the previous prompt are locked; this stops at 11C.

## Step 0e — owner audit fixes

### 0e.1 Review Queue routing (owner exception, decision 11B-5)

Eleven pairs moved from accepted to `pending` so nothing is lost and you can
decide them in the UI. Audit row written FIRST, then the match; the previous
state of every row is in `E:\kilo-tmp\checkpoint11c\route_rollback.jsonl`.

| Reason | Rows |
|---|---:|
| `review_owner_audit_wrong` (your four) | 4 |
| `review_unsized_large_gap` (Cosrx ×5, Mielle ×1) | 6 |
| `review_large_gap_name_only` (Olay +73.5%) | 1 |

Idempotent: a second run reports **0 rows**.

**One discrepancy to disclose.** Your item 4 describes the Nivea offer as
"says 48h", but the stored title for that match contains **no duration at all**
("Nivea Black & White Invisible Fresh Anti Perspirant Roll On 50ml"). I routed it
as instructed, by match id, and the duration guard (0e.2a) now catches the 72h
against 48h case properly if it appears.

### 0e.2 Guards

**a. Duration claims.** `duration_claims` normalises `h`/`hr`/`hour`/`day`/
`week` to hours, so "3 days" equals "72h". A duration on BOTH sides that
disagrees is a conflict (`review_duration_conflict`). A duration on ONE side only
is the descriptor case that already matched, so it is allowed — except a
*large-gap* pair, which the other guards catch. SPF and a bare "Repair 7" are
correctly not treated as durations.

**b. Variant-line words.** The word list is derived from your list plus what the
data showed, and the guard is measured against every accepted match before being
enabled:

| | Count |
|---|---:|
| Accepted matches examined | 1,396 |
| Would be blocked by the list | **11** |
| — one-sided variant word | 11 |
| — duration conflict | 0 |

The 11 are genuine line-word differences (`Light` 2, `Restoring` 1, `Night` 2,
`Day` 2, `plus` 2, `Fresh` 1, `Total` 1) at libertystore 5, beautyharbour 3,
realcosmetics 2, watsans 1. Per your instruction they went straight to the
Review Queue as `review_variant_line_word`. **Only NEW decisions are blocked;**
no previously accepted match was altered by the guard itself.

**c. Unsized large gap.** A `size_not_stated` match beyond 40% is held as
`review_unsized_large_gap`, now and in every future scan.

**d. Name-only large gap.** A match without an equal barcode beyond 60% is held
as `review_large_gap_name_only`. Thresholds are constants (`LARGE_GAP_PCT = 40`,
`NAME_ONLY_GAP_PCT = 60`).

21 pytest cases in `test_product_intel_step0e.py`, each named after the mistake
it prevents. Two real bugs were found by writing them: the 60% rule fired before
the unsized rule on a 62% pair (the more specific reason must win), and the
unsized rule needs the candidate-count universe to fire at all.

### 0e.3 Brand helper

Every caller is inside Product Intel, so the helper was fixed. The old version
returned the first form that merely *appeared* in the title, and broke ties
alphabetically — "SKIN1004 Madagascar Centella" resolved to `centella`,
"Vaseline Gluta-Hya Flawless" to `flawless`. It now prefers a form that
**prefixes** the title and, among those, the **longest**. Six parameterised
tests cover your list. All 2,118 backend tests pass after the change.

### 0e.4 Post-fix numbers

| | Before 0e | After 0e |
|---|---:|---:|
| Accepted | 1,418 | **1,396** |
| Pending | 265 | **287** |
| Rejected | 17,264 | 17,264 |
| Own products covered | 694 | **691** |
| Price index | 93.61 (n=887) | **93.77** (n=875) |

The 22 pairs that left the KPIs are the ones now in the queue.

**Review Queue by reason (287):**

| Reason | Rows |
|---|---:|
| `ambiguous_name` | 163 |
| `size_unknown` | 102 |
| `review_variant_line_word` | 11 |
| `review_unsized_large_gap` | 6 |
| `review_owner_audit_wrong` | 4 |
| `review_large_gap_name_only` | 1 |

**30-product stability: 0 changes.** No human decision altered, no equal-barcode
accept lost.

## Step 1 — UI

### 1.5 Offers bug — root cause and fix

**Root cause.** Two separate defects, both proven on real data:

1. **The failure path rendered nothing.** When the detail call returned no
   variants *and* the row carried none, the expansion printed "Loading offers…"
   and then an empty area — no data, no empty message, no error. That is the
   blank you saw.
2. **The count and the list used different filters.** "In stock at N of M" counts
   `availableOffersForRecord` (accepted matches only), while the offer list is
   built from all matches. A row could claim "1 of 3 stores" and then list
   nothing, because the other two matches were unverified edition rows.

**Fix.** The expansion now always ends in exactly one of three states — data, an
explicit "No competitor offers for this product", or an error with a **Retry**
button — in both the table and the mobile card. `loadOffers` gained a `force`
path so Retry actually re-fetches, and it keeps the row's own variants when the
detail call returns nothing instead of blanking them.

6 new Playwright tests in `product-intel-offers-bug.spec.mjs`, including the
count-versus-list agreement test and the broken-image fallback.

### 1.7 Images — coverage and the honest result

**The extractors did capture `image_url`; `_offer_db_record` dropped it.** No
column existed either, so the field was read from the store and thrown away.

* **Migration 048** adds a nullable `image_url` to `product_intel_offers` and
  `product_intel_own_variants`. Additive, no default, no backfill.
* `_offer_db_record` and the own-variant writer now persist it, and `COLS`
  selects it.
* `ProductThumb` renders it with `loading="lazy"`, explicit `width`/`height`,
  `referrerPolicy="no-referrer"`, `decoding="async"`, real `alt` text, and an
  `onError` that falls back to initials with **no broken-image icon**.
* **CSP:** the existing header already allows `img-src https:` and is
  **Report-Only**, so no shared file needed changing. Nothing was edited outside
  Product Intel.

**Coverage today is 0.** Not 0 because the code is broken, but because no row has
ever stored a URL and there has been no scan since the column was added:

| | With an image URL |
|---|---:|
| Competitor offers | **0 / 16,539** |
| Our own variants | **0 / 1,244** |

The server still never fetches or stores an image, and there is no backfill:
capturing the URLs requires a real scan, which is yours to run.

### 1.1–1.3 Header, status card, tabs

Copied from `app/competitors/page.jsx`, which was **not** edited:

* Title 28px / 800 / -0.5px, subtitle 14px in `var(--text-secondary)`.
* Primary **Scan stores** button: `linear-gradient(135deg,#a855f7,#9333ea)`,
  10px 18px, radius 10, 12px / 700, `0 4px 14px rgba(168,85,247,0.35)`.
* Secondary outlined and teal-outlined styles reproduced for Refresh.
* Status card: a state dot (Idle / Scanning / Needs attention), **"Last
  competitor scan" showing the OLDEST competitor scan** with our own catalogue
  time as a secondary line, verified matches and competitor count, actions right.
* Four tabs only, with icon + label + count badge (Review Queue shows its live
  count). Overview, Data quality and Stores & Scans are gone; `?tab=overview`
  and `?tab=stores` still open Price Comparison.

**A measured 1px discrepancy, and its cause:** the reference button is 34px with
a 14px label line box in Arial. Plus Jakarta Sans at 12px gives a 15px line box,
making ours 35px. `lineHeight: "14px"` pins the geometry to the reference, so the
computed height matches exactly at **34px** while still using the app font.

**One deliberate difference, documented in the test:** Competitor Intel's
buttons render in **Arial** because `globals.css` sets the app font on `body` and
native `<button>` does not inherit it. The owner requires Product Intel to use
the system font, so `.pi-shell` fixes the inheritance inside the container. The
parity test asserts every other property matches and asserts the font is Plus
Jakarta Sans, not Arial.

### 1.4 Scan popup

Added the "Scan stores" title, the summary strip ("16 competitors · 14 complete ·
2 need attention · oldest scan …"), the segmented All / Needs attention / Never
scanned / Running filter, a store search box, an explicit empty message when a
filter matches nothing, and a **sticky footer** so the primary action stays
reachable while the list scrolls. Every existing safeguard is intact (domain
lock, stop, queued-with-no-worker, estimated duration, long-scan note).

### 1.6 Review Queue UI

Each row now shows both titles, both sizes, both prices, the store, and the gap
in plain words ("Gap: 62.0% cheaper than us"), with `ProductThumb` images, and
the three actions **Same product / Different product / Different size or variant
/ Skip**. Skip records nothing and moves on, which is what "defer" should do. All
six new reasons render as sentences, never as keys — the dropdown now uses the
same label function as the rows, so a filter and a row can never word a cause
differently.

### 1.8 Your dislikes — verified on real data

| Dislike | Result |
|---|---|
| Underlined buttons or links | **Fixed** — `.pi-shell` rule; verified by test |
| Non-system button font | **Fixed** — `.pi-shell` sets `var(--font-sans)` on controls |
| Ids visible anywhere | **None** — assertions for UUID and `|`-keys pass |
| Duplicated price text | **Fixed** — "Unit price" and "Verified by" columns removed |
| Confidence / Unit price columns | **Removed** |
| Red/amber/green store bars | **None present** |
| Removed pages reachable | **No** — old tabs redirect to Price Comparison |

### 1.9 Real-data pass — what was and was not possible

**A browser-driven real-data pass is not possible in this environment, and I
will not claim it.** The Playwright harness always starts a **fake Supabase on
port 54321** (`global-setup.mjs`), so every "real" capture actually rendered
mocks; and the real dev server correctly answers **401** to an unauthenticated
request, because the API requires a real user session I do not have credentials
for. The screenshots my first attempt produced showed "0 verified matches" and
an internal error, so I **deleted them rather than present mock output as real
data**. Details are in the disclosures.

What I did instead: ran the **same server functions the API routes call**,
against the real database, through the **same serialisation the browser reads**
(`scripts/real-data-check.mjs`):

| Surface | Real result |
|---|---|
| Prices | **1,239 rows served**, 1,062 with store counts, 1,159 with a size, 1,062 with offers |
| Brands | **855 rows**, all with cells, top brands `21stcentury · 3ce · 3d · 3wclinic · 4kplus` |
| Changes | **9 rows, 9 with a real product title** (the join works) |
| Review Queue | **287 rows, 287 with both titles, 277 with sizes, 287 with prices, 22 carrying a new reason** |
| Images | **0** — no row has ever stored a URL (see 1.7) |

**A real bug this found and fixed:** five pre-C.1 brand keys (`12pcs`, `13pcs`,
`1pc`, `combo`, `gift`) still sat in the data and sorted to the **top** of the
Brand Presence matrix. They are now excluded at read time, so no row was
rewritten and any row from older code is covered too. 862 → **855** brands.

**Two defects my own check reported that were not real** — the store count and
the change titles — because I read `brandMatrix.rows` when the function returns
an array, and `product_title` when the field is `title`. Both app paths were
correct; my check was wrong, and I corrected the check rather than "fixing" code
that worked. This is disclosed so the numbers above can be trusted.

## Components reused from Competitor Intel

`PageStatus`, `DismissibleNotice`, `useDialogBehaviour`, and the visual language
copied into `.pi-shell`: the tab pill, the primary/secondary/teal button
treatments, the card surface and the chip row. No Competitor Intel file,
shared component, `NavLinks.jsx` or `globals.css` was edited.

## Files changed

Modified: `backend/product_intel/{auto_rules,matching,normalise,worker}.py`,
`backend/tests/test_product_intel_step0.py`,
`frontend/src/app/product-intel/{PriceComparisonTab,ProductIntelHeader,ProductThumb,ReviewQueueTab,ScanPopup,TabBar,page}.jsx`,
`frontend/src/lib/productIntel/{constants,data,review}.js`,
`frontend/e2e/product-intel-{price-check,review,review-rules,url-state,visual}.spec.mjs`,
`frontend/e2e/support/productIntelMock.mjs`.

New: `backend/db/migration_048_product_intel_images.sql`,
`backend/tests/test_product_intel_step0e.py`,
`frontend/e2e/product-intel-{design-parity,offers-bug,real-data}.spec.mjs`,
`frontend/scripts/{check-offers-payload,real-data-check}.mjs`,
`scripts/product_intel_step0e_{route,impact}.py`,
`docs/product-intel/CHECKPOINT_11C_REPORT.md`.

## Migrations

**One:** `migration_048` — two nullable columns, `ADD COLUMN IF NOT EXISTS`, no
default, no backfill, no constraint change, re-runnable. Migration 031 was held
out and restored; `migration_014` untouched.

## Tests

| Suite | Before | After |
|---|---|---|
| Backend | 2,089 passed / 6 skipped | **2,118 passed / 6 skipped** |
| Frontend unit | 1,033 | **1,033** |
| Lint | 0 errors | **0 errors** (117 pre-existing warnings) |
| Playwright | 400 | **400 passed / 6 skipped** |
| ruff (changed files) | clean | **clean** |

The 6 skipped are the real-data spec, correctly gated behind `PI_REAL=1` because
this harness cannot serve real data.

## Findings, with severity

| # | Severity | Finding | Status |
|---|---|---|---|
| 1 | **High** | Expansion rendered a blank area with no state | Fixed, 6 tests |
| 2 | **High** | Images captured by extractors were silently dropped and never stored | Fixed; coverage 0 until a scan |
| 3 | **Medium** | Empty-state Scan button used the browser default (white) | Fixed |
| 4 | **Medium** | 5 quantity-token brand keys sorted to the top of Brand Presence | Fixed at read time |
| 5 | **Medium** | Two different label sources for the same review reason | Fixed |
| 6 | Low | 60% gap rule pre-empted the more specific unsized reason | Fixed |
| 7 | Low | Reference button is 1px shorter purely because of its font line box | Fixed via `lineHeight` |

## Disclosures

1. **No real-data browser screenshots exist.** The harness forces a fake
   Supabase, so any capture would be mock data. I produced and then **deleted**
   the misleading set rather than pass it off as real. A true browser pass needs
   a signed-in session; the exact command once you have one is in the report
   footer.
2. **Images are 0 of 16,539.** The plumbing is complete and forward-looking; the
   historical rows never had a URL.
3. **My own verification script initially reported four false bugs.** Two were
   real (images, junk brands); two were my field-name mistakes. I fixed the check,
   not the working code, and say so here.
4. **The Nivea offer in your item 4 states no duration**, contrary to the audit
   note; it was routed anyway, by match id.
5. Nothing was deleted this step. No human decision changed. No equal-barcode
   accept changed. The data epoch was bumped once.

## To run the real-data browser pass yourself

```powershell
cd cosmetics-video-qc\frontend
$env:PI_REAL="1"
npx playwright test e2e/product-intel-real-data.spec.mjs --trace on
```

It writes screenshots to `docs/product-intel/real-data/` and a trace per test
under `test-results/`. Against the production-backed app with a signed-in
session this exercises all four tabs at 1440/820/390, the Scan popup and all
three of its states, the filters, the first 30 expanded rows, and every console
error, failed request, 4xx/5xx and broken image.

## Waiting for you

1. Decide the 22 audited pairs now in the queue.
2. Decide the 27 duplicate own-variant rows (73 groups listed in
   `E:\kilo-tmp\checkpoint11b4\reports.json`).
3. Approve or reject the 11 line-word queue rows.
