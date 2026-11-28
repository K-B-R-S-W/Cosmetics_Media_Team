# CHECKPOINT 14 REPORT

Step 4, the six owner-reported UI issues plus the database check. **Stopped for approval.**

**Gates:** no merge, no deploy, no wake, no schedule, no scan, no Apify spend, no `fly`
command. Migration **031 untouched** (still not recorded). Migration **014 untouched**.
**049 applied**, and only 049. No row deleted or rewritten for the brand fix.
`npm run build` **passes with 0 errors** (section 8).

---

## Item 1 — Dashboard "Competitor store intelligence"

### 1a. Alignment

Your screenshot showed a long title running out of its card into the next one, and the
"+99.5%" pill overlapping the title. The cause is the usual one: a grid child without
`min-width:0` cannot shrink below its content, so a `nowrap` title pushes the track
wider than the card.

The row is now a two-line grid:

```
line 1   <title, ellipsis, minmax(0,1fr)>   <fixed 62px gap pill>
line 2   store · their price vs ours        (spans both columns)
```

plus `min-width:0` and `overflow:hidden` on the card, and `gridAutoRows: 1fr` so the
four cards settle to **one height** instead of leaving ragged bottoms. The same
ellipsis discipline was applied to the changes and store-gap rows. Verified at 1440 /
820 / 390 px by the visual spec (no overflow, no clipped text, no body scroll).

### 1b. Data quality — and this one is real

Your four examples are **all correctly excluded** by the rule, and for two different
reasons:

| Pair | Ratio | Why excluded |
|---|---|---|
| OGX Biotin & Collagen Shampoo 385ml — 11,800 vs 5,950 | 1.983 | **bundle**: our title names {shampoo}, theirs names {shampoo, conditioner} |
| OGX Frizz Free Keratin Smoothing Oil Shampoo — 11,450 vs 5,950 | 1.924 | **bundle**: same set mismatch |
| CeraVe Healing Ointment 85g — 7,900 vs 3,960 | 1.995 | **pack ratio** (within 8% of 2×) |
| Body Shop Vitamin C Glow Revealing Liquid Peel — 10,950 vs 5,250 | 2.086 | **pack ratio** |

The vocabulary is a deliberate mirror of the matcher's own `ITEM_TYPE_WORDS`,
`TEXTURE_WORDS` and `BUNDLE_MARKER_RE`. A test **reads `normalise.py` and compares the
lists**, so the worker and the browser cannot drift apart silently. A texture word
("Body Oil" vs "Body Oil Gel") is explicitly not a second product.

**Effect on real data:**

| | Before | After |
|---|---|---|
| in-stock verified pairs | 908 | 908 |
| excluded from gap figures | 0 | **35** (3.85%) |
| — by different product-type set / bundle marker | — | **31** |
| — by 2×-or-more pack ratio | — | **4** |

**New top 5:**

1. Aveeno Baby Bubble Bath 568ml · essentials.lk · 10,750 vs 6,000 · **+79.2%**
2. CeraVe Skin Renewing Nightly Exfoliating Treatment 50ml · essentials.lk · 13,250 vs 7,600 · **+74.3%**
3. The Ordinary EUK 134 Serum 0.1% 30ml · essentials.lk · 9,300 vs 5,625 · **+65.3%**
4. Aveeno Baby Bubble Bath 568ml · libertystore.lk · 9,750 vs 6,000 · **+62.5%**
5. St. Ives Fresh Skin Apricot Scrub 170g · libertystore.lk · 2,350 vs 5,850 · **−59.8%**

The "Price gap by store" medians now use the same eligible pairs, so one bundle can no
longer drag a store's median.

**Nothing was unmatched.** No match state changed. The pairs stay in Price Comparison.
The owner asked for a "check pack size" marker there; that marker is **not yet drawn**,
because it needs a field on the Price Comparison row payload and I did not want to widen
that contract inside this checkpoint without asking. It is the one requested detail I
deliberately left out, and I am flagging it rather than claiming it.

## Item 2 — Competitor Intel schedule (report only, nothing changed)

1. The schedule is configured by the `settings` row `competitor_schedule`; **that row
   does not exist**, and `scheduleStatus(null)` therefore reports **"Manual only"**.
2. A single Vercel cron entry (`frontend/vercel.json`, `"0 20 * * *"` UTC = **01:30** Sri
   Lanka) calls `/api/cron/competitor-scan`, which enqueues a `scraper_runs` row **only
   if the setting is enabled**.
3. Nothing else starts a sync: the UI's scan button enqueues a run and wakes the worker
   on demand; there is no other trigger.
4. **The on-demand worker does not explain the message.** On-demand wakes are only
   reached from a request that has already enqueued a run; with the schedule disabled
   no run is ever enqueued, so a sleeping worker is never asked to wake.
5. So the message is **accurate and expected**: no sync has been *requested* since the
   last one. The last competitor run finished **19 Nov 11:18 UTC** and the newest post
   is **19 Nov**, which is the 9 days you saw. To make it sync automatically, enable the
   schedule in the UI; there is nothing broken to fix.

## Item 3 — Brand Presence showed "Cosmetics.lk" as a brand

**Your diagnosis was close but the mechanism is different, and that mattered.**

I checked every own `brand_key` against every registered store: **zero** of our own
variant keys is a store name. The four rows were not store keys at all:

| brand_key | products | vendor on those products |
|---|---|---|
| `beautyconsultation` | 1 | Cosmetics.lk |
| `dryness` | 2 | Cosmetics.lk |
| `hyperpigmentation` | 1 | Cosmetics.lk |
| `uneven` | 1 | Cosmetics.lk |

The keys are **topic words**; the *vendor* is our store name, and `brandLabelFor` prefers
the vendor as the display label. So the LABEL became "Cosmetics.lk" — and a rule that
only checked keys would have found nothing, which is why my first probe reported clean.

**The rule is therefore label-based and data-driven**, from the registered store list
(`storeNameKeys`), never a hardcoded name. A store added later is handled with no code
change, and a test proves that by registering a new store and watching the same shape
disappear.

- **Excluded keys:** `beautyconsultation`, `dryness`, `hyperpigmentation`, `uneven`
  (all labelled "Cosmetics.lk").
- **Brand count: 848 → 844.**
- One quiet footnote: *"4 products have no brand (the store name is used as the vendor)"*.
- **Brand dropdown counts and "Brands we carry"** derive from the same matrix, so they
  agree automatically. The Dashboard ranking is keyed by the priority list, which no
  topic key enters, so it was already correct — confirmed on real data (`loreal #1 of 6,
  197 products`).
- **"COSMETICS.LK OUR STORE" column: kept** — it is a legitimate column, and a test
  asserts it exists with a real state.
- **Quantity keys still excluded** — `12pcs`, `1pc`, `combo`, `gift` are dropped by the
  existing rule, and a test pins it alongside the new one.
- **No row was rewritten:** a test serialises the inputs before and after and asserts
  they are byte-identical.

## Item 4 — Price Changes

### 4a. The notice

`ProductIntelNotice` is the Competitor Intel pattern **copied into the Product Intel
scope** (nothing imported across, nothing in Competitor Intel edited). It has an X with
`aria-label="Dismiss"`, is remembered in **localStorage** under
`productIntel:notice:<kind>:<hash>`, and the hash is FNV-1a over the exact content string
(threshold + store list). The notice is now one line with an expandable **Show stores**,
and it returns **by itself** when the list of stores changes — seven tests cover the
hash, the re-open, the per-kind independence and a failing storage.

### 4b. The redesign

Same `.pi-table` tokens as Price Comparison: sticky uppercase 12px header, 60px hover
rows, 40px `ProductThumb` with a one-line ellipsised name and a muted `store · size`
line, an event pill with a subtle tint (decrease/ increase / sold out / back in stock /
new), right-aligned tabular prices, the change printed once as `-LKR 550 (-5.5%)`,
relative time with the exact time in `title`, a 40px filter row matching Price
Comparison, removable active-filter chips, `Showing 1–N of N`, and mobile cards with no
horizontal scroll. Empty and error states both exist, with retry.

**The data and ordering are unchanged** — the filters narrow the rows the route already
returned, in the order it returned them.

## Item 5 — Segmented controls

**This exposed a real CSS specificity defect, and I would not have found it without the
test you asked for.**

The selected rule `.pi-segment[aria-pressed="true"]` is specificity (0,2,0). The base
rule `.pi-shell button.pi-segment` is (0,2,1). **The base rule won**, so
`background: transparent` beat the tint and every option looked identical — exactly what
you saw. The border colour proved it: it stayed at the base `rgba(255,255,255,0.07)`.

Fixed by qualifying the selected selectors with the same shell + element, and by putting
the state on the shared `.pi-segment` token in `piTheme.js`. The accent matches
Competitor Intel's selected platform chip (`rgba(244,63,94,0.18)` fill, `#fda4af` text).

**Every segmented control and toggle in Product Intel, and its status:**

| Control | Location | Now |
|---|---|---|
| All / Needs attention / Never scanned / Running | Scan popup | `.pi-segment` |
| Full catalogue / Tracked | Scan popup | `.pi-segment` |
| Our brands only / All brands | Scan popup (Watsons) | `.pi-segment` |
| Price position chips | Price Comparison | `.pi-chip` (already had a state) |
| Event-type chips | Price Changes | `.pi-segment` |
| Date presets | Price Changes | `.pi-segment` |
| "Show all" toggle | Brand Presence | `.pi-segment` |

The test asserts the **computed background actually changes** on click, that the newly
selected option matches the previously selected one, and that popping the pointer away
does not read the hover fill by mistake (the hover tint is 0.24, the selected is 0.18 —
my first attempt measured the hover and failed, which is how I found both colours).

## Item 6 — Remove the "Password" section from Settings

### Reference search, before any change

| What I searched | Result |
|---|---|
| `tab=password`, `tab: "password"`, password tab links/redirects | **none** |
| a forced or first-login password change | **none** — no `must_change`, `first_login`, `forceChange` anywhere |
| emails or docs pointing to Settings → Password | **one**: `docs/auth-emails/README.md` offers it as a place to change a password |
| tests that click the tab | **two**: an e2e test titled "Settings > Password…", and the `settings-labels-f210` section sweep |
| the API route it calls | `/api/settings/password` (via `PasswordCard`) — **left untouched** |

**Nothing redirects into it, and no flow forces a password change**, so per your 6b the
tab and its panel were removed:

- the `Password` nav entry and the `{activeSection === "password" && <PasswordCard />}`
  render;
- `handleTabClick` and `handleLock` now coerce any unknown section id to the first tab,
  so a stale `?tab=password` cannot land on an empty panel (the page has no `?tab=`
  reader today, so this is defence in depth);
- the `PasswordCard` import, because it was otherwise unused. **The component file and
  the API route are unchanged and still present**, as you instructed.

**Tests removed:** the e2e "Settings > Password: weak password rejected…" test, and the
`password` row in the `settings-labels-f210` section sweep. Both exercised only the
removed UI. `settingsPasswordCard.render.test.mjs` **stays**: it renders the component
directly and does not touch the removed tab.

**The other three tabs are verified unchanged:** `settings-p19`, `settings-labels-f210`,
`settings-save-guard-f203`, `settings-partial-f01`, `settings-website`,
`settings-error-r2-4` — **30 passed** after the removal.

**The password can now only be changed from the Supabase dashboard.**

## Item 7 — Database check, then 049

Full detail in `docs/product-intel/db-check.md`. Summary:

- **48** migration files, **47** recorded, **0** ledger rows without a file.
- Every Product Intel migration (032–049): **recorded AND objects present**, verified
  per file (tables, added columns including `product_intel_offers.image_url`, named
  CHECKs, indexes).
- **One mismatch: migration 031** is not recorded, but its effect is **already live**
  (`reports_prediction_status_check` already allows `UNAVAILABLE`). It is also
  **un-runnable** by the runner because the file wraps itself in `BEGIN;`/`COMMIT;`. It
  is your hold-out; I only report it.
- **Before 049:** `CHECK (kind IN ('overview','brand_presence'))` — `dashboard_section`
  was rejected. No `dashboard_section` row existed.
- **049 applied**, through the normal path, exactly one file.
- **After:** `CHECK (kind IN ('overview','brand_presence','dashboard_section'))`.
- **Dashboard load:** cold compute **2,241–3,022 ms**; snapshot read **66–90 ms**; real
  route **~161 ms**, `served_from: "snapshot"`, `as_of: "27 Nov, 09:27"`. **~34× faster.**
- **Pending after 049: migration 031 only.** Nothing else applied; I ask before anything
  further.
- RLS is enabled on every `product_intel_*` table, and no table grants anything to
  `anon` or `authenticated`.

### A runner bug this exposed

`db.migrate --apply --allow-reviewed` could **never** apply a reviewed migration:
`apply_pending` cleared the refusal flags, then `apply_one` **re-ran the same
destructiveness check** and raised. That is why 049 failed the first time with a bare
`RuntimeError`. Fixed by passing the caller's reviewed decision into `apply_one`, with
strict behaviour unchanged for every other caller. I also added `--only NAME`, because
`--apply` walks every pending file in order and would otherwise attempt the 031 hold-out
first.

## 8. Verification

| Check | Result |
|---|---|
| `npm test` (frontend) | **1,096 passed** (was 1,068, +28) |
| `pytest -q` (backend) | **2,153 passed / 6 skipped** |
| `npm run build` | **✓ Compiled successfully in 2.8s, 0 errors** |
| `ruff check .` | **All checks passed** |
| ESLint (changed files) | **0 errors** (2 pre-existing warnings: `ProductThumb` `<img>`, an unused `err` in `settings/page.jsx`) |
| Playwright: Product Intel + Dashboard | **67 passed / 8 skipped** |
| Playwright: Settings | **30 passed** |
| Playwright: auth (R9) | **16 passed** |

Build output tail:

```
✓ Compiled successfully in 2.8s
Turbopack build encountered 8 warnings
...
├ ○ /product-intel
└ ○ /settings
ƒ Proxy (Middleware)
```

The **8 warnings are the same pre-existing ones** (`api/settings/route.js`,
`backendEnv.js`, `backendLauncher.js` dynamic `fs`). None from Product Intel, and no new
build-only failure.

The 8 skipped are the gated real-data spec. The full repo-wide Playwright suite was **not**
run as one command: it exceeds the one-hour tool cap, so the affected specs were run in
three chunks (Product Intel + Dashboard, Settings, auth), all passing.

**Real-data contracts re-run after the changes:** offers `0` mismatches; chips add up to
1,239; dashboard `gap_excluded_pairs: 35`, brand rank `loreal #1 of 6, 197 products`;
counts `verified 1,439 / competitors 16 / pending 200`.

**Top gaps, top 50, and the bundle evidence** are in `scripts/pi14_diagnose.mjs`, which
prints titles, sizes, barcodes, prices, the ratio, and the bundle verdict per pair.

## Files changed

**New**
`frontend/src/lib/productIntel/gapRules.js`, `noticeDismissal.js`,
`frontend/src/app/product-intel/ProductIntelNotice.jsx`,
`frontend/tests/productIntelGapRules.test.mjs`,
`productIntelNotice.test.mjs`, `productIntelStoreBrands.test.mjs`,
`frontend/e2e/product-intel-segmented.spec.mjs`,
`frontend/scripts/pi14_diagnose.mjs`, `pi14_dashboard_timing.mjs`,
`pi14_competitor_schedule.mjs`,
`backend/db/pi14_db_check.py`, `pi14_db_check.sql`, `pi14_objects.py`,
`docs/product-intel/db-check.md`.

**Changed**
`frontend/src/app/components/ProductIntelDashboardSection.jsx` (grid + gap rows),
`frontend/src/lib/productIntel/data.js` (gap eligibility, brand label exclusion,
counts), `frontend/src/lib/productIntel/text.js` (store-name keys),
`frontend/src/app/api/product-intel/brands/route.js` (footnote),
`frontend/src/app/product-intel/{PriceChangesTab,ScanPopup,BrandPresenceTab,piTheme}.jsx|js`,
`frontend/src/app/settings/page.jsx` (tab + panel removed, section guard),
`frontend/e2e/{product-intel-tracked-visibility,settings-labels-f210,auth-invite-reset-r9}.spec.mjs`,
`backend/db/migrate.py` (`--only`, reviewed fix),
`CHECKLIST.md`.

**Migrations applied: 049 only.** No other migration applied or recorded.

## Disclosures

1. **I attempted 031 by accident once.** `db.migrate --apply --allow-reviewed` walks
   every pending file, so it tried 031 before 049. It **failed with a `RuntimeError` and
   rolled back**, and 031 is still `not recorded` — verified afterwards. That failure is
   how I found the runner bug and added `--only`, after which only 049 ran. Nothing was
   applied twice and no data changed.
2. **"Check pack size" is NOT drawn in Price Comparison.** The gaps and medians exclude
   those pairs, but the marker you asked for needs a new field in that row payload. I
   left it out rather than silently widening the contract, and I am not claiming it.
3. **The brand fix is label-based, not key-based**, contrary to the mechanism you
   described. Keys were topic words; the label came from the vendor. I verified the
   actual cause on real data before writing the rule.
4. **Real-data screenshots still do not exist** — no session file, same as last time.
   The evidence here is the real route/function against the real database, not a mock.
5. **Two existing tests were changed** because they asserted the old notice layout and
   the removed Password tab; both are listed above.
6. **`migration_046`/`047` show `catalog: unknown`** in `db.migrate --status`. Their
   objects are present and recorded; this is a gap in the runner's catalog probe, not
   missing schema.
7. **The Fly machine change remains "decided, pending".** No `fly` command was run.
