# Product Intel — Final UI/UX Specification

Version 1.0 · 25 November 2026 · Specification only. Approving this document does not authorise implementation.

## 1. Purpose, scope and approval gates

Product Intel is a user-triggered module in the Cosmetics.lk content-intelligence app. It reads the public catalogues of 16 competitor webstores and our own store, matches products at SKU/variant level, and reports brand presence, price position and price changes.

- **In scope:** UI/UX, KPI definitions, matching rules, scan flows, states and the first-run acceptance checks.
- **Out of scope:** code, migrations, Fly/Vercel configuration, schedules (none in v1) and paid extraction (default cap US$0).
- **Gates:** G1 this specification approved → G2 agent prompt approved → implementation → G3 first-run acceptance report (local run, section 11) approved before anything is enabled on Fly or shown to the team. Colab runs v1–v4 replace the paid Phase 0 pilot, so no paid actor run is part of the plan.

## 2. Evidence the design relies on

Source: Colab run v4 on 25 Nov 2026 (1,006 requests, 640 s, 209 MB, nothing blocked) plus runs v1–v3. Counts are test-time values; the first real run recomputes them.

| Extraction route | Stores |
| --- | --- |
| Shopify public feed (11) | cosmetics.lk (through its myshopify address, because the custom domain returns 403), angelsbeauty.lk, blushme.lk, essentials.lk, janet.lk, libertystore.lk, luxessebeauty.lk, naturalcosmeticslk.com, orionxoxo.lk, runrabbit.lk, lk.spaceylon.com |
| WooCommerce Store API (3) | glowskinlk.com, kikibeauty.lk, realcosmetics.lk |
| Custom page parsers (3) | beautyharbour.lk (JSON-LD, page by page), hibeauty.lk (visible price), watsans.lk (JSON-LD, page by page) |

Facts that shape the UI:

- About 16,900 products across the 17 stores. Our store has 1,239 products and 1,244 variants; only Keune Tinta (6 colours) has variants.
- Our feed reports stock only when read with country=LK (82.4% in stock on page 1, against 0.1% for the plain feed). The per-product .js endpoint showed 78% in stock on 450 products.
- updated\_at in Shopify feeds is not a change signal. All change detection is our own comparison between scans.
- Barcodes: only essentials.lk, libertystore.lk and realcosmetics.lk publish GTINs in their feeds. Ours come from each product’s .js endpoint (444 of 450 probed were valid GTINs; reading all of them takes about 22 minutes, once).
- Brand: the vendor field is just the store name at angelsbeauty.lk, janet.lk, luxessebeauty.lk and naturalcosmeticslk.com, so brand there is derived from title or category and is less reliable.
- Slow stores: a full pass takes about 13.5 minutes at beautyharbour.lk and about 81 minutes at watsans.lk (about 42 minutes limited to our brands).
- 41 WooCommerce variable products (realcosmetics, glowskin) need one request each for exact variant price and stock.
- Our 1,244 items group into 1,048 product families (69 with several sizes). 5.9% of our items have no parseable size.

## 3. Shell and navigation

- **Sidebar:** one new item, Product Intel, after Competitor Intel and before Settings, route /product-intel. No other sidebar items or routes.
- **Tabs inside the page:** exactly four — Price Comparison, Brand Presence, Price Changes and Review Queue. The selected tab, filters, sort and page live in the URL query string, so views survive refresh and can be bookmarked. An old `?tab=overview` or `?tab=stores` bookmark opens Price Comparison without an error.
- **Header on every tab:** the title with a small "How matching works" info icon, a one-line subtitle, the primary Scan button, and one compact status line ("Last full scan <date> · updated <n> min ago") with a small icon refresh. There is no match-trust control: the system has one matching mode.
- **Scan popup:** replaces Stores & Scans, the scan dialog and the progress dialog. Our own catalogue is listed separately at the top. Every competitor row shows its status badge, last scan time, mode, product count and, for tracked stores, the tracked URL count with the words "tracked from verified matches only". It offers Scan all, Scan selected, a per-row scan, Stop, a rescan of only the failed or partial stores, a per-store error expander, a toast on completion or failure, and the last 10 runs. All existing safeguards are kept: domain lock, stop, the queued-with-no-worker message, the estimated duration and the long-scan note.
- **Design scope:** Product Intel styles live under `.pi-shell` only. Buttons, inputs, selects and textareas inherit Plus Jakarta Sans there (globals.css does not set a font on form controls, so they would otherwise fall back to Arial). No control is underlined; an external link uses an open-in-new-tab icon. Numbers use tabular figures and right alignment. No label is below 11 px. Status is never colour-only.
- **Reuse existing patterns:** PageStatus, StartingNote, ErrorPanel, DismissibleNotice, CompetitorPicker (store selection), CheckProgressDialog, StopScanDialog, ScanResultBanner, the existing dialog, table and cooldown conventions, and session-expiry handling. API routes live under /api/product-intel/\* behind the same authentication. Reviewer email and name are never rendered, following the sidebar convention; the audit trail stores the user id.

## 4. Vocabulary

### 4.1 Scan scope and scan status (per store, per scan)

Scope says what the scan set out to read; status says how that went.

| Scope | Meaning |
| --- | --- |
| Full catalogue | Every product the store lists, unfiltered |
| Brand-scoped | Only selected brands (for example watsans limited to our brands) |
| Tracked | Only known tracked product URLs |

| Status | Meaning |
| --- | --- |
| Complete | The scan read everything in its scope. Shopify: pagination ended on an empty or short page. WooCommerce: records read equal the X-WP-Total header. Custom stores: every sitemap product URL was attempted and at least 95% returned a price. |
| Partial | Some data was read but not all (stopped by the user, timeouts, parse rate below 95%). Observed items still update. |
| Blocked | 401, 403, CAPTCHA or robots.txt disallow; also a 429 that persists after the bounded retry. A Shopify feed request is paced 30 s from every other request to the same hostname, and a 429 is retried at most once: the retry waits the server's full `Retry-After` (numeric or HTTP-date) plus a small positive jitter, and if it is refused again the store stops and shows the status code. If the requested wait exceeds the worker's 150 s wait budget, nothing is slept and the store is deferred instead of being asked again too early. Every 429 also saves a per-hostname cooldown that outlives the process, so the next scan cannot start requesting that host inside the window. |
| Failed | Network error, parser break or unexpected response format. |
| Not checked | Never scanned, or not selected. |

Only a **Complete, Full catalogue** scan counts as a successful full catalogue scan. Brand-scoped and tracked scans never do, whatever their status.

### 4.2 Our record status (mutually exclusive, evaluated in this order)

1. **Excluded** – matches a predefined non-comparable rule (section 5.9). Shown with its reason. Not part of any denominator below.
2. **Matched** – at least one competitor offer is accepted in the current trust mode, even if every such offer is out of stock.
3. **Could not verify** – no accepted match, but a cause prevents a verdict: a candidate awaits review, an offer’s country edition is unverified, or an in-scope store has no Complete full scan yet.
4. **No comparable offer** – every in-scope store has a Complete full scan and none holds an accepted or pending candidate.

The four statuses partition our records: Matched + No comparable offer + Could not verify + Excluded = all our records. Price Comparison's position chips carry the same identity check in their counts.

### 4.3 Offer fields (every competitor offer)

- Stock: In stock, Out of stock or Unknown. Unknown is never silently turned into either.
- Price: regular price, sale price, original displayed text and currency, and a normalised numeric LKR value. A currency other than LKR is excluded from comparison until a conversion rule is approved.
- Edition: Same, Not stated on either side, Unverified or Mismatch (section 5.7).
- Provenance: source URL, extraction route, scan id, scan scope, stock source, observed-at timestamp.

## 5. Matching rules

### 5.1 Unit of comparison

The canonical comparison record is the individual sellable product/SKU/variant. Product families (brand plus normalised name with size removed) are used only for visual grouping and family-level navigation, never as a match. The six Keune Tinta colours stay six separate variant records under one product.

### 5.2 Priority

1. Equal valid GTIN (8, 12, 13 or 14 digits with a correct check digit).
2. Equal manufacturer code, where present (expected to be rare; the feeds carry almost none).
3. Brand plus normalised name plus size plus variant or colour.

Price is never used to decide a match.

### 5.3 Hard rules

- Two different valid barcodes are never matched automatically. The pair is held in the Review Queue flagged Barcode conflict, with Confirm Match disabled; only Reject Match and Different Variant are offered.
- Different sizes are never an exact match. They are siblings, comparable only by unit price (section 5.8).
- Different variants or colours are never an exact match.
- Different brands are never a match.
- Bundles never match single products.

### 5.4 One matching mode (verified only)

There is **one matching mode**. The Strict/Expanded toggle was removed in
CHECKPOINT 9. The system shows verified data only:

- barcode-verified matches;
- matches confirmed by an automatic rule (section 5.4a);
- matches confirmed by a reviewer.

A name match below 86%, or one with any conflict, is **not** a match and is not
queued either: the final model in CHECKPOINT 11 decides it (section 5.4a). An old
`?trust=expanded` bookmark is accepted and ignored; it can never select a
different mode and never returns an error. `trust_mode = 'strict'` is the only
value written, and the migrations 040/043 CHECK constraints are unchanged.

Price Comparison states which stores the numbers rest on ("N verified matches
across X of Y stores") and how the matches were verified: barcode, confirmed by
rule, confirmed by a reviewer. No sample size or accuracy figure is shown.

### 5.4a Automatic review rules (final model, CHECKPOINT 11)

Applied to every new or changed candidate, and once to existing rows. Price is
never read. A human decision is never overwritten, and a system decision a person
undid is never decided again.

| Rule | Condition | Outcome |
| --- | --- | --- |
| 1 | Both sides have a valid GTIN and the GTINs differ | Rejected, `barcode_conflict`; never queued |
| 2 | Both valid GTINs are equal | Accepted, `barcode_verified`; a title size typo or an unstated country edition does not undo a barcode |
| 3 | At most one side has a valid GTIN (or neither), name score >= 0.86, and no hard conflict | Accepted, confidence `confirmed`, `decision_detail = confirmed_by_rule`, recorded as a system decision |
| 4 | A hard conflict: both sizes known and different, a product-form conflict (cleanser vs lotion, shampoo vs conditioner), a shade/variant conflict, a bundle conflict, or two titles with different significant numbers | Never persisted for a new pair; an existing row is rejected. Not queued |
| 5 | One competitor offer maps to more than one own variant at >= 0.86 | Stays pending, `ambiguous_name`. Several competitor offers for the SAME own variant are duplicate listings and are allowed |
| 6 | One side states no size at all | Stays pending, `size_unknown` |
| 7 | Name score < 0.86 with no barcode evidence | Rejected, `below_threshold`; a NEW below-threshold pair is not persisted |

Country edition is ignored: it is neither a conflict nor a blocker. A variant
value that is only a size ("30ml") is ignored when the sizes agree. `"none"`
(neither title carries a number) is not a number conflict.

The legacy `reason` column keeps its 036 CHECK and receives a compatible class;
the precise cause lives in `decision_detail` (migration 045, additive). System
decisions carry `system_rule`, a review note with the rule and the score, and an
audit row with `reviewer_kind = 'system'` and an all-zero sentinel `reviewer_id`
(the column is NOT NULL and a UUID), which the UI always shows as "System".

### 5.5 Barcode agreement (measured, not asserted)

The 72.8% figure is removed from the product. It was a one-run, non-random,
three-store measurement of name-versus-barcode agreement, not precision, and the
product no longer quotes any sample size or accuracy number.

### 5.6 Barcode sources

Our barcodes come from a one-time backfill reading each of our product .js endpoints (about 22 minutes). Competitor barcodes come from feeds where published; for other Shopify competitors a per-product .js read can enrich candidates (v4 found barcodes this way at orionxoxo.lk and runrabbit.lk). Missing barcodes are left empty, never inferred.

### 5.7 Country and market edition

Edition is read from the title (for example Canada, Korea, USA).

- **Same:** both sides name the same country.
- **Mismatch:** both name different countries. The offer is excluded from comparison and listed greyed with the reason.
- **Not stated on either side:** comparable, with a neutral Edition not stated badge.
- **Unverified:** exactly one side names a country. The offer is shown with an Edition unverified badge and is excluded from KPIs. It never enters a country-specific price comparison silently.

### 5.8 Units and unit price

Unit price is LKR per 100 ml or per 100 g, computed only from a parsed size in ml, l, g or kg. Count-based sizes (for example 24 Patches) and unparsed sizes show a dash with a tooltip; nothing is guessed. Unit-price comparison across sizes sits in a separate panel labelled “Unit price comparison, not an exact match”, for the 69 multi-size families and for competitor siblings.

### 5.9 Predefined exclusions (counted separately, never as No comparable offer)

- Bundle SKUs (BU###; 35 at test time) and bundle-like titles.
- Zero or missing price.
- Non-product items such as Beauty Consultation.
- Currency other than LKR.
- Records manually excluded (a later addition).

Price Comparison shows a Could not verify tag on a row that has no verified match; the excluded count with its reason breakdown lives in the data-quality report rather than on screen.

## 6. KPI definitions

Symbols: T = all our records; X = Excluded; E = T − X (eligible); M = Matched in the current trust mode; A = matched records with at least one available comparable offer; r = cheapest available comparable competitor price ÷ our price, per record; t = tolerance (default 2%, configurable).

- **Effective price** = sale price if present, otherwise regular price, on both sides.
- **Available comparable offer** = in stock, price present and above zero, LKR, edition Same or Not stated, accepted in the current trust mode. Offers older than 7 days stay included but carry a stale badge.

| KPI | Formula | Shown as |
| --- | --- | --- |
| Matching coverage | M ÷ E | “n of N (p%)” and per-store coverage |
| Competitor cheaper | records with r < 1 − t ÷ A | “k of A (p%)” |
| Within tolerance (ties) | records with absolute value of r − 1 up to t ÷ A | “k of A (p%)” |
| We’re cheapest | records with r > 1 + t ÷ A | “k of A (p%)” |
| Competitor price index | median of r over A × 100 | value and “n = A”; 100 is parity, below 100 means competitors are cheaper |
| Matched, none available | M − A | sub-line under Matching coverage |
| No comparable offer | count ÷ E | “n of N” |
| Could not verify | count ÷ E | “n of N” with a cause breakdown |
| Excluded | X | “n of T” with a reason breakdown |
| Last successful full catalogue scan | latest Complete Full-catalogue scan per store; overall = oldest across enabled stores | timestamp plus “n stores never scanned” |

Checks: the three price-position rows add up to A, and M + No comparable offer + Could not verify + X = T. If a check fails, the page shows an error banner instead of numbers.

**Store price-position bars:** for store s, A\_s is the matched records where s has an available comparable offer. Each bar shows the cheaper, tie and we’re-cheapest shares of A\_s with the label “k of A\_s”. Below 10 records the bar is hatched and labelled Low sample; with none it reads No comparable offers. Same tolerance and denominators as above.

## 7. Tabs

Exactly four tabs. Common to all: filters kept in the URL with a Clear all action, a result count, and row expansion controlled by a button with `aria-expanded`.

### 7.1 Price Comparison (primary)

Parent row = one of our products; expansion shows our variants (usually one) and, under each, its competitor offers. Exact comparison happens at variant level.

The page header carries the verification line: "N verified matches across X of Y stores. A by barcode, B confirmed by rule, C confirmed by a reviewer. Price is never used to match." It replaces the old Overview banner, which read "Based on 0 of 0 stores" when the variant list it counted from was short.

One toolbar:

- **Search** over product name and SKU.
- **Position chips** (All, Competitor cheaper, Within tolerance, We're cheapest, No competitor offer) with counts. The chips are also the summary, so the separate KPI cards are gone.
- **Brand** and **Store** dropdowns.
- **More filters** popover: Stock, Record status, Edition, Family, Min gap %.
- No Sort/Direction/Rows controls and no Group-by-family toggle. Sorting is by clicking a column header; the page size is fixed.

| Column | Content |
| --- | --- |
| Product | Name, then brand · size · our SKU in muted text. No internal key |
| Our price | Shown once: the sale price with the regular price struck through, otherwise just the price |
| Cheapest competitor | Store and price |
| Gap | LKR and %, with a real minus sign |
| In stock at | "3 of 20 stores" |
| Our stock | In stock / Out of stock / Unknown |

There is no separate Confidence, Unit price, Status or Our SKU column. A "Could not verify" tag appears only when it adds information.

Expanded row: every competitor offer (store, their title, price, stock, an open-in-new-tab icon) and the evidence summary.

- **Out-of-stock offers** stay listed greyed with their price and an Out of stock label, and are excluded from every cheapest-available calculation.
- **Edition mismatch and unverified offers** are visible, greyed, with the reason, never dropped silently.

### 7.2 Brand Presence (primary)

A one-line explanation at the top says what the page shows and how to read a cell. The default view is the editable priority brand list (`product_intel_priority_brands` in public.settings) plus every brand we carry; a "Show all brands" toggle reveals the rest.

The matrix has brands in rows and stores in columns, ours first and highlighted. Each cell reads **in stock / total products**, or a dash. A dash carries a tooltip saying whether the store does not list the brand or has not been scanned, so the old verbose chips ("Could Not Verify", "Not Detected After Complete Scan") are gone. A legend sits under the filters, partial or never-scanned stores carry a small marker, and sections sort by how many stores carry the brand.

Expanding a brand shows its stores ranked by product count, each with the in-stock and out-of-stock split and our rank ("we are #3 of 9"). At 390 px the matrix becomes one card per brand listing each store's count.

### 7.3 Price Changes

- **Summary chips** with counts (Price drops, Price increases, Sold out, Back in stock) that act as filters.
- **Date presets** (24 h, 7 days, 30 days, Custom) instead of two raw date inputs.
- The separate Stock and Scan columns are gone; the Change column shows the transition ("In stock → Out of stock") and never a fake "LKR 0 (0.0%)" delta for a stock event.
- External links are an icon, and price history is an icon, not underlined text. No id is shown.
- Event rows always carry the product title from the joined offer; a truly missing title reads "Unknown product".
- A store with fewer than 50 tracked URLs is listed in a short note: price changes are only tracked for verified matches.

### 7.4 Review Queue

Title "Needs your decision (N)". After the final rules the queue is small: only a barcode disagreement, an ambiguous name and a missing size remain. The empty state reads "Nothing to review" with a summary of the last automatic decisions. "Decided by rules" with Undo is the secondary view. The weak, medium and edition reasons are no longer shown, because the rules decide them.

A navigation menu or a mention alone never means products are available.

- **Brand detail:** clicking a brand opens a panel per competitor with product, variant, regular and sale price, availability, URL and observed-at.
- **Brand names:** normalised through an alias table (Wella and wella, Loreal and L’Oreal).
- **Filters:** brand search, brands we carry or don’t carry, store, state. A Brands we don’t carry view lists brands competitors stock that we don’t (at v4: LA Girl, TIRTIR and Maybelline at blushme.lk, Simple at angelsbeauty.lk).

### 7.4 Price Changes

| Event | Rule |
| --- | --- |
| New product | First seen in a scan after the baseline scan of that store |
| Price increase / decrease | Effective price changed |
| Discount started / ended | A sale price or compare-at price appeared or disappeared |
| Sold out / Back in stock | Stock moved between In stock and Out of stock |
| Removed product | Absent from two consecutive Complete Full-catalogue scans; the event shows the first missing scan |

- **Never:** removal events from failed, blocked, partial, brand-scoped or tracked scans; stock events from or to Unknown; events caused by a change of read method (for example plain feed to country=LK) on our own store.
- **Feed:** starts after two valid snapshots of a store. Before that the tab explains that a baseline has been captured.
- **Columns:** timestamp; event; competitor; product (thumbnail, link); previous value; current value; change % and LKR; stock; scan.
- **Filters:** event type, store, brand, date range, matched products only.
- **Chart:** a product price history chart appears at four or more snapshots; below that it reads “Not enough history (n of 4)”.

### 7.5 Review Queue

- **Queue list:** our product; candidate; store; reason queued (Barcode conflict, Edition unverified, Size ambiguous, Medium name match, Weak name match, Strong name match, Re-review); confidence; age. Barcode conflicts sort first; Strong name matches sort last by default so they do not bury the other reasons. The reason filter includes Strong name.
- **Detail:** thumbnails and titles side by side, with an evidence table: barcode (ours, theirs, valid or not), manufacturer code, brand, normalised name, size, variant or colour, country edition. Prices are behind a Show prices (reference only) toggle because they are never used to match.
- **Actions:** Confirm Match, Reject Match, Different Variant (records a size or variant sibling). Each takes an optional note and offers a short Undo. Confirm Match is disabled on barcode conflicts.
- **Persistence:** decisions are keyed by our record and the competitor’s store and variant, so the same pair is not reviewed again. A pair returns as Re-review only when its evidence materially changes (a barcode appears or changes, or the parsed size changes); earlier decisions stay in the trail.
- **Audit trail:** who, when, decision, previous state, and a snapshot of the evidence. Confirmed matches become verified matches; rejected ones are never shown again unless the evidence materially changes.

## 8. Scan modes and the scan flow

- **Full Catalogue Discovery:** reads the whole catalogue; finds new products and brands; the only mode that can produce removal events or Not Detected verdicts.
- **Tracked Product Refresh:** re-reads known tracked product URLs for price and stock. Tracked products are those with accepted matches. For feed stores it runs the same feed read as a full scan, because that is as cheap. Its main value is the custom stores: roughly 4 minutes at beautyharbour.lk (about 245 matched URLs) against 13.5 for a full pass, and roughly 8 minutes at watsans.lk (about 269) against 42 to 81. It also handles WooCommerce variable products.
- **No automatic schedules in the initial release.** Scans start only when a person triggers them, and one scan per domain can run at a time.

### 8.1 Scan popup

1. **Scan type:** Full catalogue or Tracked.
2. **Our catalogue** is listed separately at the top, above the competitors, because it is not a competitor.
3. **Stores:** a checkbox per competitor with its status badge (Never scanned / Queued / Scanning with progress / Complete / Partial / Error), last scan time, mode, product count, and for tracked stores the tracked URL count with "tracked from verified matches only".
4. **Actions:** Scan all, Scan selected (n), a per-row Scan, Stop for a running scan, and a rescan limited to the failed or partial stores.
5. **Estimates:** duration comes from that store's last scan. On a first scan the popup says "Estimate from test runs, not yet measured here".
6. **Scope option for watsans.lk:** Our brands only (default, about 42 minutes) or All brands (about 81 minutes). Brand-scoped does not count as a full scan.
7. **Cost line:** "Cost US$0.00, free extraction" for free routes. Where Apify fallback is enabled, the row shows the estimate, the hard cap and the maximum records.
8. **Hard cap:** the configured paid-extraction cap, default US$0, meaning the fallback is disabled.
9. **Long scans:** selecting a store measured at 10 minutes or more shows the long-scan note (a full watsans scan is about 77 minutes) before starting.
10. **Recent scans:** the last 10 runs, each with time, mode and status.
11. **Confirmation:** nothing starts before the button is pressed.

### 8.2 After starting

- A progress panel shows each store with its status; Stop opens the confirmation dialog, and stopped stores end as Partial. A toast reports completion or failure.
- Closing the popup leaves background stores running; results appear as each store finishes.
- A store already scanning shows "Scan already running" and cannot be started again.
- Blocked stores show the status code and are not retried automatically.

## 9. States and UI rules

| State | Behaviour |
| --- | --- |
| Loading | Skeleton rows and cards at fixed height; the filter bar stays usable |
| Empty, never scanned | Explanation plus a primary Scan button |
| Empty, filtered | “No results for these filters” plus Clear all |
| Baseline only | Price Changes explains that changes appear after the next Complete scan |
| Partial or stale data | Dismissible banner naming the stores and the age of their data |
| Error | Error panel with retry and an error id; one failing store never blanks the page |
| Session expired | Existing sign-out handling |

Responsive: tables scroll horizontally inside their container with a sticky first column; below tablet width rows become expandable cards and filters move into a drawer. Keyboard focus and aria attributes follow the existing components. Competitor images are stored as small thumbnails for matched products only; if a thumbnail is missing a placeholder shows.

## 10. Interaction flows

1. **First scan:** Scan → popup → confirm → progress → toast. Price Comparison shows the baseline and Price Changes says no changes yet; coverage and the Review Queue fill in.
2. **Price check:** the Competitor cheaper chip → the filtered table → expand a row → open the competitor link.
3. **Brand investigation:** Brand Presence → search a brand → open its panel → see products, prices and stock per competitor.
4. **Review:** Review Queue → open a candidate → read the evidence → Confirm, Reject or Different Variant → the next candidate loads.
5. **Failed store:** the row badge turns red in the Scan popup → its error expander → Scan this store again.

## 11. First-run acceptance (gate G3)

Run locally after the build, before any Fly enablement. The result is one report that you approve.

### 11.1 country=LK read of our own store (five pages of 250)

1. **Pagination and coverage:** request pages of 250 until a short or empty page. Pass if the product-id set equals the plain feed’s (none missing, none extra) and the variant counts are equal. At test time that was 5 pages, 1,239 products and 1,244 variants.
2. **Currency and localised prices:** pass if 100% of variant prices parse as whole-LKR numbers and the shop currency is LKR. Compare each variant price with the plain feed; every difference is listed and held out of comparison until reviewed.
3. **Record completeness:** id, handle, title, variant id, price and availability present on 100% of records; vendor and image on at least 99%; no duplicate variant ids. Known non-products go to Excluded and are not failures.
4. **Stock agreement with .js:** on a stratified sample of at least 300 variants spread over all 5 pages (including available and unavailable ones), availability must agree on at least 95%, and the overall in-stock share must be within 5 points of the .js sample. Every disagreement is listed.
5. **Outcome:** pass → use the country=LK read. Fail → read stock per product through .js (about 22 minutes). Both unusable → our stock is Unknown, shown as Our stock unknown.
6. **Unknown edition:** the report counts our records that name a country and confirms that no offer with an unverified edition entered a verified KPI.

### 11.2 Other acceptance checks

- **Custom parsers:** beautyharbour.lk, watsans.lk and hibeauty.lk each report pages attempted and read, price, stock and SKU presence, and error classes.
- **Barcode backfill:** all 1,239 of our .js reads, with the valid-GTIN rate compared with the v4 result (444 of 450).
- **Matching report:** counts per record status, Strict coverage per store, barcode conflicts, edition-unverified offers, and the per-store barcode-agreement figures.
- **Safety:** a first scan creates no removal events; the status partition identity holds.

## 12. Defaults that need your approval

1. Tolerance for cheaper, tie and we’re-cheapest: 2%, configurable.
2. Low-sample threshold: fewer than 10 records.
3. Price-history chart threshold: four snapshots.
4. Complete thresholds: 95% price parse rate for custom stores; WooCommerce read count equal to X-WP-Total.
5. Edition rule in section 5.7 (Unverified when only one side names a country).
6. Confirm Match disabled for barcode conflicts.
7. Manufacturer-code-only matches are never a verified match; they wait in the Review Queue.
8. .js agreement test: at least 300 variants and at least 95% agreement.
9. Brand-scoped scans never count as full scans.
10. Apify fallback is a per-store opt-in, default off, cap US$0.
11. Stale-data badge after 7 days, with stale offers still included.
12. Removal events need two consecutive Complete Full-catalogue scans (already approved).
