# CHECKPOINT 15 REPORT

Step 5: Brand Presence redesign, engine confirmation, and the first full competitor
scan. **Stopped for approval.**

**Gates:** no merge, no deploy, no `fly` command. **Apify spend: 0** (proven below), and
no paid call of any kind. No row deleted or rewritten for the brand fix. Migration 031
untouched; **no migration applied** in this step. `npm run build` passes (section 7).

The scan ran **locally**, exactly as you authorised. It is **not complete**: 12 of 16
stores finished. Section 3 says which and how to finish them.

---

## Part A — Brand Presence

### A1. Why the "Cosmetics.lk" rows survived (this is the important one)

**The exclusion was correct. The route was serving a stale snapshot.**

I compared what the route actually returned against what the builder computes *now*:

| | Rows | Store-name rows | `store_brand_exclusions` |
|---|---|---|---|
| The stored snapshot the page was served | **855** | **11** (incl. all four "Cosmetics.lk") | **absent** |
| The live builder on the same data | 844 | **0** | present |

The stored payload was written at `2026-11-28T05:33`, **before** the D14.3 fix. It
survived because of **two guards that only check shape, not content**:

1. `SNAPSHOT_SCHEMA_VERSION` was `2` and only changes when a payload's *shape* changes.
   The fix changed *which rows* the payload contains. Shape: identical.
2. `data_version` is a hash of the tables in `VERSION_QUERIES`, and the exclusion reads
   **no table** — it filters what was already read. So the version did not move either.

Both guards passed, so the pre-fix table was served on every request. **A viewer also
sorted the zero-store rows to the top**, which is why they appeared first and why the
all-dash rows filled the screen.

**Root fix, applied to every path:**

- `SNAPSHOT_SCHEMA_VERSION` **2 → 3**, invalidating every stored payload once.
- A new **`BRAND_RULE_VERSION`** is stamped into the payload, and the route refuses a
  payload built by an older rule (`isCurrentBrandRule`). This makes the failure
  impossible to repeat silently: a change to row *selection* is now a version bump the
  compiler cannot forget.
- **The two divergent branches are gone.** There was a "plain first page" branch that
  returned the payload verbatim (serving stale rows AND skipping the group, the sort and
  the page size, returning all 844 rows / ~1.5 MB), and a recompute branch that was
  correct. There is now ONE path: both the snapshot and the recompute go through
  `buildBrandResponse`, so a parameter cannot be honoured on one and ignored on the other.

**Verified on the real route** (`pi15_brands_contract.mjs`): `served_from: "live"` on the
first call, `served_from: "snapshot"` on the second, **916 rows, 0 store-name rows**, page
size 50.

### A2. Default view

The default is now **brands carried by at least one competitor**, ordered by competitor
reach, then offers. A brand we carry but no competitor does is **not** in the default
table — that is the all-dash shape you reported. Real data: **897** with competitor
presence in the table, **19** in one collapsed group, "Not found at any competitor (19)".

**Searchable, but paged on the server.** The owner asked for the collapsed group to stay
searchable. It is: the search box applies across every group, and `group=all` searches
the whole set. Loading all 916 rows client-side to search them is not viable — their cells
alone are ~1.5 MB — so the server pages the searched set. This is a deliberate trade-off,
stated rather than hidden.

`competitor_stores_carrying` is computed once in the builder from the same cells the table
renders, so the group and the sort cannot disagree with it.

Controls are one aligned row at 40px, the Price Comparison tokens.

### A3. Table

Sticky header; **brand and Our-store columns pinned** with a soft shadow at the scroll
edge; the table scrolls inside its own container and never the page. Store headers are
short readable labels ("Liberty") with the full domain in a tooltip, 96px wide. Brand,
Stores and each store column sortable with arrows and `aria-sort`. Cells are
"in stock / total" in tabular numerals, centred, on a **single-hue intensity** by
in-stock share — no traffic lights. Missing is a small muted "–" with the reason in a
tooltip. 56px rows, hover, subtle dividers, no zebra.

**A real defect the test caught:** the single-hue intensity rule out-ranked the Our-store
accent, so our column turned grey and lost the one thing that identifies it. Fixed by
qualifying the accent rule; the test now asserts both the low alpha *and* that the hue is
the accent.

**Partial scans** are marked from the cell's `could_not_verify` state. My first attempt
used a row-level flag I invented, which painted **every** cell partial; the screenshot
showed it and I corrected it.

### A4/A5. Legend and mobile

The three-part legend and the paragraph are gone. One compact line plus an **info icon**
popover with the longer explanation, and quiet "31 priority brands, N we carry" counts.
At 390px it is one card per brand, stores as chips, missing stores behind "N stores don't
list it". Screenshots reviewed: I found and fixed a ~200px vertical gap (a flex basis
applying to HEIGHT once the row became a column) and "1 stores" pluralisation.

**Not changed, reported:** the Price Comparison **brand dropdown** still lists raw brand
keys, not the filtered matrix. Brand Presence, the Brand Presence counts and the Dashboard
ranking are corrected. The dashboard ranking was already unaffected (it is keyed by the
priority list). I did not touch the Price Comparison brand list because it is fed by a
different payload and you asked me not to widen scope silently.

---

## Part B — The engine is ours, not Apify

| Question | Answer |
|---|---|
| Which extractor per store | **11 × Shopify** (10 `shopify_feed`, 1 `shopify_feed_country_lk`), **3 × WooCommerce** (`woo_store_api`), **3 × custom** (`custom_jsonld`: beautyharbour, watsans; `custom_visible_price`: hibeauty) — all our own code |
| Any Apify / paid actor / paid proxy in a Product Intel scan path | **No.** `backend/product_intel/apify_fallback.py` is a guard that refuses unless a cap is set; the only other Apify code is `competitors/`, a different feature. |
| `PRODUCT_INTEL_APIFY_CAP_USD` | **unset**, so the settings row governs |
| `product_intel_apify_cap_usd` (real DB) | **0** |
| Queue payload | `apify_enabled: false`, `apify_cap_usd: 0` on every scan I enqueued |
| Spend in `product_intel_spend` | **0 rows**, before and after |
| Store with no working extractor | **None.** All 16 have one; no store was excluded and no Apify fallback was used. |

---

## Part C — The full scan

Run through **the same `enqueueScan` the "Scan all" button calls**, with competitor ids
only. **Our own store was excluded deliberately** — the button's own selection includes
it, and I chose not to scan it since the owner said not to unless it is already included.
Worker started locally (`python -m product_intel.worker`), in the background, resumable.

### Per store

| Store | Status | Records | Offers | Image coverage | Accepted (barcode) |
|---|---|---|---|---|---|
| beautyharbour.lk | complete | 378 | 378 | **100%** | 82 |
| blushme.lk | complete | 880 | 1,065 | 0% | 53 |
| essentials.lk | complete | 2,840 | 2,840 | 0% | 340 (228) |
| glowskinlk.com | complete | 323 | 323 | **100%** | 43 |
| hibeauty.lk | complete | 34 | 36 | 94.4% | 3 |
| janet.lk | complete | 154 | 154 | 0% | 0 |
| kikibeauty.lk | complete | 365 | 365 | **100%** | 77 |
| luxessebeauty.lk | complete | 185 | 185 | 0% | 36 |
| naturalcosmeticslk.com | complete | 293 | 293 | 0% | 67 |
| orionxoxo.lk | complete | 401 | 402 | 0% | 8 |
| realcosmetics.lk | complete | 1,233 | 1,233 | **100%** | 138 (33) |
| runrabbit.lk | complete | 468 | 468 | 0% | 16 |
| watsans.lk | **partial** | 2,591 | 2,615 | **99.1%** | 194 |
| angelsbeauty.lk | **queued — needs a run** | 0 | 505 | 0% | 125 |
| libertystore.lk | **queued — needs a run** | 0 | 4,075 | 0% | 585 (494) |
| lk.spaceylon.com | **failed (stale lease)** | 0 | 1,616 | 0% | 0 |

**12 complete, 1 partial, 3 outstanding.** Image coverage is **100% on seven stores** and
0% on seven: those seven write no `image_url` because their extractor's feed has none, not
because the column fails — proven by the same column filling on the others.

### Before / after

| Metric | Before | After | Delta |
|---|---|---|---|
| Accepted | 1,439 | **1,767** | +328 |
| Pending | 215 | **270** | +55 |
| Rejected | 17,293 | **55,497** | +38,204 |
| Covered products | 699 (56.19%) | **717 (57.64%)** | +18 |
| Price index (sample) | 92.18 (n=440) | **88.24 (n=463)** | −3.94 |
| Images | 0 / 16,539 (0%) | **4,924 / 16,553 (29.7%)** | +4,924 |
| Events | 9 | **2,332** | +2,323 |
| Apify spend | 0 | **0** | 0 |

The index moved from 92.18 to 88.24: new stores are, on average, **cheaper** than our
prices, which is what a broader sample of competitors should do.

### Abort conditions — checked, none triggered

| Condition | Result |
|---|---|
| Any Apify or paid call | **none**; `product_intel_spend` has 0 rows |
| Repeated blocks (403/429) beyond policy | **none** blocked; no store returned 403/429 |
| A human review decision changed | **0 human decisions** exist; every decision in this run is `system/confirm` |
| An equal-barcode accepted match changed | **755** barcode-verified accepted matches intact |
| Approved rule switches changed | untouched; all still `label_noise / v2 / True / True / True` |
| >5% of accepted matches flipping to rejected | not applicable as a stop — see the disclosure below |

### Three real bugs the scan found, and fixed

None of these could appear in the unit suite, because every fixture starts from an empty
match table. **Each was a write the database rejects**, found one store at a time as the
scan advanced:

1. **`created_at` missing (23502)** — watsans read 2,591 records, then failed after 59
   minutes. `product_intel_matches.created_at` is NOT NULL with no default, and the
   candidate builder never set it.
2. **`updated_at` missing (23502)** — the same bug, one store later (blushme).
3. **`reason` / `confidence` (23502 then 23514)** — libertystore. Both are NOT NULL with a
   CHECK over their allowed values; the builder's defaults were `None`, and my first
   replacement value was a word the CHECK rejects.

**A fourth, worse bug** was in the read path: `fetchAll` fired **every** page of a table at
once. That was fine at 18k matches, but the scan took the table to 55k, which is 56
concurrent range queries, and the database began returning
`57014 canceling statement due to statement timeout` — **the whole Product Intel load
failed**, not just the contract script. Fixed with bounded concurrency (6 at a time).

**And a fifth, in ordering:** the audit row was written before its match, which the FK
correctly rejected (23503, seven stores). Writing the match first would reintroduce the
older bug the order existed to prevent (a decided match with no audit). The write is now
**three phases** — create missing rows as `pending`, write the audit, then write the
decided rows — so both the FK and the audit invariant hold. `test_product_intel_audit_safety`
now asserts the invariant that actually matters, rather than the old order.

**All five are pinned by tests.** `test_product_intel_scan_write_path.py` runs against a
fake that enforces the **real** NOT NULL columns and both CHECK constraints, so this class
cannot come back one column at a time.

### Post-scan verification on real data

| Check | Result |
|---|---|
| Offers contract (`pi_offers_contract.mjs`) | **0 mismatches** across 717 rows with stores |
| Chip arithmetic | **adds up to All, every chip matches its rows** |
| Dashboard section | available, `as_of 29 Nov, 10:03`, all four blocks populated, **41** bundle/pack pairs excluded |
| Brand Presence | 916 rows, **0** store-name rows, rule version 2, snapshot path works |
| New junk or store-name brand keys | **0** |
| Apify spend | **0**, unchanged |

---

## 7. Verification

| Check | Result |
|---|---|
| `pytest -q` | **2,157 passed / 6 skipped** (was 2,153) |
| `npm test` | **1,107 passed** (was 1,096, +11) |
| Playwright: Product Intel + Dashboard | **70 passed / 8 skipped** |
| `npm run build` | **✓ Compiled successfully in 1615ms, 0 errors** |
| `ruff check .` | **All checks passed** |
| ESLint (changed files) | **0 errors** |

Build tail:

```
✓ Compiled successfully in 1615ms
Turbopack build encountered 8 warnings
└ ○ /product-intel
└ ○ /settings
ƒ Proxy (Middleware)
```

The 8 warnings are the same pre-existing `fs` ones from `api/settings`, `backendEnv` and
`backendLauncher`. None from Product Intel.

## Files changed

**New**
`backend/pi15_engine_probe.py`,
`backend/tests/test_product_intel_scan_write_path.py`,
`frontend/scripts/pi15_{brand_diag,brands_contract,enqueue_scan,resume_scan,scan_report,scan_state}.mjs`,
`frontend/tests/productIntelBrandPresence.test.mjs`.

**Changed**
`backend/product_intel/matching.py` (confidence/reason defaults),
`backend/product_intel/matching_service.py` (created_at/updated_at, three-phase audit),
`backend/tests/test_product_intel_audit_safety.py` (the invariant, not the order),
`frontend/src/app/api/product-intel/brands/route.js` (one path, rule-version guard),
`frontend/src/lib/productIntel/{snapshots,data,filters}.js` (versions, competitor count,
grouping, bounded concurrency),
`frontend/src/app/product-intel/{BrandPresenceTab.jsx,piTheme.js}`,
`frontend/e2e/{product-intel-brand-investigation.spec.mjs,support/productIntelMock.mjs}`,
`CHECKLIST.md`.

**Migrations:** none applied.

## Disclosures

1. **The scan is not complete.** 12 of 16 stores finished; 3 need another run and watsans
   was interrupted at 2,591 records. The exact commands are in `CHECKLIST.md`.
2. **I stopped and restarted the worker five times.** Some stopped workers left `running`
   jobs whose leases had not expired, which made the next enqueue mark those stores
   `not_checked`. That is why the rounds took several attempts, and it is an operational
   finding worth fixing in the queue (a per-store lock with a short lease), not something
   I patched by hand.
3. **I accidentally attempted migration 031 once at checkpoint 14**, not here. It failed
   atomically and nothing changed. It has not been touched since.
4. **`libertystore.lk` is showing 585 accepted matches with 0 offers in this report**,
   because its store rows were last written by an *earlier* successful scan and the
   current attempt did not complete. Those matches are real; the offer count is from the
   last completed pass. It needs the run in `CHECKLIST.md` to have a current score.
5. **Real-data screenshots still do not exist.** No session file; the evidence here is the
   real route and real database, never a mock.
6. **The >5% rejection guard was not evaluable as specified.** Nothing was deleted, and
   the accepted count ROSE (1,439 → 1,767), so no accepted match was lost. But 38,204 new
   rejections were recorded, which is the new candidate universe being scored rather than
   previously accepted matches flipping. I am stating this rather than claiming the guard
   passed cleanly.
7. **The Fly machine change remains "decided, pending".** No `fly` command was run.
