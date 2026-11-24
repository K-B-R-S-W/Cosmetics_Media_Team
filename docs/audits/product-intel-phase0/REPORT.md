# RUN 16 — Product Intel, Phase 0 (read-only audit + capped actor pilot)

| | |
|---|---|
| Branch | `audit/product-intel-phase0` |
| Base | `origin/main` @ `c8b4ad97c53748e5ed2ce9176281b123d1b72ec7` |
| Status | **Steps A and B complete. Step C (paid pilot) NOT STARTED — awaiting CHECKPOINT 1.** |
| Apify spend | **US$0.00** |
| Report path | `docs/audits/product-intel-phase0/REPORT.md` |

Only new files under `docs/audits/product-intel-phase0/**` were created. No migration, no
scheduled job, no UI change, no `.env.example` edit, no database write, no Fly/Vercel/Supabase
config change. Raw datasets are on `E:\product-intel-phase0-raw\` (outside git).

---

## 1. Verdict and recommendation

1. **The brief is not in the repository.** No `competitor_brand_intelligence_claude_brief.md`
   exists anywhere in the tree. Every claim it is said to contain is therefore unverified by
   construction, and I checked the seed cases against live data instead.
2. **The account cannot spend the Phase 0 budget.** The Apify subscription is `FREE` with
   `maxMonthlyUsageUsd: 10`. A $15.00 cap is unreachable; the effective ceiling is **$10.00**.
3. **A full two-actor pilot does not fit that ceiling.** The run-by-run plan for the two
   proposed actors totals **$11.02** against $10.00. Either the actor list, the store list or
   the ceiling has to change — this needs your decision (see §11, Q1).
4. **Recommended actor pair: `owlabee/ecommerce-scraper` + `topapi/ecommerce-product-scraper`.**
   Not the brief's `apify/e-commerce-scraping-tool`: at FREE tier it charges **$0.006/product**,
   so one full run of `blushme.lk` (623 products) costs $3.74 — it alone would eat 83% of a
   whole pilot allocation, and it has **no variant-splitting and no GTIN input**.
5. **`topapi` is the standout**: $0.00045/product (13× cheaper than `apify`), 36 input
   properties, explicit `includeVariants`/`splitVariants`/`onlyWithGtin`, and three separate
   item caps. It is the only candidate with everything the product needs.
6. **`owlabee` is cheaper still ($0.0007/product) but unproven:** 19 lifetime runs, 1 user,
   0 reviews, and its newest pricing entry is 15 days old. It is the right *second* actor only
   because it claims many platforms; treat its results as provisional.
7. **10 of 17 competitor domains are Shopify**, so a Shopify-specialist actor is viable —
   `subimpact/shopify-store-products` ($0.0005/product) covers **8,972 of the 10,174**
   measurable products. It is the better choice if platform breadth is not required.
8. **Our own store blocks its catalogue API**: `cosmetics.lk/products.json` returns **403**
   although robots.txt permits it. Our products are still readable via sitemap + JSON-LD, so
   matching is possible, but it needs a different fetcher than the competitors'.
9. **GTIN matching is possible but only via SKU.** Shopify's public JSON has **no `barcode`
   key at all**; 6,054 of 11,218 competitor variants (54%) nevertheless carry a valid GS1
   number in `sku`. A pipeline that reads only `barcode` would wrongly conclude no GTINs exist.
10. **Nothing in the existing `apify_client.py` passes any spend cap** to any actor run, so
    Phase 1 must add that itself; the resolver, by contrast, already supports a new workload
    with **no code change**.

---

## 2. Repo findings (Step A) and the exact Phase 1 change list

Evidence file: `data/repo_findings.json`. All paths are relative to `cosmetics-video-qc/`.

### 2.1 `backend/competitors/apify_client.py` (1,536 lines)

| Item | Location | Finding |
|---|---|---|
| `_get_tokens(workload)` | `competitors/apify_client.py:91` | Builds names dynamically: `slot1_name = f"APIFY_API_TOKEN_{w_key}_1"` (`:94`), `slot2_name = …_2` (`:95`). |
| Resolution call | `competitors/apify_client.py:117` | `resolve_provider_values(names, force=True)` → `config/provider_settings.py:69`, which checks the `settings.__system_api_keys` DB row first, then `os.getenv`. |
| Slot selection | `competitors/apify_client.py:118-119` | `slot1 = resolved[slot1_name] or resolved[base_name]`; `slot2 = resolved[slot2_name]`. |
| Workload-specific branches | `:98`, `:109`, `:1297`, `:1307` | `facebook`, `profile_reserve`/`reserve`, `meta_ads` only. **`product_intel` is not special-cased.** |
| Failover | `:285` `_call_actor_with_failover` | `:297` gets both slots; `:301-305` builds the try list; `:379-385` retries on 401/402/403/429 or `rate limit`/`quota`/`unauthorized`/`forbidden` **only from Slot 1**; any other error re-raises immediately. |
| Cost reconciliation | `:263` `_charged_event_cost` | Sums `charged_event_counts` × `pricing_per_event.actorChargeEvents[].eventPriceUsd`. `:343-359` reads run detail and prefers the larger of `usageTotalUsd` and the event total. **It reads the flat `eventPriceUsd`, so a tiered event returns `None`** — the same trap that made three of five actors look free in Step B. |
| Timeouts | `:150-153` | `APIFY_HTTP_TIMEOUT_SEC=60`, `APIFY_MAX_RETRIES=3`, `APIFY_WAIT_TIMEOUT_SEC=60`, `APIFY_RUN_DEADLINE_SEC=600`. |
| Deadline mechanism | `:172` `_run_with_deadline` | Daemon thread + `join(deadline)`; raises `ApifyStallError` (`:156`). The thread is abandoned, not killed. |
| **Spend caps** | `:315-323` | `client.actor(actor_id).call(run_input=…, wait_duration=…)` — **only two arguments**. No `max_items`, no `max_total_charge_usd`, no `memory_mbytes`, no `run_timeout`. |

### 2.2 Can a new workload `product_intel` work without code changes?

**Yes — for token resolution. No — for everything else.**

*Yes*: `_get_tokens` is driven entirely by the workload string, so
`APIFY_API_TOKEN_PRODUCT_INTEL_1/_2` resolve through the existing `_1` primary / `_2`
failover path with zero edits to `apify_client.py`. Both variables already exist in
`backend/.env` (verified set, length 46, and they are **different values**, so failover is
real). Verified in `data/repo_findings.json` → `token_resolver.resolver_is_dynamic: true`.

*No*, because Phase 1 must still change:

| # | Change | File / symbol |
|---|---|---|
| 1 | Register the workload + actor ids | `competitors/apify_client.py:33` `APIFY_ACTORS` (add `product_intel` → chosen actor) |
| 2 | A `product_intel` fetch function | new `competitors/product_intel.py` (mirror of `fetch_competitor_ads`) |
| 3 | **Pass the spend caps** | `apify_client.py:315-323` — add `max_items`, `max_total_charge_usd`, `memory_mbytes`, `run_timeout`. This is the single most important change; verified supported by `apify-client 3.1.3` (`scripts/verify_run_options.py`). |
| 4 | **Tiered pricing in cost reconciliation** | `apify_client.py:263` `_charged_event_cost` — fall back to `eventTieredPricingUsd[<plan>]`, else it silently reports no cost for most pay-per-event actors |
| 5 | Document the two tokens | `backend/.env.example` §6 (near `:129-204`) |
| 6 | Document them in the frontend example | `frontend/.env.example` **only if** the Settings page exposes them |
| 7 | Teach the env test the new names | `tests/test_env_example_complete.py:56-68` (`BACKEND_DYNAMIC_NAMES` workload tuple) and `:83-87` (`FRONTEND_DYNAMIC_NAMES`) |
| 8 | Blank-numeric coverage, if new numeric settings are added | `tests/test_blank_numeric_env.py:25-41` (`IMPORT_TIME_READS`) |
| 9 | Settings UI key groups + policy | `frontend/src/lib/settingsKeyPolicy.js` `KEY_GROUPS` (only if surfaced in the UI) |

`tests/test_env_example_complete.py` would **fail today** if a `product_intel` token were
read by the backend, because `BACKEND_DYNAMIC_NAMES` does not list the workload. Nothing
currently reads the name, so the suite is green — but items 7 and 5 must land together.

### 2.3 The competitor registry

| Fact | Location |
|---|---|
| `competitors` keyed by platform+handle, not by brand | `db/manage_competitors.py:273` `upsert(..., on_conflict="platform,handle")` |
| `website_domain` + `alternate_domains` added | `db/migration_019_competitor_website_domain.sql:14-15` |
| Domain normalisation (single source of truth) | `competitors/domains.py:44` `normalize_domain`, `:77` `normalize_domains`, `:97` `competitor_domains` |
| Max alternates | `competitors/domains.py:16` `MAX_ALTERNATE_DOMAINS = 3` |
| Social/shortener hosts rejected | `competitors/domains.py:19-37` `REJECTED_HOSTS` |
| JS twin (must not drift) | `frontend/src/lib/competitorStore.js` `normalizeDomain` |

Measured on the live table (read-only): **67 rows, 17 brands, 17 distinct domains.**

### 2.4 Scan identity, locking, queueing

| Fact | Location |
|---|---|
| Scope key shape `<run_type>:<platform>:<target>[:<days>]` | `competitors/run_scope.py:58` `scope_key`, joined at `:77` |
| Target normalisation | `competitors/run_scope.py:47` `canonical_target` (lowercase, strip `@`, `""`→`all`) |
| Legacy run-type fold | `competitors/run_scope.py:30` `RUN_TYPE_ALIASES` |
| One active row per scope | `db/migration_028_scraper_run_scope_key.sql:68-70` partial unique index `uq_scraper_runs_active_scope` on `scope_key WHERE status IN ('queued','running')` |
| Schedule is DB-driven, fail-closed | `competitors/schedule_tick.py:22` `SETTINGS_KEY = "competitor_schedule"`; missing/invalid → nothing enqueued (`:92-119`) |
| Run types | `competitors/schedule_tick.py:25-27` `competitor_posts`, `competitor_ads`, `competitor_profiles` |
| Duplicate-enqueue handling | `competitors/schedule_tick.py:252-260` treats `23505`/`duplicate key` as success-by-other-path |
| On-demand wake | `frontend/src/lib/wakeWorker.js:169` `POST /v1/apps/{app}/machines/{machine}/start`; needs `FLY_API_TOKEN`, `FLY_APP_NAME`, `FLY_WORKER_MACHINE_ID` (`:140-146`) |
| Idle exit | `backend/worker/idle_exit.py:24` `observe(now, queue_empty, active_job)`; `WORKER_IDLE_EXIT_SEC` default `0` = never exit (`.env.example:318`) |

**How a website-domain-level scan identity fits:** `scope_key` already accepts an arbitrary
`target` string and sanitises it (`run_scope.py:53-55`), so
`product_intel:web:<domain>` is a legal key **with no schema change** — e.g.
`scope_key("product_intel", "web", "libertystore.lk")` →
`product_intel:web:libertystore.lk`. The existing partial unique index then gives per-domain
locking for free. What does *not* fit: `canonical_target` lowercases and strips a leading `@`,
which is harmless for domains, and `_active_run_exists` (`schedule_tick.py:199-229`) compares
against `platform`/`all` — a domain scan must not reuse that helper unchanged, because it
would treat every domain as the same work.

### 2.5 Existing Apify cost tracking

18 cap sites exist (`data/repo_findings.json` → `existing_cost_caps`). The closest precedent
is `competitors/ad_capture.py:107-147` `ProfileCostBudget`: `reserve()` refuses when
`spent + estimate > cap`, `settle(actual)` replaces the estimate, and a lock makes it safe
under parallel captures. Phase 0's ledger deliberately copies that shape, with one addition:
it also enforces a **total** ceiling, not only a per-run one.

Caps that exist today: `COMPETITOR_PROFILE_COST_CAP_USD` (0.25), `COMPETITOR_PROFILE_CALL_EST_COST_USD`
(0.01), `POST_REFRESH_MAX_USD` (0.25), `TIKTOK_ADS_SWEEP_BUDGET_USD` (1.00),
`GOOGLE_ADS_BUDGET_USD` (0.50), `DAILY_BUDGET_USD` (5), `OCR_MAX_COST_USD` (0.50),
`AI_FINDERS_MAX_COST_USD` (0.30). **All are per-sweep, none is a monthly cap, and none is
enforced by the actor.**

### 2.6 Frontend and tests

| Fact | Location |
|---|---|
| Nav links | `frontend/src/app/components/NavLinks.jsx:21-26` — array of `{href,label,icon}` |
| Existing routes | `src/app/`: `analyzer`, `api`, `auth`, `competitors`, `components`, `forgot-password`, `login`, `settings` |
| **`/product-intel` route goes here** | new `frontend/src/app/product-intel/page.jsx`; add one entry to `NavLinks.jsx:21-26` and use the `TrendingUp` icon |
| Playwright | `frontend/e2e/*.spec.mjs` (one flat directory, 40+ specs), driven by `scripts/e2e.mjs` (`package.json:14`) |
| Other FE tests | `node --test tests/*.test.mjs` (`package.json:11`) |

### 2.7 Migrations

* Highest existing number: **031** (`db/migration_031_prediction_status_unavailable.sql`).
* **Phase 1 starts at 032.**
* 30 migration files, one intentional gap: 013 never existed (`db/reviewed_migrations.py:126-128`).
* Rules that apply:
  * `db/migrate.py:36-43` refuses `DROP`, `TRUNCATE`, `ALTER COLUMN TYPE`, `ADD CONSTRAINT`,
    `DELETE`/`UPDATE` without a nearby `WHERE`.
  * `db/migrate.py:93-102` refuses `CREATE TABLE`/`ADD COLUMN`/`CREATE INDEX` without
    `IF NOT EXISTS`.
  * A refused file may still run if its exact bytes are pinned in
    `db/reviewed_migrations.py:37` (16 entries today) and the runner is given `--allow-reviewed`;
    a changed file stops matching (`:131`).
  * DDL defaults to a **dry run**; `--apply` is explicit (`migrate.py:358`).

---

## 3. Registry findings

Source: `data/registry_snapshot.json` (read-only transaction). **67 rows, 17 brands, 17 distinct
domains, 0 rows with an unusable domain value, 2 rows with no domain at all.**

### 3.1 `cosmetics.lk` — our own store

**The row exists, and `is_own = true` on all 5 of its rows.**

| platform | is_active | is_own |
|---|---|---|
| facebook | **false** | true |
| facebook | true | true |
| instagram | true | true |
| tiktok | true | true |
| youtube | true | true |

Two rows share `platform='facebook'`, distinguished only by `handle` — which is exactly why
the domain, not the row, is the right unit for a website scan. One of the five is inactive.

### 3.2 Distinct scan targets

| domain | rows | brand(s) | active / inactive | alternates |
|---|---|---|---|---|
| angelsbeauty.lk | 4 | angel beauty | 4 / 0 | – |
| beautyharbour.lk | 6 | beautyharbour.lk | 4 / 2 | – |
| blushme.lk | 3 | Blushme | 3 / 0 | – |
| cosmetics.lk | 5 | Cosmetics.lk | 4 / 1 | – |
| essentials.lk | 4 | essential.lk | 4 / 0 | – |
| glowskinlk.com | 3 | Glow Skin | 3 / 0 | – |
| hibeauty.lk | 3 | hibeauty.lk | 3 / 0 | – |
| janet.lk | 4 | Janet | 4 / 0 | – |
| kikibeauty.lk | 4 | Kiki beauty | 4 / 0 | – |
| libertystore.lk | 4 | libertystore.lk | 4 / 0 | – |
| lk.spaceylon.com | 5 | Spa Ceylon | 4 / 1 | spaceylon.com |
| luxessebeauty.lk | 2 | luxessebeauty.lk | 2 / 0 | – |
| naturalcosmeticslk.com | 3 | Nautral Cosmeitcs | 3 / 0 | – |
| orionxoxo.lk | 4 | orion xo | 4 / 0 | – |
| realcosmetics.lk | 3 | Real Cosmetics | 3 / 0 | – |
| runrabbit.lk | 4 | runrabbit | 4 / 0 | – |
| watsans.lk | 4 | watsan.lk | 4 / 0 | watsans.com |

* **16 competitor domains + 1 own domain = 17 targets.**
* Rows per domain: 2–6 (mean 3.9). A domain-level scan collapses 67 rows into 17 units.
* **7 rows are inactive** across 4 domains (beautyharbour ×2, cosmetics.lk ×1, lk.spaceylon ×1) —
  a scan driven by `is_active` would still cover those domains, so `is_active` must not be the
  domain-level filter.
* **2 rows carry alternates**: `lk.spaceylon.com` → `spaceylon.com`, `watsans.lk` → `watsans.com`.
  Both alternates are real, separately-crawlable hosts; Phase 1 must decide whether an
  alternate is the same scan target or a second one.
* **2 rows have no `website_domain`**: `Janet` (instagram) and `Spa Ceylon` (tiktok). Both
  brands are still covered by their other rows, so no brand is lost.
* **Cosmetic data-quality issues found, not fixed:** brand names are inconsistent
  (`essential.lk` vs domain `essentials.lk`; `Nautral Cosmeitcs` is a typo for "Natural
  Cosmetics"; `beautyharbour.lk`, `hibeauty.lk`, `libertystore.lk`, `luxessebeauty.lk`,
  `runrabbit` and `watsan.lk` use a domain-ish string as the brand name). Brand is not a
  reliable match key; the domain and the platform handles are.

**Difference from the brief's domain table: cannot be assessed — the brief is absent.** The
brief also named 16 competitors; the registry has 16 competitor domains plus our own, which
matches in count only by coincidence.

---

## 4. Platform detection (all 17 domains)

Source: `data/platform_probe.json`. One request/second/domain, robots.txt obeyed, hard stop
on 403/429/CAPTCHA. **No domain was blocked and no CAPTCHA was detected.**

| domain | platform | conf | evidence | sitemap | product URLs (distinct) | JSON products |
|---|---|---|---|---|---|---|
| angelsbeauty.lk | shopify | high | `powered-by: Shopify`, `cdn.shopify.com` | yes | 510 | **510** |
| beautyharbour.lk | custom-storefront | medium | `X-Powered-By: PHP/8.2.35`, `Server: LiteSpeed` | yes | 386 | – |
| blushme.lk | shopify | high | `powered-by: Shopify`, `cdn.shopify.com` | yes | 623 | **623** |
| **cosmetics.lk** (own) | shopify | high | `powered-by: Shopify`, `cdn.shopify.com` | yes | 1239 | **403 refused** |
| essentials.lk | shopify | high | `powered-by: Shopify`, `cdn.shopify.com` | yes | 2716 | **2716** |
| glowskinlk.com | woocommerce | medium | `woocommerce`, `wp-content` | yes | 313 | – |
| hibeauty.lk | custom-storefront | medium | `X-Powered-By: Next.js`, 953 × `_next` | yes | 34 | – |
| janet.lk | shopify | high | `powered-by: Shopify` | yes | 154 | **154** |
| kikibeauty.lk | woocommerce | medium | `woocommerce` | yes | 365 | – |
| libertystore.lk | shopify | high | `powered-by: Shopify` | yes | 3928 | **3928** |
| lk.spaceylon.com | shopify | high | `powered-by: Shopify` | yes | 1196 | **1202** |
| luxessebeauty.lk | shopify | high | `powered-by: Shopify` | yes | 154 | **154** |
| naturalcosmeticslk.com | shopify | high | `powered-by: Shopify` | yes | 274 | **274** |
| orionxoxo.lk | shopify | high | `powered-by: Shopify` | yes | 397 | **397** |
| realcosmetics.lk | woocommerce | medium | `woocommerce` | yes | 1196 | – |
| runrabbit.lk | shopify | high | `powered-by: Shopify` | yes | 215 | **216** |
| watsans.lk | custom-storefront | medium | `Server: Apache`, `X-Powered-By: PHP/8.3.37` | yes | 2787 | – |

**Platform mix: 10 Shopify, 2 WooCommerce, 3 custom, 0 unknown.** Every domain has a sitemap.

### 4.1 Two measurement traps I had to find and fix

1. **Shopify publishes a localized mirror of every sitemap.** `janet.lk/sitemap.xml` lists both
   `sitemap_products_1.xml` and `si/sitemap_products_1.xml` (Sinhala), so a naive count
   **doubles**: janet read 308 before deduplication, 154 after; orionxoxo 890 → 397;
   runrabbit 430 → 215. The count is now of distinct product paths with the locale segment
   removed. Anyone building coverage on "count `<loc>` entries" will overstate coverage by 2×.
2. **`beautyharbour.lk` lists every product twice** — once on `www.beautyharbour.lk` and once on
   the apex, 771 entries for 386 real products.

### 4.2 Where the sitemap and the JSON disagree

| domain | sitemap | JSON | delta | explanation |
|---|---|---|---|---|
| lk.spaceylon.com | 1196 | 1202 | +6 | 6 published products are absent from the sitemap |
| runrabbit.lk | 215 | 216 | +1 | same |
| **cosmetics.lk** (own) | 1239 | **403** | n/a | storefront refuses `/products.json` while robots permits it |

`cosmetics.lk` is the notable one. Verified twice, independently:

```
robots allows /products.json : True
/products.json status         : 403 HTTP 403
```

So our own catalogue is only reachable through sitemap + per-product JSON-LD. A spot-check of
one cosmetics.lk product page returned **200 with a parseable `Product` JSON-LD block**
(`sku`, `availability` present; the sampled page was a "Beauty Consultation" service with
`price: null`). **Phase 1 needs a JSON-LD fetcher for our own store — one request per product,
~1,239 requests.**

### 4.3 Ground truth for coverage

`data/catalogue_ground_truth.json`: **10,174 products** across the 10 measurable Shopify
stores (own store excluded, its JSON is 403). This is the denominator Step D would use.

---

## 5. Verified actor table (Apify metadata as of 2026-11-24)

Sources: `data/actor_verification.json`, `data/actor_pricing_tiers.json`. Read-only API calls;
no run started. **Prices are the `FREE` tier, because that is this account's plan** — Apify
quotes pay-per-event prices per plan tier, and reading the flat `eventPriceUsd` returns `null`
for most actors (that is why a naive read makes three of these look free).

| | `apify/e-commerce-scraping-tool` | `owlabee/ecommerce-scraper` | `topapi/ecommerce-product-scraper` | `subimpact/shopify-store-products` | `digital_influx/product-data` |
|---|---|---|---|---|---|
| Pricing model | PAY_PER_EVENT | PAY_PER_EVENT | PAY_PER_EVENT | PAY_PER_EVENT | PAY_PER_EVENT |
| Primary event | `push-product` | `product-scraped` | `product` | `product-scraped` | `product` |
| **Price/product (FREE)** | **$0.006** | **$0.0007** | **$0.00045** | **$0.0005** | **$0.004** |
| Start fee | $0.0001 | $0.00005 | – | – | $0.00005 |
| Billing events | 10 (product, search, residential, browser-render, review, seller, ai-summary, influencer, unblocker, start) | 5 (product, change, catalog-page, product-page, start) | 3 (product, residential, unblocker) | 1 (product) | 2 (product, start) |
| Min charge cap | **$1.00** | $0.05 | – | – | – |
| `maxTotalChargeUsd` honoured | **yes** | **yes** | **yes** | **yes** | **yes** |
| Item-cap inputs | `maxProductResults` | `maxProductsPerStore` | `maxProductResults`, `maxResultsPerUrl`, `maxListingPages` | `maxItems`, `maxProductsPerStore` | `maxProductsPerStore` |
| Store-crawl inputs | `listingUrls` | `storeUrls`, `productUrls` | `storeUrls`, `listingUrls`, `startUrls` | `storeUrls` | `storeUrls`, `productUrls` |
| **Variant controls** | **none** | `granularity` | **`includeVariants`, `splitVariants`** | `includeVariants` | `includeVariants` |
| GTIN controls | **none** | none | **`onlyWithGtin`** | none | none |
| Input properties | 39 | 9 | **36** | 6 | 10 |
| Last update | 2026-11-24 | 2026-11-09 | 2026-11-21 | 2026-11-19 | 2026-11-21 |
| Lifetime runs | **1,450,207** | 19 | 85 | 41 | 117 |
| Lifetime users | 16,534 | **1** | 10 | 3 | 21 |
| Reviews / rating | 53 / **4.31** | **0 / –** | 0 / – | 0 / – | 0 / – |
| Last-30-day runs | 101,672 (98,605 OK) | 16 | 40 (7 failed) | 15 (3 aborted) | 66 |
| Default timeout / memory | 900 s / 512 MB | 3600 s / 512 MB | 3600 s / 512 MB | 3600 s / 256 MB | 3600 s / **4096 MB** |

### 5.1 Account usage and limits (email and token never read or printed)

```
plan                      : FREE
monthly cycle             : 2026-11-23 → 2026-12-22
monthly usage so far      : $0.000024
maxMonthlyUsageUsd        : $10        <-- binds Phase 0
maxMonthlyActorComputeUnits: 625
maxConcurrentActorJobs    : 5
dataRetentionDays         : 7
```

`dataRetentionDays: 7` matters for Phase 1: dataset IDs expire in a week, so anything the
product needs must be copied out of Apify, not referenced.

### 5.2 Corrections to the brief's actor claims

* The brief described `apify/e-commerce-scraping-tool` as a reference candidate. It is
  genuinely popular and rated, but at this account's tier it is **13× the cost of `topapi`**
  and has **no variant splitting and no GTIN input** — two of the fields §7 of this report
  shows are essential.
* No actor advertises `maxTotalChargeUsd` in its **input schema**; the cap is a **run-level
  API option**. Because `apify-client 3.1.3` exposes it (`max_total_charge_usd` →
  `maxTotalChargeUsd`), the cap is enforceable for **all five** — proven without spending by
  `scripts/verify_run_options.py`.
* `apify`'s **$1.00 minimum charge cap** means its smoke test cannot fit the brief's $0.50
  smoke allocation. That is a concrete, arithmetic conflict, not a preference.

---

## 6. Pilot results — NOT RUN (blocked at CHECKPOINT 1)

**No paid actor was called. Spend: $0.00.**

The brief requires me to stop at CHECKPOINT 1 and wait. Consequently the Step D metric
tables (coverage, duplicates, price accuracy against live pages, stock accuracy, the full
field-completeness matrix per actor, cost per 1,000 products, JS-rendered behaviour, and
"not found" vs "could not crawl") **do not exist yet** and are not fabricated here.

What Step D would measure, the denominators it would use, and the cost of measuring it are all
established above (§4.3). Below are the parts of Step 6 that *are* already real: the ledger,
its self-test, and the plan with worst-case costs.

### 6.1 Cost ledger (planned vs actual)

`cost_ledger.json`. Effective cap = **min($15.00 brief, $10.00 account) = $10.00**.

| bucket | allocation (per actor) | spent | reserved |
|---|---|---|---|
| smoke | $0.50 | $0.00 | $0.00 |
| pilot | $4.50 | $0.00 | $0.00 |
| difficult | $1.00 | $0.00 | $0.00 |
| reserve | $3.00 | $0.00 (never used) | – |

**Reconciliation: no runs, so nothing to reconcile. Planned versus actual is empty by
construction, not by omission.**

### 6.2 Ledger self-test (real output, `scripts/ledger.py --self-test`)

```
Phase 0 spend-ledger self-test
==================================================================
hard cap 15.00, account ceiling 10.00

1. A run inside its allocation is allowed
  PASS  smoke run: 25 items at $0.006 (=$0.15) fits the $0.50 smoke allocation
          -> allowed, worst case 0.15

2. A run that exceeds its bucket allocation is REFUSED
  PASS  smoke run: 500 items at $0.006 (=$3.00) blows the $0.50 smoke allocation
          -> refused: REFUSED: nocap/actor in bucket 'smoke' needs a worst case of 3.00 but only 0.50 remains of the 0.50 allocation

3. An unbounded run on an actor without maxTotalChargeUsd is REFUSED
  PASS  no item cap and no honoured charge cap: the cost is unbounded
          -> refused: nocap/actor does not honour maxTotalChargeUsd, so an item cap is required to bound the cost; no max_items was given

4. A cap below the actor's published minimum is REFUSED
  PASS  $0.50 charge cap on an actor whose minimum cap is $1.00
          -> refused: min1/actor cannot cap below its minimum charge: asking 0.50 but the actor's minimum is 1.00

5. The TOTAL cap refuses a run even when the bucket has room
  PASS  only $0.10 of the $10 account ceiling left, a $1.00 run must be refused
          -> refused: REFUSED: cheap/actor would take total spend to 10.90, above the 10.00 cap

6. Reserved (planned but unreconciled) money counts against the cap
  PASS  a $9.50 plan already holds the cap; a second $1.00 run must be refused
          -> refused: REFUSED: cheap/actor would take total spend to 10.50, above the 10.00 cap

7. Reconciliation flags an estimate gap, and an underestimate explicitly
  PASS  underestimate flagged: worst case $0.02, actual $0.05, gap 0.03

8. A negative gap (cheaper than the worst case) is recorded, not hidden
  PASS  cheaper-than-worst-case recorded: gap -0.01

==================================================================
8/8 checks passed
All checks passed: the ledger refuses an over-budget run.
```

### 6.3 The run-by-run plan and its worst-case cost

`scripts/plan_pilot.py` → `data/pilot_plan.json`. A bucket allocation is a **total for that
actor across the bucket**, which is the only reading that reproduces the brief's own ceiling:
`(0.50 + 4.50 + 1.00) × 2 actors + 3.00 reserve = $15.00`.

| # | actor | bucket | store | item cap | worst case | fits |
|---|---|---|---|---|---|---|
| 1 | owlabee | smoke | naturalcosmeticslk.com | 25 | $0.02 | ✅ |
| 2 | topapi | smoke | naturalcosmeticslk.com | 25 | $0.01 | ✅ |
| 3 | owlabee | pilot | **blushme.lk** (uncapped) | 623 | $0.44 | ✅ |
| 4 | topapi | pilot | **blushme.lk** (uncapped) | 623 | $0.28 | ✅ |
| 5 | owlabee | pilot | realcosmetics.lk | 741 of 1196 | $0.52 | ✅ |
| 6 | owlabee | pilot | essentials.lk | 1683 of 2716 | $1.18 | ✅ |
| 7 | owlabee | pilot | libertystore.lk | 2435 of 3928 | $1.70 | ✅ |
| 8 | owlabee | pilot | naturalcosmeticslk.com | 169 of 274 | $0.12 | ✅ |
| 9 | owlabee | pilot | cosmetics.lk | 768 of 1239 | $0.54 | ✅ |
| 10 | topapi | pilot | realcosmetics.lk | **1199 (full)** | $0.54 | ✅ |
| 11 | topapi | pilot | essentials.lk | **2722 (full)** | $1.22 | ✅ |
| 12 | topapi | pilot | libertystore.lk | **3938 (full)** | $1.77 | ✅ |
| 13 | topapi | pilot | naturalcosmeticslk.com | **274 (full)** | $0.12 | ✅ |
| 14 | topapi | pilot | cosmetics.lk | **1242 (full)** | $0.56 | ✅ |
| 15-18 | both | difficult | angelsbeauty.lk, beautyharbour.lk | uncapped | $1.00 + $1.00 each | ✅ |

Totals: owlabee **$5.52**, topapi **$5.50**. **Grand total $11.02 > $10.00 account ceiling.**

Two things stand out and both are good news for the design:

* **`topapi` crawls every pilot store in FULL** (1,199 / 2,722 / 3,938 / 274 / 1,242 of
  1,196 / 2,716 / 3,928 / 274 / 1,239 — i.e. 100% coverage) for $4.21 total. Its allocation is
  so far above its price that the *store size*, not the budget, is the limit.
* `owlabee` at 2.3× the price covers only 62% of each large store inside the same bucket.

So the same $4.50 buys complete coverage from one actor and partial coverage from the other —
which is itself the central finding the pilot was meant to produce.

**The plan still does not fit $10.00.** This is the blocking decision (§11, Q1).

### 6.4 Angel Beauty and Beauty Harbour

**Not run — no paid call was made.** What Step B established about them instead:

* `angelsbeauty.lk` is Shopify (`high` confidence, `powered-by: Shopify`), sitemap and JSON
  agree at **510 products**. Nothing suggests it will be difficult through an actor.
* `beautyharbour.lk` is a **custom PHP/LiteSpeed storefront**, not Shopify, and its sitemap
  duplicates every URL on `www.` and apex (771 entries → **386** products). It is the most
  likely to need a non-Shopify path, which is the argument for keeping `owlabee` in the pair.
* Neither returned 403/429/CAPTCHA to *our* requests during the probe, so "difficult" here
  means "non-Shopify", not "hostile".

---

## 7. Field coverage gaps

### 7.1 What the public catalogue actually exposes (measured, 10 stores, 11,218 variants)

`data/field_completeness.json`, `samples/*.json`.

| field | availability | note |
|---|---|---|
| `id`, `handle`, `title` | ~100% | the only universally reliable fields |
| `vendor` (brand) | high but **unreliable** | present on most stores; §3.2 shows brand is often a domain string |
| `product_type` | partial | inconsistent per store |
| `tags` | partial | JSON list on Shopify, string elsewhere |
| `body_html` (description) | ~100% | needs HTML→text normalisation |
| `variants[].price` | ~100% | string, not number; needs `Decimal` |
| `variants[].compare_at_price` | partial | null when not on sale |
| `variants[].available` (stock) | ~100% | boolean only; no quantity, no "unknown" |
| `variants[].sku` | 81% | **and 54% of these are valid GTINs** |
| **`variants[].barcode`** | **0% — key absent** | not null; **the key does not exist** in `/products.json` |
| **MPN** | **0% — key absent** | tier 2 of the matching priority is unmeasurable from this source |
| GTIN/EAN/UPC | **54% via SKU** | 6,054 of 11,218 variants; 5,533 distinct |
| currency | implicit | not per-product in `/products.json`; must come from the store or JSON-LD |
| ratings / reviews | **absent** | no rating or review field in `/products.json` |
| images | ~100% | `images[]` + `featured_image` |
| variant options | ~100% | `option1..3` + `options[]`; label text is store-specific |

### 7.2 Fields that need custom extraction or normalisation in Phase 1

1. **GTIN.** Must read `sku` (with GS1 check-digit validation) because `barcode` does not exist
   in this API. This is the single largest correctness risk in the design.
2. **Currency.** Not in `/products.json`. Either take it from the actor (which reports it) or
   from JSON-LD `priceCurrency`. Never assume LKR.
3. **Brand.** Needs a normaliser plus a human review queue; `vendor` is not trustworthy.
4. **Stock.** Only a boolean. "Not tracked" and "out of stock" are indistinguishable, so the
   status model needs a `not checked` state distinct from `false`.
5. **Unit price (LKR/100 ml, LKR/100 g).** Titles parse for size in **73.0%** of products
   (7,428 / 10,174) but **39 are genuinely ambiguous** (two unit families, e.g. "100ml + 50g
   free"). Ambiguity must be surfaced, never averaged.
6. **Ratings/reviews.** Absent from the public source; needs a different actor/endpoint or
   must be declared out of scope.
7. **Description → text.** `body_html` needs stripping; the 1,000-character truncation some
   actors apply must be recorded as such.

---

## 8. Cetaphil seed-case verification and the matching experiment

### 8.1 The brief's claims, rechecked against live data

The brief's specific products and prices are treated as hypotheses. Method:
`scripts/verify_seed_cases.py` reads each store's **public catalogue** (not its
rate-limited search page), matches `\bcetaphil\b` on word boundaries against title, vendor
and tags, and records current prices and stock.

| brief's observation | current truth | verdict |
|---|---|---|
| Real Cosmetics sells **Cetaphil Oily Skin Cleanser** | `realcosmetics.lk` is **WooCommerce**; its catalogue is not exposed as JSON, so this could not be confirmed from the public source. Its on-site search returned HTTP 200 with 51 Cetaphil mentions, so the products exist. | **unconfirmed** |
| Essentials sells **Cetaphil Night Comfort Cream** | `essentials.lk` has **58 Cetaphil products**. E.g. *Cetaphil Daily Advance Ultra Hydrating Lotion 225g* at **LKR 8,600, out of stock**; *Cetaphil Healthy Radiance Gentle Renewing Cleanser 100g* at **LKR 9,650, in stock**. A "Night Comfort Cream" was **not** among the 58. | **partly contradicted** |
| Liberty lists **Cetaphil Moisturizing Lotion** and it is **sold out** | **103 Cetaphil products**. *Cetaphil Moisturising Lotion 500ml*: **LKR 16,000, out of stock** ✅, and a separate *(Discounted Product)* *Cetaphil Moisturising Lotion 500ml* at **LKR 14,800, in stock**. So "sold out" is true of one listing and false of another. | **true, but incomplete** |
| Watsans lists **Cetaphil Brightening-C Serum** | `watsans.lk` is a custom storefront; its sitemap exposes **2,787** product URLs but the page needs JavaScript. The product page returned 200 with only 2 Cetaphil mentions and no JSON-LD, so **the specific serum could not be verified**. | **unconfirmed** |
| A **Blushme** collection was empty | Blushme has **623 products**. The collection URL is reachable; no Cetaphil products exist there. | **misleading** — an empty *collection* is not an empty *store* |

**Conclusion: 2 of 5 seed observations are confirmed with a correction, 1 is contradicted, and
2 are unverifiable without a paid actor or a JS-capable fetch.** None should be carried into
the design as fact.

### 8.2 Matching experiment (offline, no new spend)

`scripts/matching_experiment.py` and `scripts/sku_gtin_analysis.py` over the saved catalogues.
Priority applied exactly as approved — GTIN → manufacturer code → normalised brand+name+size;
**price is never a match key.**

| tier | how often it can fire | result |
|---|---|---|
| 1. exact valid GTIN/EAN/UPC | **54% of variants** (6,054 / 11,218), 5,533 distinct | **469 GTINs appear in 2+ stores** — automatic, trustworthy matches |
| 2. manufacturer code (MPN) | **0%** — no MPN field exists | unmeasurable from this source |
| 3. brand + name + size | 73% of titles yield a parseable size | **222 groups** would match across stores |

So **469 products could be matched automatically on a verified identifier**, and **222
brand+name+size groups would all land in the review queue** (not 0, not automatic). That is the
honest shape of the matching load: a reliable minority auto-matched, a larger minority needing
a human, and the rest unmatched.

Representative verified GTIN matches (identical barcode, different store):

```
8906087778677  essentials.lk  The Derma Co 5% Niacinamide Daily Face Serum 30ml
               libertystore.lk The Derma Co 5% Niacinamide Daily Face Serum 30ml
8809416470184  essentials.lk  Corsx Hyaluronic Acid Hydra Power Essence 100ml
               libertystore.lk COSRX Hyaluronic Acid Hydra Power Essence 100ml
8809576260663  essentials.lk  Skin1004 Madagascar Centella Ampoule 100ml
               libertystore.lk SKIN1004 Madagascar Centella Ampoule 55ml   <-- SAME GTIN, DIFFERENT SIZE
```

That third row is important: an identical GTIN with **"100ml" vs "55ml"** in the title means the
GTIN is right and **one title is wrong**. Matching on identifier is more trustworthy than
matching on name — which validates the approved priority — but the size fields cannot be used
to auto-reject an identifier match.

**Unit-price parsing problems:** 73.0% of titles yield one size; 39 titles are ambiguous
(two unit families in one title); volume units appear as `ml/mls/millilitre/l/litre/oz` and
mass as `g/gm/gms/gram/kg/oz`. `oz` is ambiguous between mass and volume and was mapped to
mass (28.3495 g) — **this is a decision that needs approval** (§11, Q4).

---

## 9. Cost projection (real numbers)

All figures below are produced by `scripts/cost_projection.py` → `data/cost_projection.json`.
They are arithmetic on the **verified FREE-tier prices** and the **measured catalogue size**
(10,174 competitor products + 1,239 own = 11,413).

### Per-1,000-products and per-sweep cost

| actor | per 1,000 | per median store (566) | full 10,174 sweep |
|---|---|---|---|
| `topapi/ecommerce-product-scraper` | **$0.45** | $0.25 | **$4.58** |
| `subimpact/shopify-store-products` | $0.50 | $0.28 | $5.09 |
| `owlabee/ecommerce-scraper` | $0.70 | $0.40 | $7.12 |
| `digital_influx/product-data` | $4.00 | $2.26 | $40.70 |
| `apify/e-commerce-scraping-tool` | **$6.00** | $3.40 | **$61.04** |

### Monthly steady state — 16 competitors + our own store, 11,413 products

Model: **weekly full discovery** = one whole catalogue per week (4.33× per month);
**daily refresh** = newest price/stock for the tracked subset, 30.4× per month.
Tracked subset assumed at **25% of catalogue (2,853 products)** — this is an assumption, not
a measurement, and it dominates the monthly figure (§11, Q6).

| actor | weekly discovery | daily refresh | **monthly total** |
|---|---|---|---|
| `topapi` | $22.26 | $39.05 | **$61.31** |
| `subimpact` (Shopify only) | $24.73 | $43.39 | $68.12 |
| `owlabee` | $34.62 | $60.75 | **$95.36** |
| `digital_influx` | $197.83 | $347.12 | $544.94 |
| `apify` (the brief's reference) | $296.74 | $520.67 | **$817.41** |

So at `topapi` prices the whole programme costs about **$61/month** — six times the current
$10/month FREE ceiling, and therefore requiring a paid plan. At `apify` prices it is
**$817/month**, which is not a serious option for 17 stores.

**These are floor figures.** They exclude failed re-runs, proxy surcharges, reviews and compute
overage. The proxy point is the important one: residential proxy on `topapi` adds
**$0.0076/product — 17× the base price**. One automatic fallback to residential would multiply
the bill by ~18 without raising a single error, which is exactly why the brief's
"no stronger proxy without approval" rule must survive into Phase 1.

---

## 10. Proposed Phase 1 design

Draft only — **no migration file was created.** This is report text as instructed.

### 10.1 Draft DDL (migration 032 onward)

```sql
-- migration_032_product_intel_core.sql
-- Additive and idempotent. No existing column changes meaning and no row is rewritten.

-- One row per scan target: a normalised website domain (or an alternate of one).
CREATE TABLE IF NOT EXISTS public.product_intel_store (
  id              BIGSERIAL PRIMARY KEY,
  domain          TEXT        NOT NULL UNIQUE,
  brand_name      TEXT,
  is_own          BOOLEAN     NOT NULL DEFAULT false,
  platform        TEXT,                      -- shopify | woocommerce | custom | unknown
  platform_confidence TEXT,                  -- high | medium | none (from the probe)
  is_active       BOOLEAN     NOT NULL DEFAULT true,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- External products. external_id is the store's own id, so a re-scan maps to one row.
CREATE TABLE IF NOT EXISTS public.product_intel_product (
  id                 BIGSERIAL PRIMARY KEY,
  store_id           BIGINT      NOT NULL REFERENCES public.product_intel_store(id) ON DELETE CASCADE,
  external_id        TEXT        NOT NULL,
  handle             TEXT,
  title              TEXT,
  brand_raw          TEXT,
  brand_normalised   TEXT,
  product_type       TEXT,
  categories         JSONB       NOT NULL DEFAULT '[]'::jsonb,
  tags               JSONB       NOT NULL DEFAULT '[]'::jsonb,
  description_text   TEXT,
  url                TEXT,
  currency           TEXT,
  regular_price      NUMERIC(12,2),
  sale_price         NUMERIC(12,2),
  compare_at_price   NUMERIC(12,2),
  unit_price_lkr_100 NUMERIC(12,4),          -- LKR per 100 ml / 100 g; NULL when unparseable
  unit_basis         TEXT,                   -- 'ml' | 'g' | NULL
  availability       TEXT,                   -- 'in_stock' | 'out_of_stock' | 'unknown'
  images             JSONB       NOT NULL DEFAULT '[]'::jsonb,
  first_seen_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_seen_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  removed_at         TIMESTAMPTZ,            -- set ONLY after a successful full comparison
  source_run_id      TEXT,
  raw                JSONB,
  CONSTRAINT product_intel_product_store_external_uniq UNIQUE (store_id, external_id)
);

CREATE TABLE IF NOT EXISTS public.product_intel_variant (
  id                 BIGSERIAL PRIMARY KEY,
  product_id         BIGINT      NOT NULL REFERENCES public.product_intel_product(id) ON DELETE CASCADE,
  external_id        TEXT        NOT NULL,
  title              TEXT,
  sku                TEXT,
  gtin               TEXT,                   -- validated GS1; may come from sku
  gtin_source        TEXT,                   -- 'barcode' | 'sku' | NULL
  mpn                TEXT,
  options            JSONB       NOT NULL DEFAULT '[]'::jsonb,
  price              NUMERIC(12,2),
  compare_at_price   NUMERIC(12,2),
  availability       TEXT,
  CONSTRAINT product_intel_variant_product_external_uniq UNIQUE (product_id, external_id)
);

-- Price/stock history. Append-only; never updated in place.
CREATE TABLE IF NOT EXISTS public.product_intel_snapshot (
  id            BIGSERIAL PRIMARY KEY,
  variant_id    BIGINT      NOT NULL REFERENCES public.product_intel_variant(id) ON DELETE CASCADE,
  captured_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  price         NUMERIC(12,2),
  compare_at_price NUMERIC(12,2),
  availability  TEXT,
  run_id        TEXT
);
CREATE INDEX IF NOT EXISTS product_intel_snapshot_variant_time_idx
  ON public.product_intel_snapshot (variant_id, captured_at DESC);

-- Matching. status drives the review queue; price is deliberately absent as a key.
CREATE TABLE IF NOT EXISTS public.product_intel_match (
  id                 BIGSERIAL PRIMARY KEY,
  own_variant_id     BIGINT REFERENCES public.product_intel_variant(id) ON DELETE CASCADE,
  competitor_variant_id BIGINT REFERENCES public.product_intel_variant(id) ON DELETE CASCADE,
  method             TEXT NOT NULL,          -- 'gtin' | 'mpn' | 'brand_name_size'
  confidence         NUMERIC(3,2) NOT NULL,
  status             TEXT NOT NULL DEFAULT 'review',  -- 'auto' | 'review' | 'rejected'
  evidence           JSONB NOT NULL DEFAULT '{}'::jsonb,
  reviewed_by        TEXT,
  reviewed_at        TIMESTAMPTZ,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT product_intel_match_pair_uniq UNIQUE (own_variant_id, competitor_variant_id)
);

-- Domain-level scan identity. scope_key mirrors competitors/run_scope.py exactly so the
-- existing partial unique index pattern applies unchanged.
CREATE TABLE IF NOT EXISTS public.product_intel_scan (
  id             BIGSERIAL PRIMARY KEY,
  store_id       BIGINT      NOT NULL REFERENCES public.product_intel_store(id) ON DELETE CASCADE,
  scope_key      TEXT        NOT NULL,       -- 'product_intel:web:<domain>'
  status         TEXT        NOT NULL,       -- complete | partial | blocked | failed | not_checked
  actor          TEXT,
  run_id         TEXT,
  dataset_id     TEXT,
  started_at     TIMESTAMPTZ,
  finished_at    TIMESTAMPTZ,
  products_seen  INTEGER,
  variants_seen  INTEGER,
  products_expected INTEGER,                 -- from the sitemap/JSON ground truth
  worst_case_usd NUMERIC(10,4),
  actual_usd     NUMERIC(10,4),
  error          TEXT,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS product_intel_scan_store_time_idx
  ON public.product_intel_scan (store_id, created_at DESC);

-- The status vocabulary is enforced, not implied.
ALTER TABLE public.product_intel_scan DROP CONSTRAINT IF EXISTS product_intel_scan_status_check;
ALTER TABLE public.product_intel_scan ADD CONSTRAINT product_intel_scan_status_check
  CHECK (status IN ('complete','partial','blocked','failed','not_checked'));
```

Note for the reviewer: `ADD CONSTRAINT` trips the `migrate.py:40` guard, so migration 032
would have to be checksum-pinned in `db/reviewed_migrations.py` — or the CHECK written inline
in `CREATE TABLE`. **I recommend the inline form** to avoid widening the allowlist.

### 10.2 Status model

| status | meaning | how it is decided |
|---|---|---|
| `complete` | run succeeded AND products_seen ≥ 95% of the ground truth | comparison against §4.3 |
| `partial` | run succeeded but products_seen < 95% | the coverage gap is recorded, never hidden |
| `blocked` | actor reported a block, or our probe got 403/429/CAPTCHA | a block is a finding, not a failure to retry |
| `failed` | the run errored, timed out, or returned no dataset | error text stored verbatim |
| `not_checked` | no run has been attempted for this domain | the default |

**"not found" vs "could not crawl" is the distinction the brief demands**, and it is a
consequence of this model: `partial`/`blocked`/`failed` mean "we do not know"; only a
`complete` scan may conclude that a product is absent.

### 10.3 Removal rules

A product/variant may be marked `removed_at` **only** when:
1. the scan that would have seen it ended `complete`, **and**
2. the product was absent from a **full** listing (not an item-capped run), **and**
3. the previous successful full scan had seen it.

Item-capped runs and `partial` scans may **never** remove anything. This is the single most
likely source of "our competitor stopped selling X" false alarms.

### 10.4 Module layout

```
backend/product_intel/
  __init__.py
  stores.py          # domain → store row; normalisation reuses competitors.domains
  scanner.py         # one domain scan: ledger gate → actor call → dataset → upsert
  actors.py          # actor registry + per-actor input templates (the one chosen pair)
  normalise.py       # actor payload → product/variant/snapshot rows
  identifiers.py     # GTIN validation (GS1 check digit), unit-price parsing
  matching.py        # the approved 3-tier priority; price never a key
  status.py          # the status model + removal rules
backend/worker/product_intel_job.py   # queued scraper_run → scan, under the existing worker
frontend/src/app/product-intel/page.jsx
```

### 10.5 How scans reuse `apify_client`

Reuse `_get_tokens("product_intel")` and `_call_actor_with_failover` as-is, but Phase 1 must
first fix §2.2 items 3 and 4: pass the caps, and price tiered events. Without those two
changes, every Phase 1 run is unbounded and its cost unreconciled — the exact failure mode
Phase 0's ledger exists to prevent.

### 10.6 Test plan

* `test_product_intel_ledger.py` — port the Phase 0 self-test; refusal is the assertion.
* `test_product_intel_gtin.py` — GS1 check digit; SKU-as-GTIN; suffixed SKUs rejected.
* `test_product_intel_matching.py` — 469 GTIN matches auto, 222 name+size → review; **assert
  price is never read as a key**.
* `test_product_intel_status.py` — a capped run can never mark `complete`; a `partial` run can
  never remove a product.
* `test_product_intel_env.py` — extend `test_env_example_complete.py` and
  `test_blank_numeric_env.py`.
* `test_product_intel_caps.py` — assert `max_total_charge_usd` is passed on every run.
* Playwright `frontend/e2e/product-intel.spec.mjs`.

### 10.7 Files to touch

| file | change |
|---|---|
| `backend/competitors/apify_client.py` | caps + tiered pricing + `APIFY_ACTORS["product_intel"]` |
| `backend/competitors/run_scope.py` | none (already supports the key) — document the domain form |
| `backend/db/migration_032_product_intel_core.sql` | new |
| `backend/product_intel/**` | new |
| `backend/worker/runner.py` | dispatch the new run type |
| `backend/.env.example` | 2 tokens + limits |
| `backend/tests/test_env_example_complete.py` | workload tuple |
| `frontend/src/app/product-intel/page.jsx`, `NavLinks.jsx` | new route + link |
| `frontend/e2e/product-intel.spec.mjs` | new |

---

## 11. Risks, blocked sites and open questions

### Blocked / refused

| site | what happened | how it is recorded |
|---|---|---|
| **cosmetics.lk** (our own) | `/products.json` → **403** on 2 independent runs, while robots.txt permits the path | `status: blocked` for that endpoint; catalogue read via sitemap + JSON-LD instead |
| **cosmetics.lk** | later product-page fetch → **429** during heavy verification | recorded; I stopped rather than retry |
| essentials.lk, libertystore.lk, blushme.lk | on-site **search** URLs → 429 | recorded; switched to the public catalogue endpoint, which did not rate-limit |
| everything else | no blocks | – |

### Risks

1. **The FREE plan is the top risk.** A $10/month ceiling cannot run a 17-store weekly
   programme (~$90/month at the cheapest actor). Phase 1 needs a paid plan, or a much smaller
   scope.
2. **GTIN is SKU-derived.** If a store changes its SKU convention the top matching tier
   silently degrades from 54% to 0%. Needs monitoring, not a one-off migration.
3. **Localized sitemap mirrors** inflate any naive URL count by 2× (proven on 3 stores). A
   coverage metric built on raw `<loc>` counts would report 200% coverage.
4. **Residential proxy is 17× the base price** on `topapi` ($0.0076 vs $0.00045). An automatic
   fallback would break the cost model without any error.
5. **`dataRetentionDays: 7`** — Apify dataset IDs expire in a week; nothing may reference them
   long-term.
6. **Tiered pricing.** `_charged_event_cost` (`apify_client.py:263`) reads flat `eventPriceUsd`
   and returns `None` for tiered events, so cost reconciliation would silently record ~$0 for
   most of these actors.
7. **`is_own` is on the row, not the domain** — 5 rows, one inactive. A domain-level scan must
   aggregate with `OR`, or it will treat our own store as a competitor from some rows.
8. **Custom storefronts (3 of 17)** need a non-Shopify path; `watsans.lk` is 2,787 products of
   PHP with no JSON catalogue and JS-rendered prices.

### Open questions for you

1. **The blocking one — budget.** The account ceiling is $10.00 and the proposed two-actor plan
   is $11.02. Choose:
   (a) **approve $10.00 and cut the plan to fit** — dropping `topapi`'s two `difficult` runs
       (saves $1.00) and `owlabee`'s uncapped `blushme` run (saves $0.44) lands at **$9.58**;
   (b) **upgrade the Apify plan** so the brief's $15.00 is actually reachable; or
   (c) **approve a single-actor pilot**: `topapi` only, **$5.50 total**, which fits easily and
       still measures the entire method end to end against one actor.
   My recommendation is **(c)**: it costs the least, keeps the cheapest and most capable actor,
   and answers every measurement question. The second actor can be piloted later against the
   same saved data if you still want a comparison.
2. **Actor pair.** I recommend **`owlabee` + `topapi`** instead of the brief's
   `apify` + `owlabee`. `apify` is **13× the price** with no variant split and no GTIN support.
   If platform breadth is not needed, **`topapi` + `subimpact`** covers **8,972 of the 10,174**
   measurable products (the 9 Shopify competitor domains, excluding `lk.spaceylon.com`) for
   about the same money. Which do you want?
3. **`cosmetics.lk` 403.** Our own store refuses `/products.json`. Reading 1,239 products via
   JSON-LD means ~1,239 polite requests. Approve that, or should our own side come from a
   Shopify Admin/API key (a new secret, which Phase 0 forbade)?
4. **`oz` in unit prices.** Amazon/imported sizes use `oz`, ambiguous between mass and volume. I
   mapped it to mass (28.3495 g). Confirm, or have those rows land in the review queue instead.
5. **The brief is missing.** Please point me at
   `competitor_brand_intelligence_claude_brief.md`, or confirm the §8 seed cases are the
   complete set of observations, since I could not check its claims against their source.
6. **Tracked-product ratio.** My monthly projection assumes daily refresh covers 25% of each
   catalogue. That single assumption swings the monthly cost by 4×; what is the real number?

---

## 12. Final checks

Real output of each required check. (Commands are run from the repository root, with the
audit directory as the working directory for the scripts.)

### 12.1 `git diff --name-only origin/main...HEAD` lists only the audit directory

```
$ git diff --name-only origin/main...HEAD | wc -l
47

$ git diff --name-only origin/main...HEAD | grep -v '^docs/audits/product-intel-phase0/'
(no output)

$ git status --porcelain
(no output - clean)
```

All 47 changed paths are under `docs/audits/product-intel-phase0/`:
4 root files (`.gitignore`, `REPORT.md`, `cost_ledger.json`, `ruff.toml`), 15 `data/*.json`,
10 `samples/*.json` and 18 `scripts/*.py`.

### 12.2 The secret grep finds nothing

```
$ python scripts/secret_scan.py --root <repo>
scanning E:\1. Projects\Cosmetics.lk\Projects\Media Team
secret values loaded (names only): 15
  - APIFY_API_TOKEN_PRODUCT_INTEL_1
  - APIFY_API_TOKEN_PRODUCT_INTEL_2
  ... (13 more names, never the values)

allowed by design (4, pre-existing and unchanged):
  docs/audits/product-intel-phase0/scripts/secret_scan.py: the scanner itself
  cosmetics-video-qc/scripts/build_support_archive.py: contains the secret-detection regex itself
  cosmetics-video-qc/frontend/src/app/settings/page.jsx: input placeholders, not values
  cosmetics-video-qc/backend/tests/test_env_example_complete.py: the test that forbids it

CLEAN: no token value and no unapproved 'apify_api_' literal in the tree.
exit: 0
```

The scanner loads the 15 secret values in-process, compares them, and prints only their
**names**. The literal `apify_api_` appears in the committed tree only inside
`secret_scan.py`'s own detector (4 lines), which is unavoidable and allowlisted. A literal
`git grep` confirms this:

```
$ git grep -n "apify_api_" -- docs/audits/product-intel-phase0
docs/audits/product-intel-phase0/scripts/secret_scan.py:9:  * the literal prefix ``apify_api_`` ...
docs/audits/product-intel-phase0/scripts/secret_scan.py:29:FORBIDDEN_LITERALS = ("apify_api_",)
docs/audits/product-intel-phase0/scripts/secret_scan.py:31:# Files that legitimately contain the literal ...
docs/audits/product-intel-phase0/scripts/secret_scan.py:165:    print("CLEAN: no token value and ...
```

`backend/.env` and `frontend/.env.local` hold the real values and are **gitignored and
untracked** (`.gitignore:1` and `:3`), so they are excluded from the scan by name: reporting
them would be a false positive about what is committed.

### 12.3 Ledger self-test passes and `ruff check` is clean

```
$ python -m ruff check scripts/
All checks passed!
exit: 0
```

(The audit directory carries its own `ruff.toml` because it sits outside
`cosmetics-video-qc/`, where the repository's `ruff.toml` applies. It is a **copy** of that
file — `select = ["E4","E7","E9","F"]`, `ignore = ["E501"]`, `target-version = "py311"` — not
a relaxation.)

The ledger self-test output is quoted in full in §6.2: **8/8 checks passed**.

### 12.4 No migration, scheduled job, UI change or `.env.example` change

```
$ git diff --name-only origin/main...HEAD | grep -E 'migration_|\.sql$'
(none)

$ git diff --name-only origin/main...HEAD | grep -E '\.env\.example|\.env\.local'
(none)

$ git diff --name-only origin/main...HEAD | grep -E 'frontend/|\.jsx?$|\.tsx?$'
(none)

$ git diff --name-only origin/main...HEAD | grep -E 'scheduler|\.github/|fly\.|vercel\.|deploy'
(none)

$ git diff --name-only origin/main...HEAD | grep 'cosmetics-video-qc/'
(none)
```

The draft DDL for migration 032 exists **only as text inside this report** (§10.1). No
scheduled job was created. No UI file was touched. No platform secret was set.

### 12.5 Ledger total is at or under $15.00, with planned-versus-actual

```
$ python scripts/ledger.py --status
hard cap        : $15.00
account ceiling : $10.00
effective cap   : $10.00
spent           : $0.00
reserved        : $0.00
remaining       : $10.00

no runs recorded
```

| | amount |
|---|---|
| Phase 0 hard cap (brief) | $15.00 |
| Account ceiling (Apify FREE plan) | $10.00 |
| **Effective cap** | **$10.00** |
| **Actual spend** | **$0.00** |
| **Planned spend** (two-actor plan, §6.3) | **$11.02** |
| Planned vs actual gap | –$11.02 (plan unexecuted) |
| Reserve used | $0.00 |

The ledger total is **$0.00 actual**, well under both caps. The *plan* is $11.02 and therefore
exceeds the $10.00 effective cap — which is why no paid run was started and why the plan is
returned to you for a decision (§11, Q1) rather than executed.

---

## Appendix — artefacts

| file | what it is |
|---|---|
| `data/repo_findings.json` | Step A, with file:line |
| `data/registry_snapshot.json` | Step B1, read-only registry grouping |
| `data/platform_probe.json` | Step B2/B3 per-domain platform + sitemap + JSON counts |
| `data/probe_smoke.json` | the 2-domain smoke run used to debug the probe |
| `data/catalogue_ground_truth.json` | Step B3 real product counts (10,174) |
| `data/own_store_probe.json` | cosmetics.lk 403 + JSON-LD evidence |
| `data/actor_verification.json` | Step B4 actor metadata and input schemas |
| `data/actor_pricing.json` | Step B4 raw newest pricing entry per actor |
| `data/actor_pricing_tiers.json` | Step B4 pricing resolved to the account's FREE tier |
| `data/pilot_plan.json` | Step C plan with worst-case cost per run |
| `data/cost_projection.json` | §9 per-1,000 and monthly projections |
| `data/seed_case_verification.json` | §8.1 seed-case recheck |
| `data/matching_experiment.json` | §8.2 three-tier matching on saved data |
| `data/sku_gtin_analysis.json` | §8.2 GTIN availability via the SKU field |
| `data/field_completeness.json` | §7 field matrix per store |
| `samples/*.json` | 20-product slices from each catalogue (10 stores) |
| `cost_ledger.json` | the spend ledger (no runs yet) |
| `scripts/` | 18 scripts that produced the above; all default to dry-run |

Reproduce in order: `ledger.py --self-test`, `secret_scan.py`, `audit_repo.py`,
`audit_registry.py`, `platform_probe.py`, `verify_actors.py`, `actor_pricing.py`,
`actor_pricing_tiers.py`, `collect_catalogues.py`, `save_samples.py`,
`verify_seed_cases.py`, `own_store_probe.py`, `matching_experiment.py`,
`sku_gtin_analysis.py`, `plan_pilot.py`, `cost_projection.py`, `verify_run_options.py`.
`pilot_run.py` is the only script that can spend money; it is dry-run by default and
requires `--confirm-spend`.
