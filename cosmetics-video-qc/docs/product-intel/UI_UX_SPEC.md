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
- **Tabs inside the page:** Overview, Price Comparison, Brand Presence, Price Changes, Review Queue, Stores & Scans. The selected tab, filters, sort, page and trust mode live in the URL query string, so views survive refresh and can be bookmarked. Price Comparison and Brand Presence are the primary business workflows; Overview cards deep-link into them.
- **Header on every tab:** page title, the Scan button (primary), last-scan status chip. There is no match-trust control: the system has one matching mode.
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
| Blocked | 403, 429, CAPTCHA or robots.txt disallow. The scan stops for that host, shows the status code, and is never retried automatically. |
| Failed | Network error, parser break or unexpected response format. |
| Not checked | Never scanned, or not selected. |

Only a **Complete, Full catalogue** scan counts as a successful full catalogue scan. Brand-scoped and tracked scans never do, whatever their status.

### 4.2 Our record status (mutually exclusive, evaluated in this order)

1. **Excluded** – matches a predefined non-comparable rule (section 5.9). Shown with its reason. Not part of any denominator below.
2. **Matched** – at least one competitor offer is accepted in the current trust mode, even if every such offer is out of stock.
3. **Could not verify** – no accepted match, but a cause prevents a verdict: a candidate awaits review, an offer’s country edition is unverified, or an in-scope store has no Complete full scan yet.
4. **No comparable offer** – every in-scope store has a Complete full scan and none holds an accepted or pending candidate.

The four statuses partition our records: Matched + No comparable offer + Could not verify + Excluded = all our records. The Overview shows this identity as a check.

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

A name match below 86%, or one with any conflict, is **not** a match: it waits
in the Review Queue. A manufacturer-code-only pair waits as well. An old
`?trust=expanded` bookmark is accepted and ignored; it can never select a
different mode and never returns an error. `trust_mode = 'strict'` is the only
value written, and the migrations 040/043 CHECK constraints are unchanged.

The Overview states which stores the numbers rest on ("based on N of M stores
with verified matches") and how the matches were verified: barcode, confirmed
by rule, confirmed by a reviewer. No sample size or accuracy figure is shown.

### 5.4a Automatic review rules

Applied to every new or changed candidate, and once to existing rows. Price is
never read.

| Rule | Condition | Outcome |
| --- | --- | --- |
| 1 | Both sides have a valid GTIN and the GTINs differ | Rejected, reason `barcode_differs` |
| 2 | Both valid GTINs are equal | Unchanged, stays `barcode_verified` |
| 3 | At most one side has a valid GTIN (or neither), same brand key, exact size agreement, no variant/shade, bundle or product-form conflict, edition neither mismatch nor unverified, name score >= 0.86, and the pair is the only candidate at >= 0.86 for both sides inside that store | Accepted, confidence `confirmed`, recorded as a system decision |

Rule 3 is blocked with reason `ambiguous_name` when either side has more than one
candidate at >= 0.86 inside the store. A human decision is never overwritten. A
system decision a person undid is never decided again by the rules. System
decisions carry `reviewed_by = 'system:rule:<name>'` semantics through
`product_intel_matches.system_rule`, a review note with the rule and the score,
and an audit row with `reviewer_kind = 'system'`.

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

The Overview shows the Excluded count with a reason breakdown.

## 6. KPI definitions

Symbols: T = all our records; X = Excluded; E = T − X (eligible); M = Matched in the current trust mode; A = matched records with at least one available comparable offer; r = cheapest available comparable competitor price ÷ our price, per record; t = tolerance (default 2%, configurable).

- **Effective price** = sale price if present, otherwise regular price, on both sides.
- **Available comparable offer** = in stock, price present and above zero, LKR, edition Same or Not stated, accepted in the current trust mode. Offers older than 7 days stay included but carry a stale badge; the Overview shows the oldest data age.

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

Checks: the three price-position rows add up to A, and M + No comparable offer + Could not verify + X = T. If a check fails, the Overview shows an error banner instead of numbers.

**Store price-position bars:** for store s, A\_s is the matched records where s has an available comparable offer. Each bar shows the cheaper, tie and we’re-cheapest shares of A\_s with the label “k of A\_s”. Below 10 records the bar is hatched and labelled Low sample; with none it reads No comparable offers. Same tolerance and denominators as above.

## 7. Tabs

Common to all tabs: server-side pagination (25, 50 or 100 rows; default 50) with the total shown; stable sorting; filters kept in the URL with a Clear all action; a result count; and row expansion controlled by a button with aria-expanded.

### 7.1 Overview

- **Scan health strip:** one chip per store showing status, scope and last scan time; click to open that store in Stores & Scans.
- **KPI cards** from section 6, each linking into Price Comparison with the matching filter applied.
- **Store price-position bars.**
- **Biggest gaps:** top 10 matched records where competitors are cheaper, by percentage, with thumbnail, our price, cheapest competitor and gap.
- **Latest changes:** the 10 newest events, shown once two valid snapshots exist.
- **Data quality card:** Excluded by reason, Could not verify by cause, edition unverified count, stores not Complete.

### 7.2 Price Comparison (primary)

Parent row = one of our products; expansion shows our variants (usually one) and, under each, its competitor offers. Exact comparison happens at variant level.

| Parent-row column | Content |
| --- | --- |
| Thumbnail | Our small stored thumbnail |
| Product | Brand, name, size; family chip |
| Our SKU | Internal code (for example CE18\_1) |
| Our price | Regular and sale |
| Our stock | In stock, Out of Stock here, or Our stock unknown |
| Status | Matched, No comparable offer, Could not verify, Excluded |
| Offers | available / total |
| Cheapest available competitor | Store and effective price |
| Difference | LKR and percentage (competitor minus ours) |
| Unit price | Ours → cheapest competitor (LKR/100 ml or 100 g) |
| Confidence | Barcode-verified, Confirmed, or Name match (Strong) |

Expanded offer rows: store; competitor thumbnail, title and link; regular and sale price; original text and currency; stock; edition; unit price; difference in LKR and %; confidence with an evidence summary; observed-at and source.

- **Filters:** brand, store, record status, trust mode, cheaper / tie / we’re cheapest, stock state, minimum gap %, edition state, family, text search over name and SKU.
- **Sorting:** gap %, gap LKR, brand, name, our price, offer count.
- **Out-of-stock offers** stay listed greyed with their price and an Out of Stock label, and are excluded from every cheapest-available calculation. Our own out-of-stock products are still compared, with the Out of Stock here badge.
- **Family navigation:** a Group by family toggle shows a family header listing its sizes. Each size remains its own record; the unit-price panel sits under the header.
- **Edition mismatch and unverified offers** are visible, greyed, with the reason, never dropped silently.

### 7.3 Brand Presence (primary)

A searchable matrix, brands in rows and competitors in columns. Each cell holds one state:

| State | Rule |
| --- | --- |
| Products Found | At least one product of the brand was read, with a count and an available count |
| Brand Page/Menu Only | A brand listing exists (for example a WooCommerce brand page) but no products were read for it. Shown only where a listing can be read cheaply |
| Not Detected After Complete Scan | The store has a Complete Full-catalogue scan and its brand source is reliable (vendor field or brand taxonomy) |
| Could Not Verify | The store is not Complete or not full-scope, or its brand is derived from titles (angelsbeauty.lk, janet.lk, luxessebeauty.lk, naturalcosmeticslk.com) |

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
- **Audit trail:** who, when, decision, previous state, and a snapshot of the evidence. Confirmed matches become Strict matches; rejected ones are never shown again.

### 7.6 Stores & Scans

| Column | Content |
| --- | --- |
| Store | Normalised website domain |
| Platform | Detected platform |
| Extraction method | Route and parser version (for example Shopify feed, WooCommerce Store API, custom JSON-LD) |
| Status and scope | Per section 4.1 |
| Last successful full scan | Timestamp |
| Last tracked refresh | Timestamp |
| Products | Latest count |
| Coverage | Read versus expected |
| Parser read rate | Custom stores: pages read of pages attempted |
| Duration | Last scan |
| Cost | US$0.00 for free routes; actual Apify cost only if Apify ran |
| Errors | Count, expandable to the error list |
| Brand source | Vendor field, brand taxonomy or title-derived |
| Barcodes | Feed, .js or none |
| Stock source | Feed, country=LK feed, .js or page |

- **Per-store actions:** Scan this store, a per-store Apify fallback toggle (default off), and a detail drawer with the evidence.
- **Scan history:** scan id, started, mode, scope, stores with status, duration, requests, cost, errors, triggered by.
- **Health:** a chip per store, shown here and on the Overview.

## 8. Scan modes and the scan flow

- **Full Catalogue Discovery:** reads the whole catalogue; finds new products and brands; the only mode that can produce removal events or Not Detected verdicts.
- **Tracked Product Refresh:** re-reads known tracked product URLs for price and stock. Tracked products are those with accepted matches. For feed stores it runs the same feed read as a full scan, because that is as cheap. Its main value is the custom stores: roughly 4 minutes at beautyharbour.lk (about 245 matched URLs) against 13.5 for a full pass, and roughly 8 minutes at watsans.lk (about 269) against 42 to 81. It also handles WooCommerce variable products.
- **No automatic schedules in the initial release.** Scans start only when a person triggers them, and one scan per domain can run at a time.

### 8.1 Scan popup

1. **Scan type:** Full Catalogue Discovery or Tracked Product Refresh.
2. **Stores:** all 17 on by default, in the existing store picker. A table shows, per store: extraction method, estimated duration, maximum records, and cost.
3. **Estimates:** duration comes from that store’s last scan. On a first scan the popup says “Estimate from test runs, not yet measured here”.
4. **Scope option for watsans.lk:** Our brands only (default, about 42 minutes) or All brands (about 81 minutes). Brand-scoped is labelled as such and does not count as a full scan.
5. **Cost line:** “Cost US$0.00, free extraction” for free routes. Where a store has Apify fallback enabled, the row shows the estimate, the hard cap and the maximum records. If the cost cannot be estimated reliably, the popup says so, requires an acknowledgement checkbox, and enforces the cap.
6. **Hard cap:** the configured paid-extraction cap, default US$0, meaning the fallback is disabled. A scan stops when the cap is reached.
7. **Background note:** beautyharbour.lk and watsans.lk show “Runs in the background; you can close this window”.
8. **Confirmation:** button reads “Start scan (n stores)”. Nothing starts before it is pressed.

### 8.2 After starting

- A progress dialog shows each store with its status; a Stop action opens the confirmation dialog, and stopped stores end as Partial.
- Closing the dialog leaves background stores running. A banner reports completion with per-store results, and failures link to the Stores & Scans errors.
- A store already scanning shows “Scan already running” and cannot be started again.
- Blocked stores show the status code and are not retried.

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

1. **First scan:** Scan → popup → confirm → progress → banner. The Overview shows baselines and no changes; coverage and the Review Queue fill in.
2. **Price check:** Overview → Competitor cheaper card → Price Comparison filtered → expand a row → open the competitor link.
3. **Brand investigation:** Brand Presence → search a brand → open its panel → see products, prices and stock per competitor.
4. **Review:** Review Queue → open a candidate → read the evidence → Confirm, Reject or Different Variant → the next candidate loads.
5. **Failed store:** the chip turns red → Stores & Scans → error list → Scan this store again.

## 11. First-run acceptance (gate G3)

Run locally after the build, before any Fly enablement. The result is one report that you approve.

### 11.1 country=LK read of our own store (five pages of 250)

1. **Pagination and coverage:** request pages of 250 until a short or empty page. Pass if the product-id set equals the plain feed’s (none missing, none extra) and the variant counts are equal. At test time that was 5 pages, 1,239 products and 1,244 variants.
2. **Currency and localised prices:** pass if 100% of variant prices parse as whole-LKR numbers and the shop currency is LKR. Compare each variant price with the plain feed; every difference is listed and held out of comparison until reviewed.
3. **Record completeness:** id, handle, title, variant id, price and availability present on 100% of records; vendor and image on at least 99%; no duplicate variant ids. Known non-products go to Excluded and are not failures.
4. **Stock agreement with .js:** on a stratified sample of at least 300 variants spread over all 5 pages (including available and unavailable ones), availability must agree on at least 95%, and the overall in-stock share must be within 5 points of the .js sample. Every disagreement is listed.
5. **Outcome:** pass → use the country=LK read. Fail → read stock per product through .js (about 22 minutes). Both unusable → our stock is Unknown, shown as Our stock unknown, with an Overview warning.
6. **Unknown edition:** the report counts our records that name a country and confirms that no offer with an unverified edition entered a Strict KPI.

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
