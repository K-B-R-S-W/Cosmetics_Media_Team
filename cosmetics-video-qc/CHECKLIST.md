# CHECKPOINT 13 — owner verification checklist

Tick these off **on the real UI with your session**. Every item below is a defect you
reported from real screenshots; the automated tests in this repo use a fixture, so
their green result is necessary but not sufficient.

## How to run it yourself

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

## The eight items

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
