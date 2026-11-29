# CHECKLIST — owner verification

Three checkpoints of fixes to tick off **on the real UI with your session**. The
automated tests use a fixture, so their green result is necessary but not sufficient.

---

## CHECKPOINT 15

### Part A — Brand Presence

| # | Defect you reported | What to look at | Fixed |
|---|---|---|---|
| A1 | Four rows named "Cosmetics.lk" with 0 offers / 0 stores | **Brand Presence**: no "Cosmetics.lk" row anywhere. The cause was a STALE SNAPSHOT, not the exclusion rule — the rule was correct but the route served an 855-row payload written before it. The snapshot schema is now versioned (3) and the payload is stamped with a brand rule version (2), so a stale table is recomputed instead of shown. | yes |
| A2 | Many rows were all dashes with 0 offers / 0 stores | The **default view** is now brands carried by at least one COMPETITOR, ordered by how many competitors carry them. Everything with no competitor presence is ONE collapsed group at the bottom: "Not found at any competitor (N)". Its brands are still searchable through the search box, which searches every group. | yes |
| A3 | The matrix was clipped at the right edge with no scroll affordance | The table scrolls **inside its own container**. Brand and **Our store** columns are pinned; a soft shadow appears at the pinned edge as soon as you scroll sideways. Store headers are short readable labels ("Liberty", not "LIBERTYSTORE.LK") with the full domain in a tooltip, 96px wide. Brand, Stores and every store column are sortable with arrows and `aria-sort`. | yes |
| A4 | Our store column was a solid red block | It is now a **very light accent tint** (7.5% alpha) with a 1px accent edge, pinned. The single-hue intensity on the other cells cannot override it — that was a real defect the test caught. | yes |
| A5 | Legend and paragraph above the table were cluttered | One compact legend line plus an **info icon** whose popover holds the longer explanation. Quiet counts: "31 priority brands, N we carry". | yes |
| A6 | Mobile | At 390px: one card per brand, stores as chips ("Liberty 8/8"), and the stores that do not list it behind "N stores don't list it". No horizontal scroll. | yes |

**Numbers to confirm:** Brand Presence shows **916 rows** (was 844 before the scan), with
**0** store-name rows, **897** with competitor presence and **19** in the collapsed group.

### Part B — the engine is ours

| Check | Result |
|---|---|
| Extractors | All 16 competitors use **our own** code: 13 `shopify_feed`, 1 `woo`, 2 custom (`hibeauty`, `watsans`). |
| Apify in Product Intel | **None.** The only Apify code is `apify_fallback.py`, a guard, and `competitors/` (a different feature). |
| `PRODUCT_INTEL_APIFY_CAP_USD` / settings row | **0**, and every queued scan carries `apify_enabled: false`, `apify_cap_usd: 0`. |
| Spend | **0 rows** in `product_intel_spend`, before and after the scan. |

### Part C — the full scan

| Store | Status | Records | Offers | Images |
|---|---|---|---|---|
| beautyharbour.lk | complete | 378 | 378 | 378 (100%) |
| blushme.lk | complete | 880 | 1,065 | 0 (0%) |
| essentials.lk | complete | 2,840 | 2,840 | 0 (0%) |
| glowskinlk.com | complete | 323 | 323 | 323 (100%) |
| hibeauty.lk | complete | 34 | 36 | 34 (94%) |
| janet.lk | complete | 154 | 154 | 0 (0%) |
| kikibeauty.lk | complete | 365 | 365 | 365 (100%) |
| luxessebeauty.lk | complete | 185 | 185 | 0 (0%) |
| naturalcosmeticslk.com | complete | 293 | 293 | 0 (0%) |
| orionxoxo.lk | complete | 401 | 402 | 0 (0%) |
| realcosmetics.lk | complete | 1,233 | 1,233 | 1,233 (100%) |
| runrabbit.lk | complete | 468 | 468 | 0 (0%) |
| watsans.lk | **partial** (2,591 images captured) | 2,591 | 2,615 | 2,591 (99%) |
| angelsbeauty.lk | **queued — needs another run** | 0 | 505 | 0 |
| libertystore.lk | **queued — needs another run** | 0 | 4,075 | 0 |
| lk.spaceylon.com | **failed (stale lease)** | 0 | 1,616 | 0 |

**To finish the three outstanding stores:**

```powershell
cd cosmetics-video-qc\frontend
node --env-file=.env.local scripts/pi15_resume_scan.mjs --from=86ae072e-f6d6-4689-896c-a76daeb932c0
cd ..\backend
python -m product_intel.worker --worker-id pi15-finish
```

**Before / after:**

| Metric | Before | After |
|---|---|---|
| Accepted matches | 1,439 | **1,767** (+328) |
| Pending | 215 | **270** |
| Rejected | 17,293 | **55,497** |
| Products covered | 699 (56.19%) | **717 (57.64%)** |
| Price index (sample) | 92.18 (n=440) | **88.24 (n=463)** |
| Images | **0 of 16,539 (0%)** | **4,924 of 16,553 (29.7%)** |
| Events | 9 | **2,332** |
| Apify spend | 0 | **0** |
| Human review decisions | — | **0 changed** |

## Still waiting on you

- **Three stores need another run** (above). Watsons was interrupted mid-pass.
- **Real-data screenshots** need your signed-in session: `scripts\pi_login.ps1`, then
  `$env:PI_REAL="1"` and the spec in the checkpoint-13 section below.
- **Migration 031** is still unrecorded, and its effect is already live.
- **brand-dropdown counts** in Price Comparison still use the raw brand list; Brand
  Presence is the corrected surface. Reported, not silently changed.

---

## CHECKPOINT 14 (six items from your real screenshots)

| # | Defect you reported | What to look at | Fixed |
|---|---|---|---|
| 1a | Dashboard "Biggest gaps": long titles ran out of the card into the next one, and "+99.5%" overlapped the title | Dashboard → **Competitor store intelligence**. Check 1440, 820 and 390 px: every row is one ellipsised title line with a fixed right-aligned gap pill, then a muted "store · price vs ours" line. The four cards are one height, no overlap, no horizontal scroll. | yes |
| 1b | Top gaps were really bundle or 2× pack listings | **Biggest gaps** no longer contains a bundle (two product types, or a bundle marker) or a listing priced within 8% of 2× or more. Real data: 35 of 908 in-stock verified pairs are excluded; the new top 5 starts at Aveeno Baby Bubble Bath 568ml +79.2%. The pairs stay matched and visible in Price Comparison. | yes |
| 2 | Competitor Intel: "No sync for 9 days: the scheduler may not be running" | **REPORT ONLY, nothing changed.** The schedule setting row is absent, so it is "Manual only". The last competitor sync was 19 Nov. See the report's five lines. | n/a |
| 3 | Brand Presence showed "Cosmetics.lk" as a brand (4 rows, 0 offers, 0 stores) | **Brand Presence**: no "Cosmetics.lk" row. One quiet line: "4 products have no brand (the store name is used as the vendor)". Our **OUR STORE** column is still there. Rows: 848 → 844. | yes |
| 4a | The tracked-URLs notice had no close button and showed on every visit | **Price Changes**: the notice is one line with **Show stores** to expand and an **X** (aria-label "Dismiss"). Close it, reload: it stays closed. It returns only if the store list changes. | yes |
| 4b | Price Changes did not match the Price Comparison table | **Price Changes**: sticky uppercase header, 60px hover rows, 40px thumbnail + one-line name with a muted store · size line, a tinted event pill, right-aligned tabular prices, "-LKR 550 (-5.5%)" once, relative time with the exact time on hover, a 40px filter row, active filter chips, "Showing 1–N of N", and cards with no horizontal scroll at 390 px. | yes |
| 5 | Segmented controls had no visible selected state | **Scan stores**: "All / Needs attention / Never scanned / Running", "Full catalogue / Tracked" and the Watsons scope now show a tinted accent background, accent border and accent text on the selected option, with a distinct hover and a focus ring. | yes |
| 6 | Remove the "Password" section from Settings | **Settings**: three tabs remain (Brand Safety Rules, Platform Thresholds, Cost & Budget Guardrails) and all still load and save. Nothing linked to the Password tab; the password can now only be changed from the Supabase dashboard. | yes |
| 7 | Apply migration 049 if needed | **Applied.** The CHECK now allows `dashboard_section`; the Dashboard serves from the snapshot in ~161 ms instead of 2,241–3,022 ms. Details in `docs/product-intel/db-check.md`. | yes |

## Numbers to confirm on your real data

- **Biggest gaps** exclude **35** in-stock pairs (bundle or ~2× pack); new top 5 begins
  with Aveeno Baby Bubble Bath 568ml at essentials.lk (+79.2%).
- **Brand Presence**: 844 rows (was 848), 4 products counted in the footnote.
- **Dashboard** `as_of` is a real Sri Lanka time; load is a snapshot hit.
- **Segmented controls**: clicking any option visibly changes it.

## Still waiting on you

- **Real-data screenshots** need your signed-in session:
  `powershell -ExecutionPolicy Bypass -File scripts\pi_login.ps1`, then
  `$env:PI_REAL="1"; npx playwright test e2e/product-intel-real-data.spec.mjs --config playwright.real.config.mjs --trace on`.
- **Migration 031**: already in effect but not recorded, and its own `BEGIN/COMMIT`
  cannot run under the runner. Decide whether to `--record` it or leave the hold-out.
- **Product images**: coverage is still 0 because no scan has run since `image_url`
  began being persisted.

---

## CHECKPOINT 13 (the eight earlier items)

Run the app yourself with:

```powershell
# 1. Start the app against the REAL database (this is the same command as Step 1b).
cd cosmetics-video-qc\frontend
npm run dev -- -p 3210

# 2. In a second shell, capture your signed-in session ONCE.
powershell -ExecutionPolicy Bypass -File scripts\pi_login.ps1

# 3. Run the read-only real-data spec (it aborts every non-GET request).
$env:PI_REAL="1"
$env:PI_REAL_BASE="http://localhost:3210"
npx playwright test e2e/product-intel-real-data.spec.mjs --config playwright.real.config.mjs --trace on

# 4. Watch it, or any spec, interactively.
npx playwright test --ui
```

Screenshots land in `docs/product-intel/screenshots/`, traces in
`test-results/`, and the real-data run writes `test-results/real-data.json`.

## The eight items (checkpoint 13)

| # | Defect you reported | What to look at | Fixed |
|---|---|---|---|
| 1 | Dashboard said "Product Intel is unavailable right now" / "as of --" | Open **Dashboard**, scroll to **Competitor store intelligence**. It must show a real "as of" time and the four blocks, even though migration 049 is NOT applied. | yes |
| 2 | "Recent Video Quality Reports" showed `4914958e-…_New Meta.mp4` | Dashboard → **Recent Video Quality Reports**. The name must have no UUID prefix and the stored value is unchanged. | yes |
| 3 | Price Comparison expanded row was blank while the row said "1 of 3 stores" | **Product Intel → Price Comparison**, open a product with stores. The rows must list offers, and "N / M stores" must equal what the offers show. | yes |
| 4 | Header said "no verified matches yet · 0 competitors"; Review Queue badge said 0 while 200 waited | Top status card: **Verified matches** and **Competitors** must be real numbers. The **Review Queue** tab badge must equal the pending count in the tab. Where a count cannot load it must read **—**, never 0. | yes |
| 5 | Filter chips did not add up (1,335 of 1,239); "No competitor offer 799" | Price Comparison chips: the five exclusive chips must **sum exactly to All**, and selecting one must show exactly its count. "No offer in stock" is now its own chip. Chips are smaller than the tabs. | yes |
| 6 | Filter area was misaligned; Family showed an internal key | Search / Brand / Store / More filters share one row, one height (40px), 12px gaps. **More filters** opens a 4-column grid (2 tablet, 1 mobile). Family shows a human label. Active filters appear as removable chips. "Clear all" is a ghost button. | yes |
| 7 | The "Idle" status card was cramped | Same card, 24px padding, stat blocks with dividers, actions bottom-aligned on desktop and stacked on mobile. Check 1440 / 820 / 390 for wrapped or orphaned text. | yes |
| 8 | Scan popup: white checkboxes, transparent footer over rows, "2d ago ago", a text Scan per row, duplicate close | **Scan stores**: custom checkboxes, an opaque footer with a top border, "oldest scan 3d ago", ONE icon button per row with a tooltip, a Stop icon while running, one close control, 56px rows, full-height sheet at 390px. | yes |
| 9 | The price table was not professional | Sticky header, uppercase 12px muted labels, sortable columns with arrows, 60px rows, hover, thumbnail + one-line name with ellipsis, right-aligned tabular prices, gap pill, "N / M stores", footer "Showing 1–50 of N", expanded variant cards, mobile cards with no horizontal scroll. | yes |

## Numbers to confirm on your real data

- **Verified matches**: 1,439 (your figure; the header now reads it from the database).
- **Competitors**: 16 enabled, not our own store.
- **Review Queue pending**: 200 (the badge must match the tab).
- **Price rows**: 1,239. Exclusive chips: competitor cheaper 254, within tolerance 62,
  we're cheapest 124, no offer in stock 259, no competitor offer 540 — **sum 1,239**.
- **Dashboard as of**: a real Sri Lanka time, never `--`.

## What is still waiting on you

- **Migration 049** (`backend/db/migration_049_product_intel_snapshot_kind.sql`) is
  written but **not applied**. Without it the Dashboard section works (it falls back to
  the live compute) but cannot cache. Applying it is a value widening of one CHECK.
- **The real-data screenshots do not exist yet**: they need your signed-in session via
  command 2 above. No mock is presented as real data anywhere in the report.
- **Product images**: coverage is still 0 because no scan has run since `image_url`
  began being persisted. A tracked scan of the three largest stores would fill most of it.
