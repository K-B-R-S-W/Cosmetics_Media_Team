# RUN 16 / 16b — Product Intel, Phase 0 (read-only audit + capped actor pilot)

| | |
|---|---|
| Branch | `audit/product-intel-phase0` |
| Base | `origin/main` @ `c8b4ad97c53748e5ed2ce9176281b123d1b72ec7` |
| Run 16b started at | `65fec7483be23711c64fe231e4465310c77f8667` |
| Status | **Run 1 executed and stopped as instructed. Steps A, A2 and B complete. Runs 1b–11 NOT started — awaiting your decision on the revised plan (§11 Q1).** |
| Apify spend | **US$0.292450** total: $0.292 manual (different account) + **$0.00045** for Run 1 |
| Spend cap in force | **US$5.00** (the FREE plan's usage credits bind below the $10 hard ceiling — §6.1) |
| Remaining | **US$4.71** |
| Report path | `docs/audits/product-intel-phase0/REPORT.md` |

Only files under `docs/audits/product-intel-phase0/**` were created or changed. No migration,
no scheduled job, no UI change, no `.env.example` edit, no database write, no Fly/Vercel/Supabase
config change. Raw datasets are on `E:\product-intel-phase0-raw\` (outside git).

**Run 16b overrides applied:** one paid actor (`topapi/ecommerce-product-scraper`) instead of
six candidates; the cap is the lower of the account's real limits; the manual run is logged as
`source: manual`; cosmetics.lk is scraped like any other store; and the scan scope model is
`(domain, scope_type, brand_key)`.

---

## 1. Verdict and recommendation (updated for Run 16b)

1. **The spend cap is $5.00, not $10.00 and not $15.00.** The FREE plan exposes two limits:
   `monthlyUsageCreditsUsd = 5` and `maxMonthlyUsageUsd = 10`. Spend may not pass the smaller,
   so **$5.00 binds**. This reconciles the two numbers that looked contradictory: the console's
   "$0.29 / $5.00" is the credit counter, and the API's `maxMonthlyUsageUsd = 10` is the hard
   ceiling behind it. Live usage at read time was **$0.000431**, not $0.29 (§6.1).
2. **The manual run is not on our account.** `GET /v2/actor-runs/fbqmBoRucwO0eg1DQ` returns
   **403** to the product-intel token, and our account's usage does not include the $0.292. It
   was run by hand in the console on a **different Apify account**. It is still Phase 0 spend,
   so it is carried in the ledger as `source: manual` and flagged — but it does not consume our
   credits, which is why $4.71 of our $5.00 is still unspent.
3. **One actor is enough, and `topapi` is the right one.** $0.00045/product, **no start fee**,
   duplicates not charged, 36 inputs including `includeVariants`, `splitVariants` and
   `onlyWithGtin`, and three separate item caps. Its expected cost for the whole 12-run plan is
   **$4.95**; it is the only actor that makes a 17-store audit affordable at all.
4. **A full first discovery of all 17 stores costs $7.42 and does NOT fit $4.71.** 15 of 17
   stores fit; `watsans.lk` ($1.25) and `libertystore.lk` ($1.77) do not. Staging order in §9.3.
5. **A 12-run Step C plan fits at $4.11** in charge caps against a $4.41 budget — 11 runs
   admitted, `libertystore.lk` deferred (§6.5).
6. **The manual run was billed for 44 rows to deliver 21 useful products**, so its effective
   cost was **$0.0139 per useful product — 2.32× its list price**. The waste is 21 `?variant=`
   duplicate rows, 1 off-site row (`paykoko.com`) and 1 non-product ("Beauty Consultation").
   The item cap was **not honoured** (44 rows for a 25 request) (§6.3).
7. **`topapi` is not yet proven on the three things that caused that waste.** Its readme states
   duplicates are not *charged*, but does **not** state that it stays on the start domain or
   that two distinct `?variant=` URLs collapse into one row. Runs 1–4 exist to measure exactly
   that before any store-wide spend.
8. **Brand URLs exist for 14 of 17 stores**, derived from each store's own `/collections.json`
   or WooCommerce taxonomy. **3 stores can only offer full scans** (`beautyharbour.lk`,
   `hibeauty.lk`, `watsans.lk`) — all three are custom storefronts with no brand index (§4.4).
9. **`/collections.json` returns every collection, not just brands.** cosmetics.lk has 292
   collections of which only **89 are brands**; treating all of them as brands would queue 203
   category crawls (Accessories, Acne Treatment, …). A brand filter is mandatory (§4.4).
10. **The brief's expected brand counts do not match the store's own numbers.** Cetaphil 74 vs
    **143**, CeraVe 119 vs **148**, Cantu 19 vs **48**, COSRX 10 vs **22**. The store's
    `products_count` is authoritative for a collection and is what the count check must use (§8.3).
11. **Our own store still refuses its catalogue API**: `cosmetics.lk/products.json` → **403**,
    and collection-scoped `/collections/*/products.json` → **403** too. robots.txt permits both.
    Sitemap + per-product JSON-LD remains the only route (§4.2).
12. **GTIN matching still depends on SKU.** Shopify's public JSON has **no `barcode` key**;
    54% of variants carry a valid GS1 number in `sku`. `topapi` reads Shopify's native feed, so
    Run 1 checks whether it returns a real GTIN or the same empty field the manual run did
    (manual run: **gtin null on all 44 rows**).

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

**The UI export snapshot `cosmetics-competitors-2026-11-24.json` was NOT present in the
workspace for Run 16b.** I searched the whole tree, the scratchpad, Downloads and `E:\`. So:

* The brief's snapshot figures (**16 competitors, 16 distinct primary domains, 57 rows**) are
  reported as **unverified snapshot values** and are not used as the basis of any number below.
* The registry was instead read **live, read-only**, which is the stronger source. Everything
  in §3.2 is from that read.
* Two of the snapshot quirks the brief asked me to verify (`_key` vs `row_ids` for Janet and Spa
  Ceylon) **cannot be checked at all** without the export, because `_key`/`row_ids` are
  export-only fields that the table does not carry. They are recorded as unverifiable.

Source for all of §3: `data/registry_snapshot_analysis.json` (read-only transaction).
**67 rows, 17 brands, 17 distinct domains, 0 rows with an unusable domain value, 2 rows with no
domain at all.** The brief's "57 rows" therefore differs from the live table's 67 — the export
excludes own brands (5 rows), which accounts for 62, still not 57; I cannot reconcile the
remaining 5 without the file.

### 3.1 `cosmetics.lk` — our own store, confirmed read-only

**The row exists, and `is_own = true` on all 5 of its rows.** Confirmed against the read-only
database role, not taken from the brief's statement.

| platform | is_active | is_own |
|---|---|---|
| facebook | **false** | true |
| facebook | true | true |
| instagram | true | true |
| tiktok | true | true |
| youtube | true | true |

Two rows share `platform='facebook'`, distinguished only by `handle` — which is exactly why
the domain, not the row, is the right unit for a website scan. One of the five is inactive.

**No `pi_store` table is proposed.** Phase 1 reuses these `is_own` rows: the store identity for
our own domain comes from `competitors WHERE is_own = true`, exactly as the brief directs.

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

Source: `data/platform_probe.json`. One request/1.2 s/domain, robots.txt obeyed, hard stop
on 403/429/CAPTCHA. **No domain was blocked and no CAPTCHA was detected** on the homepage or
sitemap paths.

| domain | platform | conf | evidence | sitemap ↓ | product URLs (distinct) | `/products.json` | WC Store API |
|---|---|---|---|---|---|---|---|
| angelsbeauty.lk | shopify | high | `powered-by: Shopify`, `cdn.shopify.com` | yes | 510 | **510** | – |
| beautyharbour.lk | custom-storefront | medium | `X-Powered-By: PHP/8.2.35`, `Server: LiteSpeed` | yes | 386 | – | – |
| blushme.lk | shopify | high | `powered-by: Shopify`, `cdn.shopify.com` | yes | 623 | **623** | – |
| **cosmetics.lk** (own) | shopify | high | `powered-by: Shopify`, `cdn.shopify.com` | yes | 1239 | **403 refused** | – |
| essentials.lk | shopify | high | `powered-by: Shopify`, `cdn.shopify.com` | yes | 2716 | **2716** | – |
| glowskinlk.com | woocommerce | medium | `woocommerce`, `wp-content` | yes | 313 | – | **313** |
| hibeauty.lk | custom-storefront | medium | `X-Powered-By: Next.js`, 953 × `_next` | yes | 34 | – | – |
| janet.lk | shopify | high | `powered-by: Shopify` | yes | 154 | **154** | – |
| kikibeauty.lk | woocommerce | medium | `woocommerce` | yes | 365 | – | **365** |
| libertystore.lk | shopify | high | `powered-by: Shopify` | yes | 3928 | **3928** | – |
| lk.spaceylon.com | shopify | high | `powered-by: Shopify` | yes | 1196 | **1202** | – |
| luxessebeauty.lk | shopify | high | `powered-by: Shopify` | yes | 154 | **154** | – |
| naturalcosmeticslk.com | shopify | high | `powered-by: Shopify` | yes | 274 | **274** | – |
| orionxoxo.lk | shopify | high | `powered-by: Shopify` | yes | 397 | **397** | – |
| realcosmetics.lk | woocommerce | medium | `woocommerce` | yes | 1196 | – | **1196** |
| runrabbit.lk | shopify | high | `powered-by: Shopify` | yes | 215 | **216** | – |
| watsans.lk | custom-storefront | medium | `Server: Apache`, `X-Powered-By: PHP/8.3.37` | yes | 2787 | – | – |

**Platform mix across the 17 domains: 11 Shopify (10 competitors + our own store), 3
WooCommerce, 3 custom storefronts, 0 unknown.** Every domain has a sitemap.

### 4.1 The WooCommerce public Store API works on all three WooCommerce stores

The brief asked whether `/wp-json/wc/store/v1/products?per_page=1` is reachable and allowed. It
is, on **all three**, and its product counts match the sitemap exactly (313 / 365 / 1196). That
gives WooCommerce stores the same cheap ground-truth route Shopify stores have through
`/products.json`, and it is what the cost estimate uses.

### 4.2 Two measurement traps I had to find and fix

1. **Shopify publishes a localized mirror of every sitemap.** `janet.lk/sitemap.xml` lists both
   `sitemap_products_1.xml` and `si/sitemap_products_1.xml` (Sinhala), so a naive count
   **doubles**: janet read 308 before deduplication, 154 after; orionxoxo 890 → 397;
   runrabbit 430 → 215. The count is now of distinct product paths with the locale segment
   removed. Anyone building coverage on "count `<loc>` entries" will overstate coverage by 2×.
2. **`beautyharbour.lk` lists every product twice** — once on `www.beautyharbour.lk` and once on
   the apex, 771 entries for 386 real products.

### 4.3 Where the sitemap and the JSON disagree

| domain | sitemap | JSON | delta | explanation |
|---|---|---|---|---|
| lk.spaceylon.com | 1196 | 1202 | +6 | 6 published products are absent from the sitemap |
| runrabbit.lk | 215 | 216 | +1 | same |
| **cosmetics.lk** (own) | 1239 | **403** | n/a | storefront refuses `/products.json` while robots permits it |

`cosmetics.lk` is the notable one, and it is worse than Run 16 found. Verified three ways,
independently:

```
robots allows /products.json                          : True
/products.json status                                 : 403
/collections/cetaphil-in-sri-lanka/products.json       : 403
/collections/cosrx-in-sri-lanka/products.json          : 403
```

So **collection-scoped catalogue JSON is refused too**, not just the store-wide feed. Our own
catalogue is only reachable through sitemap + per-product JSON-LD. A spot-check of one
cosmetics.lk product page returned **200 with a parseable `Product` JSON-LD block**
(`sku`, `availability` present; the sampled page was a "Beauty Consultation" service with
`price: null`). **Phase 1 needs a JSON-LD fetcher for our own store — one request per product,
~1,239 requests** — and that is a real cost in wall-clock time (at 1 req/s, ~21 minutes).

### 4.4 Brand URL availability per store

Source: `data/brand_url_map.json` and `data/brand_collections.json`. Derived from each store's
own `/collections.json` (Shopify) or `wc/store/v1/products/categories` (WooCommerce), so no
shape is assumed.

| store | collection source | collections | **brand** collections | category collections | brand URL shape |
|---|---|---|---|---|---|
| angelsbeauty.lk | `/collections.json` | 108 | 75 | 33 | `/{domain}/collections/{handle}` |
| blushme.lk | `/collections.json` | 226 | 142 | 84 | `/{domain}/collections/{handle}` |
| cosmetics.lk | `/collections.json` | 292 | **89** | 203 | `/{domain}/collections/{handle}-in-sri-lanka` |
| essentials.lk | `/collections.json` | 750 | 477 | 273 | `/{domain}/collections/{handle}` |
| glowskinlk.com | WC categories | 88 | 56 | 32 | `/{domain}/product-category/{slug}/` |
| janet.lk | `/collections.json` | 142 | 66 | 76 | `/{domain}/collections/{handle}` |
| kikibeauty.lk | WC categories | 50 | 12 | 38 | `/{domain}/product-category/{slug}/` |
| libertystore.lk | `/collections.json` | 354 | 281 | 73 | `/{domain}/collections/{handle}` |
| lk.spaceylon.com | `/collections.json` | 750 | 291 | 459 | `/{domain}/collections/{handle}` |
| luxessebeauty.lk | `/collections.json` | 41 | 37 | 4 | `/{domain}/collections/{handle}` |
| naturalcosmeticslk.com | `/collections.json` | 74 | 57 | 17 | `/{domain}/collections/{handle}` |
| orionxoxo.lk | `/collections.json` | 308 | 146 | 162 | `/{domain}/collections/{handle}` |
| realcosmetics.lk | WC categories | 100 | 85 | 15 | `/{domain}/product-category/{slug}/` |
| runrabbit.lk | `/collections.json` | 43 | 11 | 32 | `/{domain}/collections/{handle}` |
| **beautyharbour.lk** | – | 0 | **0** | – | **GAP: full scan only** |
| **hibeauty.lk** | – | 0 | **0** | – | **GAP: full scan only** |
| **watsans.lk** | – | 0 | **0** | – | **GAP: full scan only** |

**14 of 17 stores can offer brand-scoped scans. 3 cannot** — all three are custom storefronts
with no brand index and no collection JSON. For those, `scope_type` can only be `full_store`.

**The brand filter is not optional.** cosmetics.lk's 292 collections include "Accessories",
"Acne Treatment", "All Products", "Aloe Vera Products" — 203 of the 292 are merchandise
categories, not brands. Without the filter, a brand-scoped scan would queue category crawls and
report them as brands. The rule used is the store's own convention (`-in-sri-lanka` suffix on
cosmetics.lk) plus a category-word check elsewhere; both are recorded in the data file so a
human can review the classification.

### 4.5 Shopify `/collections/vendors?q=` is NOT a reliable built-in route

The brief asked me to test this. It could not be confirmed: the probe returned **HTTP 429** on
both stores tried (`blushme.lk`, `luxessebeauty.lk`), so the route is **unverified**. Per the
ground rules a 429 is a recorded finding and not retried. Phase 1 must not depend on it; the
`/collections.json` handle list is the verified source.

### 4.6 The brief's example brand URLs, checked

| example from the brief | result |
|---|---|
| `realcosmetics.lk/product-category/aplb/` | **200** ✓ (also discovered independently via WC categories) |
| `kikibeauty.lk/brand/anua/` | **200** ✓ (note: WC taxonomy exposes it as `/product-category/`) |
| `essentials.lk/collections/anua` | 429 — rate-limited, not confirmed |
| `cosmetics.lk/collections/cetaphil-in-sri-lanka` | 429 — rate-limited, but **confirmed present** in `/collections.json` with `products_count: 143` |
| `cosmetics.lk/collections/cosrx-in-sri-lanka` | 429 — rate-limited, but **confirmed present** with `products_count: 22` |
| `orionxoxo.lk/collections/vendors?q=Beauty of Joseon` | 429 — unverified |

The 429s came after this session had already made many requests to those hosts. They are
recorded as blocks, not worked around.

### 4.7 Ground truth for coverage

`data/catalogue_ground_truth.json`: **10,174 products** across the 10 measurable Shopify
stores. Adding the three WooCommerce stores (313 + 365 + 1196) and the three custom stores
(386 + 34 + 2787) and our own (1239) gives **16,494 products across 17 domains**, which is the
denominator §9 uses. Our own store's 1,239 comes from its sitemap, because its JSON is 403.

### 4.8 Brand map from the INDEX PAGE, and why the counts disagreed

Condition #4 requires the brand map to come from the store's brand index page, never the
unfiltered `/collections.json` list. That turned out to be the single most consequential
instruction in this run, because **the two sources disagree about both membership and counts.**

**Source: `https://cosmetics.lk/pages/all-brands`** — one polite request (status 200,
823 KB). Brands are read from the page's own `ai-brand-nav` block, which opens with
alphabetical headings (A, B, C …) and lists one link per brand. Classification is therefore
**structural**, not word-based.

| | `/collections.json` (292 collections) | brand index page (171 links) |
|---|---|---|
| candidate "brand" links | 292 | 171 |
| kept as brands | 89 (by the `-in-sri-lanka` suffix) | **49** |
| actually categories | **30 of those 89** | 122 correctly excluded |

The suffix rule is a trap: `all-products-in-sri-lanka`, `face-toners-in-sri-lanka`,
`salicylic-acid-in-sri-lanka`, `cocoa-butter-products-in-sri-lanka` and 26 others all carry it
while being categories. Conversely, a word-based filter suppresses real brands, because
handles like `sunthera3`, `life-brand` and `the-ordinary` contain category-ish words. Only the
index page separates the two, which is exactly why condition #4 exists.

**The counts, reconciled** (`data/brand_count_reconciliation.json`):

| brand | brief's expected | **index page label** | `/collections.json` | verdict |
|---|---|---|---|---|
| Cetaphil | 74 | **74** | 143 | **brief = index ✓** |
| CeraVe | 119 | **119** | 148 | **brief = index ✓** |
| Cantu | 19 | **19** | 48 | **brief = index ✓** |
| COSRX | 10 | **10** | 22 | **brief = index ✓** |

**All four of your expected counts are exactly the index page's numbers.** My earlier report
called them "MISMATCH" against `collections.json` — that was wrong, and it is corrected here:
`collections.json` is the misleading source. The median ratio is **1.71×** and the maximum is
**27×**, so a collection count can overstate a brand by more than an order of magnitude.

Why: a Shopify collection's `products_count` counts every product matching the collection's
rules — including unpublished, out-of-stock and Sinhala-locale-mirror entries — while the index
label counts what a shopper can actually browse. **A brand-scoped scan will return something
close to the index number, so the index number is the right expectation for the count check.**

**Consequence for Phase 1:** the brand map is built only from index-page links. No collection
crawl is queued for anything that is not on the index. All 49 indexed brands resolved to a
collection and a count, so nothing is unresolvable.

---

## 5. Verified actor table (Apify metadata as of 2026-11-24)

Sources: `data/actor_verification.json`, `data/actor_pricing_tiers.json`,
`data/topapi_verification.json`. Read-only API calls; no run started. **Prices are the `FREE`
tier, because that is this account's plan** — Apify quotes pay-per-event prices per plan tier,
and reading the flat `eventPriceUsd` returns `null` for most actors (that is why a naive read
makes three of these look free).

**Run 16b restricts Phase 0 to `topapi/ecommerce-product-scraper`.** The other four are kept
here because they are the evidence for that decision, not because they will be run.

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

## 6. Pilot results — Run 1 executed, stopped as instructed

**Run 1 ran. Both caps were honoured, but the run did not crawl — it delivered 1 item, so
the duplicate question could not be answered. Step C is paused for your decision.**

### 6.0 Run 1 — cosmetics.lk, 25 items, $0.50 cap

Command (dry-run first, then `--confirm-spend`):

```
python scripts/pilot_run.py --actor topapi/ecommerce-product-scraper \
  --store cosmetics.lk --mode compare --bucket step_c \
  --max-items 25 --max-charge-usd 0.50 --label "RUN 1 compare vs manual apify run"
```

| property | result |
|---|---|
| run id | `3XgqserZVlcfPdw1F` |
| dataset id | `kLtSdHT54seCVvR58` |
| status | `SUCCEEDED` — `"1 product(s) delivered in 1.2 s."` |
| runtime | 8.0 s wall clock (2.9 s actor time) |
| **items delivered** | **1** (of a 25 cap) |
| **actual cost** | **$0.00045** (`usageTotalUsd`) |
| charged events | `{"product": 1, "residential-proxy-per-product": 0, "unblocker-proxy-per-product": 0}` |
| memory applied | 512 MB (requested 1024; the actor's own default won — recorded, not a cap failure) |
| aborted by cap | **no** |

**The three questions you asked, answered from the run object:**

| question | answer | evidence |
|---|---|---|
| Was `maxItems` honoured? | **Yes** | `options.maxItems = 25`, `maxProductResults` input 25, and 1 ≤ 25 |
| Was the max-charge cap honoured? | **Yes** | `options.maxTotalChargeUsd = 0.5`, `isMaxTotalChargeUsdSetByUser = true`; usage $0.00045 ≤ $0.50 |
| Did it stay on the start domain? | **Yes** | the single row is `cosmetics.lk`, `marketplace: cosmetics.lk`; 0 off-domain rows |
| Were `?variant=` duplicates charged? | **CANNOT BE DETERMINED** | 0 rows had a `?variant=` URL, because only 1 row was returned at all |

**Why only one item.** The run's own `statusMessage` says `1 product(s) delivered in 1.2 s`,
and the row carries `detailStatus: "detail-page"` — the actor treated the store **home page**
as a single product page and read the one product linked from it
(`/products/beauty-consultation`). A Shopify home page is not a product listing, and
`urlIncludePatterns: ["cosmetics.lk/*"]` excludes nothing, so the pattern is not the cause.
The fix is a listing URL, which is exactly what Run 2 (a collection) tests.

**A cost-precision bug the run exposed, and fixed.** The ledger recorded Run 1 as
**$0.00** because `money()` quantises to the cent and `$0.00045` rounds to zero. That
understates spend and lets the cap check drift. `ledger.py` now separates the two:

* `money()` — budgets and caps, cent-precise (unchanged);
* `precise()` / `precise_str()` — **actual charges at 6 dp**;
* `spent_usd()` uses `precise()`;
* the self-test gained checks 10 and 11 that pin a $0.00045 charge surviving exactly and
  `money()` still rounding budgets to the cent (now **11/11**).

Run 1 was then re-reconciled at its true cost (`scripts/reconcile_run1.py`). Evidence:
`data/run1_analysis.json`.

**Ledger after Run 1** (`python scripts/ledger.py --status`):

```
hard cap        : $15.00
account ceiling : $5
effective cap   : $5
spent           : $0.292450
reserved        : $0.00
remaining       : $4.71

run_key                actor                              bucket   worst  actual   status
manual-cosmetics.lk-20 apify/e-commerce-scraping-tool     None     5.00   0.292    reconciled-manual
cosmetics.lk-step_c-20 topapi/ecommerce-product-scraper   step_c   0.50   0.00045  reconciled
```

**Total Phase 0 spend: $0.292450** — the $0.292 manual run (other account) plus Run 1's
$0.00045. **$4.71 remains.**

**Per your condition 1, I have NOT started Run 2.** The caps were honoured, so the trigger
for stopping was not "a cap failed" — but Run 1 returned 1 item instead of a crawl, so its
purpose (measuring duplicate charging and off-domain behaviour) is unmet. See §11 Q1 for
the revised plan I propose.

### 6.1 The real cap: $5.00, and why two numbers disagreed

`data/account_limit.json`, read live in this run:

```
plan                     : FREE (isPaying=False)
monthly usage credits    : $5
maxMonthlyUsageUsd       : $10
usage so far this cycle  : $0.0004308
usage cycle              : 2026-11-23T00:00:00Z -> 2026-12-22T23:59:59Z

headroom under credits   : $4.99957
headroom under hard cap  : $9.99957
BINDING LIMIT            : $5.00 (monthly usage credits)
```

The FREE plan grants **$5 of included usage credits** and separately caps spend at **$10/month**.
Spend cannot pass the smaller, so the cap in force is **min($15 brief, $5 credits, $10 ceiling)
= $5.00**. This resolves the contradiction in the brief: the console's **"$0.29 / $5.00" is the
credit meter**, and `maxMonthlyUsageUsd: 10` is the hard ceiling behind it.

Two things follow, and both matter:

1. **Our usage is $0.00043, not $0.29.** Our account has not spent the $0.292.
2. **The manual run is a different account.** `GET /v2/actor-runs/fbqmBoRucwO0eg1DQ` returns
   **HTTP 403** to the product-intel token. A run in another account is invisible by design in
   Apify. It is logged in the ledger as `source: manual` and included in the Phase 0 total
   (because it is Phase 0 spend), but it did **not** consume our credits — which is why
   $4.71 of our $5.00 remains.

### 6.2 Cost ledger

`cost_ledger.json`, rebuilt for Run 16b (`scripts/rebuild_ledger.py`).

| | amount |
|---|---|
| Phase 0 brief cap | $15.00 |
| Account usage credits | **$5.00** ← binds |
| Account hard ceiling | $10.00 |
| **Cap in force** | **$5.00** |
| Spent (manual run, other account) | **$0.292** |
| Remaining under the cap | **$4.71** |
| Step C allocation | $4.41 |
| Reserve (one re-run) | $0.30 |

### 6.3 The manual run, verified

Actor `apify/e-commerce-scraping-tool`, input `https://cosmetics.lk/`, run
`fbqmBoRucwO0eg1DQ`, 2026-11-24 17:26:41 → 17:29:39 (2 m 58 s), 512 MB.

**Billed events (console breakdown, supplied by the user):**

| event | count | unit | USD |
|---|---|---|---|
| Product Details (`push-product`) | 44 | $0.006 | $0.264 |
| Browser Rendering per Product | 45 | $0.0006 | $0.027 |
| Actor Start | 1 | $0.0001 | $0.0001 |
| Product Listing (`product-search`) | 1 | $0.0005 | $0.0005 |
| Residential Proxy | 0 | – | $0 |
| Review / Seller / AI Summary / Influencer / Unblocker | 0 | – | $0 |
| **sum of events** | | | **$0.2916** |
| **reported actual** | | | **$0.292** |
| **gap** | | | **$0.0004** (console rounding) |

**The gap is $0.0004 and it is rounding, not a hidden charge.** It cannot be confirmed from the
run object because that object is unreadable to us (403), so `usageTotalUsd` and
`chargedEventCounts` remain **unverified** — recorded as such rather than assumed.

**Every claim in the brief about this dataset, re-checked offline** (`grouping_experiment.py`):

| claim | verified result |
|---|---|
| 44 rows for a requested cap of 25 | **true** — the item cap was **not honoured** |
| no max-charge cap set (console "Maximum cost per run" $5) | **true** — worst case was $5.00, actual $0.292 |
| 22 distinct product URLs once the query string is stripped | **true** (23 including the off-site URL) |
| 21 real products + "Beauty Consultation" (null price) | **true** |
| 21 rows are `?variant=` duplicates | **true** — exactly 21 |
| 1 off-site row `paykoko.com/customer-education` "STEP 1" | **true** — brand null, 1 row |
| `availability` null on every row | **true** — 0/44 |
| `gtin` null on every row | **true** — 0/44 |
| rating/reviewCount filled for some only | **true** — `reviewCount: 44` on the sample row, not universal |
| no SKU, MPN, compare-at, or variant list | **true** — none of the four keys exists in the output |
| brand strings inconsistent (Cerave/CeraVe, Dr.Althea/Dr. Althea) | **true** — 15 distinct brand strings |
| "Centella" looks like a product line, not a brand | **true** — `Centella Hyalu-Cica…`, the brand is Skin1004 |
| Niacinamide and Alpha Arbutin each appear as `-2` and `-canada` | **true** — intentional country listings, **same price** |

**Effective cost per useful product — the number that matters:**

```
rows billed                                 44
useful products (in-domain, real, unique)   21
wasted rows                                 23  (21 variant dupes + 1 off-site + 1 non-product)
list price per item                         $0.006
manual run actual                           $0.292
effective cost per USEFUL product           $0.0139
ratio to list price                         2.32x
```

So the manual run's real cost was **$0.0139 per useful product**, not $0.006 — **2.32× the list
price**. At that rate a 16,494-product discovery would cost **$229**, not $7.42. Closing that
gap is the whole point of Runs 1–4.

### 6.4 Offline grouping experiment (filters and badges)

`grouping_experiment.py` over the 44 saved rows. No network, no spend.

**Filtering:** 44 rows → drop 2 non-products (null price "Beauty Consultation"; off-domain
"STEP 1" on paykoko.com) → collapse 21 `?variant=` duplicates → **21 distinct products**.

**Grouping:** 21 distinct products → **19 cards**, because two pairs are country listings of the
same product:

* `The Ordinary Niacinamide 10% + ZINC 1% 30ml` + `… 30ml - Canada` → **1 card, badge "Canada"**
* `The Ordinary Alpha Arbutin 2% + HA Serum 30ml` + `… - Canada` → **1 card, badge "Canada"**

Origin badges found: **Canada ×3, USA ×1, Korea ×1**. Origin comes only from a ` - Country` /
`-Country` title suffix; **no suffix means no badge and no guessing** — 16 of 21 products have
no origin, which is correct rather than "unknown".

Size badges: all 21 titles parse a size (60ml, 100ml, 142g, 739ml, 50ml ×5, 709g, 55g, 38ml,
250ml, 120ml, 30ml ×5, 20g). **Unit-price parse failures: 0** — but that is a property of this
clean sample, not a general result; the wider catalogues showed 73% parse with 39 genuine
ambiguities (Run 16 §7).

Brand normalisation: **15 distinct raw brand strings → 14 normalised**, with the alias table
recording `Cerave→CeraVe`, `Dr.Althea→Dr. Althea`, `Cosrx→COSRX`, `Palmers→Palmer's`.

**What the filters would have saved:** 23 of 44 rows, i.e. **$0.138 of the $0.292**, cutting the
effective cost from $0.0139 to $0.006 per useful product — the list price.

### 6.5 The priced Step C plan (12 runs, in the brief's order)

`data/step_c_plan.json`, computed by `scripts/plan_step_c.py`. Charge caps are sized as
`max(expected × 1.25, $0.05)` instead of a flat $0.50, because a flat cap inflated the
worst-case total to $8.99 and would have made the plan unaffordable for no benefit.

| # | mode | target | items | expect | expect $ | charge cap | |
|---|---|---|---|---|---|---|---|
| 1 | compare | cosmetics.lk | 25 | – | $0.01 | $0.05 | ✅ |
| 2 | collection | `cosmetics.lk/collections/cosrx-in-sri-lanka` | 25 | 22 | $0.01 | $0.05 | ✅ |
| 3 | collection | `orionxoxo.lk/collections/vendors?q=Beauty of Joseon` | 50 | – | $0.02 | $0.05 | ✅ |
| 4 | collection | `realcosmetics.lk/product-category/aplb/` | 50 | – | $0.02 | $0.05 | ✅ |
| 5 | store | naturalcosmeticslk.com | 274 | 274 | $0.12 | $0.15 | ✅ |
| 6 | store | blushme.lk | 623 | 623 | $0.28 | $0.35 | ✅ |
| 7 | store | cosmetics.lk (own) | 1239 | 1239 | $0.56 | $0.70 | ✅ |
| 8 | store | realcosmetics.lk | 1196 | 1196 | $0.54 | $0.67 | ✅ |
| 9 | store | essentials.lk | 2716 | 2716 | $1.22 | $1.53 | ✅ |
| 10 | store | libertystore.lk | 3928 | 3928 | $1.77 | $2.21 | ❌ **deferred** |
| 11 | store | angelsbeauty.lk | 510 | 510 | $0.23 | $0.29 | ✅ |
| 12 | store | beautyharbour.lk | 386 | 386 | $0.17 | $0.22 | ✅ |

```
proposed runs                   : 12
admitted / deferred             : 11 / 1
sum of ALL charge caps          : $6.32
sum of ADMITTED charge caps     : $4.11
sum of all expected cost        : $4.95
Step C allocation               : $4.41
admitted fits the allocation    : True
remaining under the real cap    : $4.71 (cap $5, spent $0.29)
```

**11 runs are admitted at $4.11 of worst-case spend; `libertystore.lk` is deferred** because its
$2.21 cap would push the total past the budget. Its 3,928 products are also the largest single
cost in the plan, so it is the right thing to drop. If you would rather keep it, the equivalent
trade is to drop runs 5, 6 and 8 (2,093 products, $1.17 of caps).

### 6.6 Angel Beauty and Beauty Harbour

Not run. What Step A2 established instead:

* `angelsbeauty.lk` — Shopify (high), 510 products, sitemap and JSON agree, **75 brand
  collections**. Plan run 11.
* `beautyharbour.lk` — custom PHP/LiteSpeed, **386 real products** (sitemap lists 771 because it
  duplicates every URL on `www.` and apex), **no brand index → full scan only**. Plan run 12.
* Neither returned 403/429/CAPTCHA to the homepage or sitemap requests, so "difficult" means
  "non-Shopify", not "hostile". The pilot will record whether `topapi` reports *blocked*
  honestly or returns an **empty dataset with a success status** — that is the specific
  behaviour run 12 tests.

### 6.6 Ledger self-test (real output, `scripts/ledger.py --self-test`)

```
Phase 0 spend-ledger self-test (Run 16b caps)
==================================================================
brief cap $15.00, account credits $5.00, account hard ceiling $10.00
-> effective cap 5.00

1. A run inside its allocation is allowed
  PASS  step_c run: 25 items at $0.006 (=$0.15) fits the $4.41 budget
          -> allowed, worst case 0.15

2. A run that exceeds its bucket allocation is REFUSED
  PASS  step_c run: 5,000 items at $0.006 (=$30.00) blows the $4.41 budget
          -> refused: REFUSED: nocap/actor in bucket 'step_c' needs a worst case of 30.00 but only 4.41 remains of the 4.41 allocation

3. An unbounded run on an actor without maxTotalChargeUsd is REFUSED
  PASS  no item cap and no honoured charge cap: the cost is unbounded
          -> refused: nocap/actor does not honour maxTotalChargeUsd, so an item cap is required to bound the cost; no max_items was given

4. A cap below the actor's published minimum is REFUSED
  PASS  $0.50 charge cap on an actor whose minimum cap is $1.00
          -> refused: min1/actor cannot cap below its minimum charge: asking 0.50 but the actor's minimum is 1.00

5. The TOTAL cap refuses a run even when the bucket has room
  PASS  only $0.10 of the $5.00 credit ceiling left, a $1.00 run in an EMPTY bucket is still refused
          -> refused: REFUSED: cheap/actor would take total spend to 5.90, above the 5.00 cap

6. Reserved (planned but unreconciled) money counts against the cap
  PASS  a $4.90 PLAN already holds the cap; a second $1.00 run is refused
          -> refused: REFUSED: cheap/actor would take total spend to 5.90, above the 5.00 cap

7. The FREE-plan credits bind BELOW the hard ceiling
  PASS  credits $5.00 bind under the $10.00 ceiling while the brief says $15.00 -> effective $5.00

8. Reconciliation flags an estimate gap, and an underestimate explicitly
  PASS  underestimate flagged: worst case $0.02, actual $0.05, gap 0.03

9. A negative gap (cheaper than the worst case) is recorded, not hidden
  PASS  cheaper-than-worst-case recorded: gap -0.01

10. A sub-cent charge is recorded exactly, not rounded to $0.00
  PASS  $0.00045 recorded as 0.00045, spent total 0.000450

11. Budget caps stay cent-precise while actuals keep 6 dp
  PASS  money() rounds a budget to the cent; precise() keeps an actual exact

==================================================================
11/11 checks passed
All checks passed: the ledger refuses an over-budget run.
```

Checks 5 and 6 deliberately attribute the near-cap spend to a **different actor**, so the
target actor's own bucket is empty and only the total ceiling can refuse the run. Without that
split the bucket check fires first and the total-cap path is never actually exercised — which is
what happened in the first draft of this test.

Checks 10 and 11 exist because **Run 1 of the real pilot exposed the bug they now pin**: the
ledger rounded a genuine $0.00045 charge to `$0.00`. The fix splits the two concerns —
`money()` stays cent-precise for budgets and caps, `precise()`/`precise_str()` keep actuals at
6 dp — and `spent_usd()` uses the precise form so the cap check cannot drift.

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
| Liberty lists **Cetaphil Moisturizing Lotion** and it is **sold out** | Re-checked at **variant** level in §8.1b: **11 listings**, **7 sold out and 4 in stock**. "Sold out" is true of most listings, not all. | **partly confirmed** — see §8.1b |
| Watsans lists **Cetaphil Brightening-C Serum** | `watsans.lk` is a custom storefront; its sitemap exposes **2,787** product URLs but the page needs JavaScript. The product page returned 200 with only 2 Cetaphil mentions and no JSON-LD, so **the specific serum could not be verified**. | **unconfirmed** |
| A **Blushme** collection was empty | Blushme has **623 products**. The collection URL is reachable; no Cetaphil products exist there. | **misleading** — an empty *collection* is not an empty *store* |

**Conclusion: 2 of 5 seed observations are confirmed with a correction, 1 is contradicted, and
2 are unverifiable without a paid actor or a JS-capable fetch.** None should be carried into
the design as fact.

### 8.1b The Liberty sold-out case, at variant level (condition #3)

`libertystore.lk` stays **deferred** as a spend target, but the seed case does not need an
actor: the store is Shopify, robots permits `/products.json`, and its full catalogue was
already read for free in Run 16 and saved outside git. The **variant `available` flag** in that
feed is the authoritative stock signal. `scripts/liberty_seed_case.py`, fully offline.

**11 listings of Cetaphil Moisturising/Moisturizing Lotion. 7 are sold out, 4 are in stock:**

| listing | price | compare-at | available |
|---|---|---|---|
| (Discounted Product) Moisturising Lotion 500ml | 14,800 | **16,000** | **true** |
| Moisturising Lotion 500ml | 16,000 | – | false |
| Moisturising Lotion 500ml (SKU 9318637042241) | 10,750 | – | false |
| Moisturizing Lotion 236ml | 8,500 | – | **true** |
| Moisturizing Lotion – Face & Body (2 variants: 59 / 100) | 3,050 / 5,100 | – | **59 true**, 100 false |
| Moisturizing Lotion 591ml (SKU 302990241433) | 11,000 | – | **true** |
| Moisturizing Lotion 250ml – Lightweight Hydration | 7,950 | – | false |
| Moisturizing Lotion 591ml (SKU 772618840599) | 12,900 | – | false |
| Moisturizing Lotion 60ml | 2,850 | – | false |
| Moisturizing Lotion 250ml | 8,450 | – | false |
| Moisturizing Lotion 500ml (Face & Body) | 10,450 | – | false |

**Verdict: partly confirmed.** The brief's "sold out" holds for 7 of 11 listings. The same
500ml product is listed **twice at two different prices** — 16,000 sold out, and a
"Discounted Product" copy at 14,800 with a 16,000 compare-at **in stock** — which is precisely
the case the display-time price-range rule (§10.4) exists to surface.

**Two data-integrity findings from this one seed case:**

* **GTIN `8906005274144` appears twice**: bare on the sold-out 16,000 listing, and as
  `8906005274144-1` on the in-stock 14,800 copy. A suffix-stripped GTIN match would correctly
  pair them; an exact-string match would miss it.
* **SKU `772618073003` appears on two *different* 250ml products at different prices**
  (7,950 and 8,450). A SKU is therefore **not unique** within a store, so a matching tier keyed
  on SKU alone would produce a false merge. The match key must be (store, SKU) at minimum, and
  a duplicate-SKU pair must go to review rather than auto-match.

**Comparison with actor output — not possible, and here is why.** Condition #3 asks for a
comparison against actor output "from a store we do run". The only store Run 1 touched is
cosmetics.lk, and it **refuses `/products.json` (403)**, so there is no free catalogue to
compare against; the actor run itself returned 1 row with `availability: "InStock"` and no
variant list. The comparison becomes possible once a store-wide run on a store with a readable
feed completes (e.g. `essentials.lk`, plan run 9).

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

Sources: `data/cost_estimate.json` (`scripts/cost_estimate.py`) and
`data/cost_projection.json` (`scripts/cost_projection.py`). Arithmetic on `topapi`'s verified
FREE-tier price (**$0.00045/product, no start fee**) and the **measured** catalogue sizes.

### 9.1 One full discovery of all 17 stores

| domain | platform | products | count source | cost |
|---|---|---|---|---|
| libertystore.lk | shopify | 3928 | `/products.json` | $1.77 |
| watsans.lk | custom | 2787 | sitemap | $1.25 |
| essentials.lk | shopify | 2716 | `/products.json` | $1.22 |
| **cosmetics.lk** (own) | shopify | 1239 | sitemap (JSON is 403) | $0.56 |
| lk.spaceylon.com | shopify | 1202 | `/products.json` | $0.54 |
| realcosmetics.lk | woocommerce | 1196 | WC Store API | $0.54 |
| blushme.lk | shopify | 623 | `/products.json` | $0.28 |
| angelsbeauty.lk | shopify | 510 | `/products.json` | $0.23 |
| orionxoxo.lk | shopify | 397 | `/products.json` | $0.18 |
| beautyharbour.lk | custom | 386 | sitemap | $0.17 |
| kikibeauty.lk | woocommerce | 365 | WC Store API | $0.16 |
| glowskinlk.com | woocommerce | 313 | WC Store API | $0.14 |
| naturalcosmeticslk.com | shopify | 274 | `/products.json` | $0.12 |
| runrabbit.lk | shopify | 216 | `/products.json` | $0.10 |
| janet.lk | shopify | 154 | `/products.json` | $0.07 |
| luxessebeauty.lk | shopify | 154 | `/products.json` | $0.07 |
| hibeauty.lk | custom | 34 | sitemap | $0.02 |
| **total** | | **16,494** | | **$7.42** |

**One full discovery costs $7.42 and does not fit the $4.71 remaining under the cap.** Short by
$2.71. This is the central budget finding for Phase 1.

### 9.2 Per-1,000 and per-store

| measure | value |
|---|---|
| per 1,000 products | **$0.45** |
| per median store (566 products) | $0.25 |
| full 16,494-product discovery | $7.42 |
| one brand collection (median 12 products) | $0.005 |
| one brand collection (Cetaphil, 143) | $0.06 |

Brand-scoped scans are cheap enough that cost is not the constraint on them — which is what
makes the `(domain, scope_type, brand_key)` model affordable for daily refreshes.

### 9.3 Staging order that fits the current cap

Cheapest first, so progress is visible and stopping part-way is still useful:

```
 1-14. hibeauty → janet → luxessebeauty → runrabbit → naturalcosmeticslk →
       glowskinlk → kikibeauty → beautyharbour → orionxoxo → angelsbeauty →
       blushme → realcosmetics → lk.spaceylon → cosmetics.lk
       (14 stores, 7,063 products, cumulative $3.18)
 15.   essentials.lk          2716   $1.22   (cumulative $4.40 of $4.71)
 16.   STOP watsans.lk        2787   $1.25   (would reach $5.65)
 17.   STOP libertystore.lk   3928   $1.77   (would reach $7.42)
```

**15 of 17 stores fit** ($4.40 of $4.71, leaving $0.31). `watsans.lk` and `libertystore.lk`
need more budget or a later month. Note the staging order is a *budget* device only —
discovery order does not affect data quality.

### 9.4 Steady state: full discovery plus brand or matched-product refreshes

Model, with every assumption stated:

* **weekly full discovery** = one catalogue per week = 16,494 × 4.33 = 71,419 products/month;
* **daily brand refresh** = the tracked brand collections only. cosmetics.lk alone has 89 brand
  collections; across 14 stores with brand URLs the practical set is a few hundred collections
  of a median ~12–25 products. Assumed **2,000 products/day** = 60,833/month;
* **daily matched-product refresh** = the products actually matched to ours. Assumed **500**
  matched = 15,208/month.

| workload | products/month | monthly cost |
|---|---|---|
| weekly full discovery | 71,419 | $32.14 |
| daily brand refresh (2,000/day) | 60,833 | $27.38 |
| daily matched refresh (500/day) | 15,208 | $6.84 |
| **total** | **147,460** | **$66.36** |

**About $66/month at `topapi` prices — 13× the $5 free-credit allowance.** Phase 1 therefore
needs either a paid Apify plan or a narrower refresh cadence:

| cadence change | monthly cost |
|---|---|
| as modelled above | $66.36 |
| full discovery monthly instead of weekly | $41.64 |
| …and brand refresh weekly instead of daily | **$18.16** |

The two assumptions that dominate this are the **2,000 products/day brand refresh** and the
**500 matched products**; both are placeholders for real numbers the pilot would produce (§11 Q5,
refresh cadence).

### 9.5 What would break this model

* **Residential proxy: +$0.0076/product — 17× the base price.** One automatic fallback to
  residential turns a $7.42 discovery into ~$128 and raises no error. The brief's "default proxy
  only" rule must survive into Phase 1 as a hard interlock, not a preference.
* **The duplicate factor.** The manual run billed 2.32× per useful product. `topapi` reads native
  store feeds and does not charge duplicates, but that is a *claim in its readme*, not a
  measurement — Runs 1–4 exist to measure it. If it holds, these numbers stand; if not, multiply
  them by up to 2.32.
* **Failed re-runs.** A `partial` scan that is re-run doubles that store's cost.

---

## 10. Proposed Phase 1 design

Draft only — **no migration file was created.** This is report text as instructed.

### 10.0 Scan scope model: (domain, scope_type, brand_key)

Every scan is identified by three fields, and the scope type governs what it is allowed to
conclude:

| scope_type | brand_key | meaning | may drive removal? |
|---|---|---|---|
| `full_store` | NULL | crawl the whole storefront | **YES — only this one** |
| `brand` | the brand handle/key | crawl one brand collection | **NO** |
| `matched_products` | NULL | refresh only already-matched products | **NO** |

* **First run on a store is always `full_store`**, and it derives the brand list from the
  products' own brand fields (plus the collection map in §10.3). Later runs let the user pick
  all, one brand, or "refresh matched products".
* A `brand` or `matched_products` scan **may only report on the products it covered**. It must
  record `products_expected = null` and it must never mark anything outside its own coverage as
  removed. This is the rule that prevents "competitor stopped selling X" false alarms when only
  one brand was scanned.
* Scope key for locking: `product_intel:{scope_type}:{domain}[:{brand_key}]`, which the existing
  `scope_key` sanitiser already accepts with **no schema change** (§2.4).

### 10.1 Draft DDL (migration 032 onward)

**No `pi_store`/`product_intel_store` table.** Store identity is the existing `competitors`
row set: a domain is a store, and `is_own` comes from those rows. What is new is a per-domain
platform cache and a brand-URL map, both keyed by the normalised domain.

```sql
-- migration_032_product_intel_core.sql
-- Additive and idempotent. No existing column changes meaning and no row is rewritten.

-- One row per normalised website domain. NOT a store registry: the brands and the is_own
-- flag stay in public.competitors, which already carries them (5 own rows, verified).
CREATE TABLE IF NOT EXISTS public.product_intel_domain (
  domain              TEXT        PRIMARY KEY,   -- normalize_domain() output
  platform            TEXT,                      -- shopify | woocommerce | custom-storefront
  platform_confidence TEXT,                      -- high | medium | none (from the probe)
  sitemap_product_count INTEGER,                 -- ground truth from the probe
  count_source        TEXT,                      -- products.json | wc-store-api | sitemap
  detected_at         TIMESTAMPTZ,
  notes               TEXT
);

-- The brand-to-URL map. Built from each store's own /collections.json or WC taxonomy,
-- and refreshable without a crawl. is_brand separates brands from merchandise categories,
-- which is mandatory: cosmetics.lk has 292 collections and only 89 are brands.
CREATE TABLE IF NOT EXISTS public.product_intel_brand_url (
  id            BIGSERIAL PRIMARY KEY,
  domain        TEXT NOT NULL,
  brand_key     TEXT NOT NULL,          -- normalised: lower, punctuation collapsed
  brand_label   TEXT,                   -- as the store writes it
  collection_url TEXT NOT NULL,
  collection_handle TEXT,
  products_count INTEGER,               -- the store's own count, used for the count check
  is_brand      BOOLEAN NOT NULL DEFAULT true,
  selection_rule TEXT,                  -- how it was classified, for human review
  discovered_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT product_intel_brand_url_uniq UNIQUE (domain, brand_key, collection_url)
);
CREATE INDEX IF NOT EXISTS product_intel_brand_url_domain_idx
  ON public.product_intel_brand_url (domain);

-- External products. external_id is the store's own id, so a re-scan maps to one row.
CREATE TABLE IF NOT EXISTS public.product_intel_product (
  id                 BIGSERIAL PRIMARY KEY,
  domain             TEXT        NOT NULL,   -- joins product_intel_domain.domain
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
  availability       TEXT,                   -- 'in_stock' | 'out_of_stock' | 'unknown'
  images             JSONB       NOT NULL DEFAULT '[]'::jsonb,
  first_seen_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_seen_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  removed_at         TIMESTAMPTZ,            -- set ONLY by a successful full_store comparison
  scope_key_removed  TEXT,                   -- which scan scope proved the removal
  last_scan_id       BIGINT,
  raw                JSONB,
  CONSTRAINT product_intel_product_domain_external_uniq UNIQUE (domain, external_id)
);

-- One row per VARIANT and per COUNTRY listing. Never merged in storage: the 25ml/50ml and
-- Canada/USA grouping happens at display time so each row keeps its own price and stock.
CREATE TABLE IF NOT EXISTS public.product_intel_variant (
  id                 BIGSERIAL PRIMARY KEY,
  product_id         BIGINT      NOT NULL REFERENCES public.product_intel_product(id) ON DELETE CASCADE,
  external_id        TEXT        NOT NULL,
  title              TEXT,
  size_label         TEXT,                   -- '25ml', '50g' as the store writes it
  size_amount        NUMERIC(10,3),
  size_unit          TEXT,                   -- 'ml' | 'g'
  size_basis         TEXT,                   -- 'title' | 'option' | 'none'
  origin_country     TEXT,                   -- parsed from a " - Canada" suffix, else NULL
  origin_basis       TEXT,                   -- 'title_suffix' | 'none'
  sku                TEXT,
  gtin               TEXT,                   -- validated GS1; may come from sku
  gtin_source        TEXT,                   -- 'barcode' | 'sku' | NULL
  mpn                TEXT,
  options            JSONB       NOT NULL DEFAULT '[]'::jsonb,
  price              NUMERIC(12,2),
  compare_at_price   NUMERIC(12,2),
  availability       TEXT,
  unit_price_lkr_100 NUMERIC(12,4),          -- LKR per 100 ml / 100 g; NULL when unparseable
  unit_basis         TEXT,                   -- 'ml' | 'g' | NULL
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

-- Domain-level scan identity, now carrying the full (domain, scope_type, brand_key) key.
-- scope_key mirrors competitors/run_scope.py exactly, so the existing partial unique index
-- pattern applies unchanged and no new locking mechanism is invented.
CREATE TABLE IF NOT EXISTS public.product_intel_scan (
  id             BIGSERIAL PRIMARY KEY,
  domain         TEXT        NOT NULL,       -- joins product_intel_domain.domain
  scope_type     TEXT        NOT NULL,       -- full_store | brand | matched_products
  brand_key      TEXT,                       -- required for scope_type='brand', else NULL
  scope_key      TEXT        NOT NULL,       -- 'product_intel:brand:cosmetics.lk:cosrx'
  status         TEXT        NOT NULL,
  actor          TEXT,
  run_id         TEXT,
  dataset_id     TEXT,
  started_at     TIMESTAMPTZ,
  finished_at    TIMESTAMPTZ,
  products_seen  INTEGER,
  variants_seen  INTEGER,
  products_expected INTEGER,                 -- NULL for a brand/matched scope (partial by design)
  worst_case_usd NUMERIC(10,4),
  actual_usd     NUMERIC(10,4),
  error          TEXT,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- The status vocabulary is enforced inline, so this file needs no ADD CONSTRAINT and
  -- therefore no entry in the reviewed-migration allowlist.
  CONSTRAINT product_intel_scan_status_check
    CHECK (status IN ('complete','partial','blocked','failed','not_checked')),
  -- A brand scan must name its brand; every other scope must not.
  CONSTRAINT product_intel_scan_brand_key_check
    CHECK ((scope_type = 'brand' AND brand_key IS NOT NULL)
        OR (scope_type <> 'brand' AND brand_key IS NULL))
);
CREATE INDEX IF NOT EXISTS product_intel_scan_domain_time_idx
  ON public.product_intel_scan (domain, created_at DESC);
```

Note for the reviewer: **both CHECK constraints are inline in `CREATE TABLE`**, so this file
contains no `ADD CONSTRAINT` and does not trip the `migrate.py:40` guard. That means migration 032
needs **no** entry in `db/reviewed_migrations.py` and cannot silently widen that allowlist.

### 10.2 Status model

| status | meaning | how it is decided |
|---|---|---|
| `complete` | run succeeded AND products_seen ≥ 95% of the ground truth | `full_store` only: comparison against §9.1 |
| `partial` | run succeeded but products_seen < 95% | the coverage gap is recorded, never hidden |
| `blocked` | actor reported a block, or our probe got 403/429/CAPTCHA | a block is a finding, not a failure to retry |
| `failed` | the run errored, timed out, or returned no dataset | error text stored verbatim |
| `not_checked` | no run has been attempted for this domain | the default |

**"not found" vs "could not crawl" is the distinction the brief demands**, and it is a
consequence of this model: `partial`/`blocked`/`failed` mean "we do not know"; only a
`complete` scan may conclude that a product is absent.

### 10.3 Removal rules (scope-aware — this is the dangerous part)

A product/variant may be marked `removed_at` **only** when ALL of these hold:

1. the scan's `scope_type` is **`full_store`** — a `brand` or `matched_products` scan may
   **never** remove anything, because it never looked at the rest of the catalogue;
2. the scan ended **`complete`** (products_seen ≥ 95% of the known ground truth);
3. the run was **not item-capped** — a run that stopped at `maxProductResults` has not seen the
   whole catalogue, so its absences mean nothing;
4. the product's `last_seen_at` is **older than the previous successful `full_store` scan**,
   i.e. it was present before and is absent now;
5. the product is inside that scan's coverage (same `domain`).

Every removal records `scope_key_removed`, so "why did this disappear?" is always answerable.
A `brand` scan that sees 12 of 143 Cetaphil products **must not** mark the other 131 removed —
this is the single most likely source of a false "competitor stopped selling X" alarm, and the
`schema` enforces the preconditions (`products_expected IS NULL` for non-full scopes).

### 10.4 Display-time grouping (never merged in storage)

Every variant and every country listing is its own row (§10.1). The card is assembled at read
time:

* **group key**: `(domain, brand_normalised, base_title)` where `base_title` has the size and
  the origin suffix removed;
* **size badge**: distinct `size_label`s, e.g. `25ml, 50ml`. Comes from the title or a variant
  option; `size_basis` records which so a title-derived size can be distrusted later.
* **origin badge**: distinct `origin_country`s, e.g. `Canada, USA`. Parsed from a ` - Country`
  / `-Country` suffix. **No suffix → no badge and no guessing**; 16 of the 21 manual-run
  products correctly show no origin.
* **price range**: shown only when the grouped rows disagree, e.g. `LKR 14,800–16,000`. This is
  exactly the Liberty case in §8.1, where the same 500ml lotion is listed twice at two prices.
* **stock per row**, not per card: one country can be sold out while another is in stock, and
  the manual run's `availability: null` shows the actor may not tell us at all.

The grouping rules were validated offline on real data (§6.4): 21 rows → 19 cards, 2 Canada
pairs merged, 0 unit-price parse failures on that sample.

### 10.5 Brand alias table and the filters

Two filters are mandatory and both are pure functions with their own unit tests:

**Non-product filter** (drops a row before it is stored):
* off-domain URL (host ≠ the scan's domain) — the manual run billed `paykoko.com` this way;
* null price AND null availability (nothing to compare);
* known service pages (`/products/beauty-consultation`, gift cards).

**Off-domain filter**: `urlIncludePatterns` is set to the start host on every run, AND the
result is re-checked after the fact, because the manual run proves an actor can leave the site.

**Home-page filter (from Run 1):** `topapi` treats a store HOME page as a single product page
and returns one row. Every scan must therefore start from a **listing URL** — Shopify
`/collections/<handle>`, WooCommerce `/product-category/<slug>/` — and a run whose start URL is
a bare domain root must be **rejected before spending**, not attempted. `pilot_run.py` now
accepts a full URL for exactly this reason.

**Brand alias table** (normalises before matching, never rewrites the source):
`Cerave→CeraVe`, `Dr.Althea`/`dr althea→Dr. Althea`, `Cosrx→COSRX`, `Palmers→Palmer's`,
`La Roche Posay`/`Laroche-Posay→La Roche-Posay`, `The Ordinary→The Ordinary`. The table lives in
code with a test per alias, and every normalisation keeps `brand_raw` beside it so a wrong alias
is visible and correctable. **`Centella` is NOT a brand** — it is a product line; the brand is
Skin1004, which is why alias mapping alone is not enough and the review queue exists.

**Identifier uniqueness (found in §8.1b, and it changes the match key):** SKU
`772618073003` appears on **two different products at different prices** in one store, and GTIN
`8906005274144` appears both bare and `-1`-suffixed. Therefore:

* a GTIN match must **strip a store-added suffix** before comparing, and a suffix-stripped
  match is still auto-safe because it is the same underlying barcode;
* a **SKU is not unique per store**, so the second matching tier keys on
  `(domain, sku)` and any SKU that maps to more than one product goes to the **review queue**,
  never an automatic merge.

### 10.6 Popup with a cost estimate before queueing

The scope popup shows an estimate **before** anything is queued, computed from the same
constants the ledger uses:

```
This scan
  Store     cosmetics.lk
  Scope     ( ) Full store    (~1,239 products, about $0.56)
            (•) One brand     Cetaphil — 143 products, about $0.06
            ( ) Refresh matched products   500 products, about $0.23
  Cap       $0.70   (worst case, charged only for products actually returned)
  Budget     $4.71 of $5.00 available this cycle
  [ Queue scan ]   [ Cancel ]
```

The estimate is `products_expected × $0.00045`, and it is shown with the *cap* next to it so the
user sees both the expectation and the worst case. Queueing is refused client- and server-side
if the cap would exceed the remaining budget — the same `ledger.check()` call the runner uses,
so the popup cannot disagree with the runner.

### 10.7 Worker waking and status polling (asynchronous)

Reuse the existing on-demand pattern rather than inventing a scheduler:

1. the API enqueues a `scraper_runs` row with the scan's `scope_key`, status `queued`;
2. the frontend calls `wakeWorker` (`frontend/src/lib/wakeWorker.js:169`) to start the Fly
   machine — a no-op if it is already running;
3. the worker claims the run, performs the scan under `WORKER_SCRAPER_HARD_TIMEOUT_SEC`, writes
   `product_intel_scan` progress, and exits when idle (`idle_exit.py`);
4. the page polls `GET /api/product-intel/scans/{id}` every 3 s (the existing
   `STATUS_POLL_SECONDS` constant) and renders `queued → running → complete|partial|blocked|failed`.

No new cron, no new always-on process. The scan is asynchronous precisely so a 2–3 minute actor
run does not hold an HTTP request open.

### 10.7b Direct polite `/products.json` instead of an actor (evaluation, not implemented)

Condition #5 asks whether we should read Shopify stores **ourselves** instead of paying an
actor. Evidence assembled from the Step A2 measurements only
(`data/direct_fetch_evaluation.json`); **nothing was implemented and no extra request was made**
beyond the free platform detection already done.

**Measured route per store:**

| domain | platform | `/products.json` | route | why |
|---|---|---|---|---|
| angelsbeauty.lk | shopify | **510** | **direct** | returned 510 products, free |
| blushme.lk | shopify | **623** | **direct** | free |
| essentials.lk | shopify | **2716** | **direct** | free |
| janet.lk | shopify | **154** | **direct** | free |
| libertystore.lk | shopify | **3928** | **direct** | free |
| lk.spaceylon.com | shopify | **1202** | **direct** | free |
| luxessebeauty.lk | shopify | **154** | **direct** | free |
| naturalcosmeticslk.com | shopify | **274** | **direct** | free |
| orionxoxo.lk | shopify | **397** | **direct** | free |
| runrabbit.lk | shopify | **216** | **direct** | free |
| **cosmetics.lk** (own) | shopify | **403** | apify | storefront refuses the feed |
| realcosmetics.lk | woocommerce | n/a | apify | no Shopify feed (WC Store API works, see below) |
| glowskinlk.com | woocommerce | n/a | apify | same |
| kikibeauty.lk | woocommerce | n/a | apify | same |
| beautyharbour.lk | custom | n/a | apify | no feed |
| hibeauty.lk | custom | n/a | apify | no feed |
| watsans.lk | custom | n/a | apify | no feed |

**The numbers:**

```
direct route         : 10 of 17 stores
apify needed         : 7 stores
direct requests      : 45 total (~0.9 min at 1.2 s apart)
direct cost          : $0.00
products on the apify route : 6,320  = $2.84 at topapi prices
if EVERY store used topapi  :        = $7.47
```

So a direct fetch would cut the first-discovery cost from **$7.47 to $2.84** and make the whole
first pass fit the $4.71 remaining budget with room to spare. It also removes the duplicate
problem entirely: `/products.json` returns product objects, never `?variant=` URLs, so the
2.32× waste measured on the manual run cannot occur.

**But there are five real constraints, and one is fatal for a straight swap:**

1. **No `barcode` key.** Verified on three stores: `variants[].barcode` is **absent** from the
   feed, so a GTIN can still only come from `sku` (§8.2, 54% of variants). No worse than the
   actor, but no better.
2. **No currency field.** `currency` is absent from the product object on all three stores
   sampled, so the currency must come from the store (or JSON-LD), never assumed.
3. **No rating or review count.** Both absent, so a ratings feature needs a different source
   under either route.
4. **The Sinhala locale mirror** doubles any naive count; the reader must dedupe handles exactly
   as the probe does (§4.2).
5. **Our own store cannot use it** (403), so cosmetics.lk needs the actor **or** a per-product
   JSON-LD fetcher (~1,239 requests, ~25 min at 1.2 s).

**Recommendation: a hybrid, with direct fetch first.** Use `/products.json` for the 10 Shopify
stores where it returns 200; use `topapi` for the 3 WooCommerce stores (whose own public Store
API is also free and returns exact counts, so a direct reader is viable there too), the 3 custom
storefronts, and cosmetics.lk. That is **$2.84 instead of $7.47** for the same coverage.

**What I am NOT claiming:** I have not implemented the reader, have not measured its runtime
against a real 3,928-product store, and have not proven the feed's price strings survive a
locale change. Those are Phase 1 tasks. The evaluation above only shows the route exists and is
free, which is what condition #5 asked for.

### 10.8 Module layout

```
backend/product_intel/
  __init__.py
  domains.py         # domain → product_intel_domain row; reuses competitors.domains
  brand_urls.py      # build/refresh product_intel_brand_url from collections.json or WC API
  scanner.py         # one scan: ledger gate → actor call → dataset → upsert
  actors.py          # topapi only: input templates for store / collection / matched modes
  normalise.py       # actor payload → product/variant/snapshot rows
  identifiers.py     # GS1 check digit, unit-price parsing, origin-suffix parsing
  grouping.py        # display-time card assembly (sizes, origins, price range)
  matching.py        # the 3-tier priority; price never a key
  status.py          # the status model + scope-aware removal rules
backend/worker/product_intel_job.py   # queued scraper_run → scan, under the existing worker
frontend/src/app/product-intel/page.jsx
frontend/src/app/api/product-intel/scans/route.js
```

### 10.9 How scans reuse `apify_client`

Reuse `_get_tokens("product_intel")` and `_call_actor_with_failover` as-is, but Phase 1 must
first fix §2.2 items 3 and 4: pass the caps, and price tiered events. Without those two
changes, every Phase 1 run is unbounded and its cost unreconciled — the exact failure mode
Phase 0's ledger exists to prevent.

Concretely, every `_call_actor_with_failover` call site for Product Intel must pass:

```python
max_items=<scope item cap>,
max_total_charge_usd=<the ledger plan's charge cap>,
memory_mbytes=1024,
run_timeout=timedelta(seconds=900),
```

and `_charged_event_cost` must fall back to `eventTieredPricingUsd[<plan tier>]` when
`eventPriceUsd` is null, otherwise `topapi`'s cost reconciles to **$0** and the ledger learns
nothing (this is exactly how three of five actors looked free in Run 16, §2.1).

### 10.10 Test plan

| test | what it pins |
|---|---|
| `test_product_intel_ledger.py` | port the Phase 0 self-test; refusal is the assertion (9/9 today) |
| `test_product_intel_scope.py` | a `brand`/`matched_products` scan can **never** set `removed_at`; the CHECK rejects a brand scope without a `brand_key` |
| `test_product_intel_status.py` | a capped run can never be `complete`; `partial`/`blocked`/`failed` never conclude absence |
| `test_product_intel_gtin.py` | GS1 check digit; SKU-as-GTIN accepted; suffixed SKUs (`…-P`) rejected |
| `test_product_intel_matching.py` | 469 GTIN auto-matches, 222 name+size → review; **assert price is never read as a key** |
| `test_product_intel_grouping.py` | 21 rows → 19 cards; `Canada` badge on the two country pairs; no badge when there is no suffix |
| `test_product_intel_brand_urls.py` | the `-in-sri-lanka` rule keeps cosmetics.lk at 89 brands, not 292; the 3 no-brand stores stay `full_store` only |
| `test_product_intel_filters.py` | off-domain row dropped; null-price service page dropped; `?variant=` duplicate collapsed |
| `test_product_intel_caps.py` | `max_total_charge_usd` and `max_items` are passed on every run |
| `test_product_intel_cost_estimate.py` | the popup estimate equals `products × $0.00045` and the queue is refused over budget |
| Playwright `product-intel.spec.mjs` | scope popup, estimate, queued → running → complete polling |

### 10.11 Files to touch

| file | change |
|---|---|
| `backend/competitors/apify_client.py` | pass the four caps; tiered-event pricing; `APIFY_ACTORS["product_intel"]` |
| `backend/competitors/run_scope.py` | **none** — already accepts `product_intel:{scope}:{domain}[:{brand}]`; document the form only |
| `backend/db/migration_032_product_intel_core.sql` | new (§10.1) |
| `backend/product_intel/**` | new (§10.8) |
| `backend/worker/runner.py` | dispatch `product_intel` run type |
| `backend/.env.example` | the two `APIFY_API_TOKEN_PRODUCT_INTEL_*` names + any new limits |
| `backend/tests/test_env_example_complete.py` | `product_intel` in the workload tuple |
| `backend/tests/test_blank_numeric_env.py` | only if a new numeric setting is imported at import time |
| `frontend/src/app/product-intel/page.jsx` | new route (scope popup, estimate, status polling) |
| `frontend/src/app/components/NavLinks.jsx` | one nav entry |
| `frontend/src/app/api/product-intel/scans/route.js` | enqueue + status |
| `frontend/e2e/product-intel.spec.mjs` | new |

---

## 11. Risks, blocked sites and open questions

### CHECKPOINT 2 — the five things you asked me to present

**1. Account limit found.** `monthlyUsageCreditsUsd = $5.00` and `maxMonthlyUsageUsd = $10.00`;
the lower binds, so **$5.00**. Live usage **$0.000431**. The console's "$0.29 / $5.00" is the
credit meter; our account has not spent the $0.29 (that run is on another account).

**2. Platform table.** §4 — 11 Shopify, 3 WooCommerce, 3 custom, 0 unknown; every domain has a
sitemap; all 3 WooCommerce stores expose the public Store API.

**3. Brand-URL map and its gaps.** §4.4 — **14 of 17 stores** have brand URLs (89–477 brands
each); **3 stores have none** (`beautyharbour.lk`, `hibeauty.lk`, `watsans.lk`) and can only
offer `full_store` scans. `/collections/vendors?q=` is **unverified** (429 on both attempts).

**4. Cost estimate per store.** §9.1 — full discovery of 17 stores = **$7.42** against **$4.71**
remaining; **15 of 17 fit** ($4.40). Staging order in §9.3.

**5. Run-by-run plan with worst-case charge each.** §6.5 — 11 admitted runs at **$4.11** total
in caps, 1 deferred. Order follows your brief exactly: compare → collection tests → pilot
stores → difficult stores.

### Blocked / refused

| site | what happened | how it is recorded |
|---|---|---|
| **cosmetics.lk** (our own) | `/products.json` → **403**, and **collection-scoped** `/collections/*/products.json` → **403**, while robots.txt permits all of them | `blocked` for those endpoints; catalogue read via sitemap + JSON-LD instead |
| **cosmetics.lk** | later requests → **429** (twice, after long pauses) | recorded; I stopped rather than retry |
| **essentials.lk, libertystore.lk, blushme.lk** | on-site **search** URLs → 429 | recorded; switched to the public catalogue endpoint, which did not rate-limit |
| **blushme.lk, luxessebeauty.lk** | `/collections/vendors?q=` → **429** | route left **unverified** rather than assumed |
| everything else | no blocks | – |

No proxies, no evasion, no retry after a 429 on the same path.

### Risks

1. **The FREE plan is the binding constraint.** $5 of credits/month cannot run a 17-store
   programme (~$66/month at `topapi` prices). Either a paid plan or the reduced cadence in
   §9.4 ($18.16/month) is required.
2. **`topapi`'s on-domain and duplicate behaviour is unproven.** Its readme says duplicates are
   not charged; it says nothing about staying on the start domain. The manual `apify` run left
   the domain and billed a `paykoko.com` row. Runs 1–4 measure this before any large spend.
3. **A brand-scoped scan can silently look like a catalogue shrink.** 12 of 143 Cetaphil
   products seen by a brand scan must never remove the other 131. The scope-aware removal rules
   (§10.3) plus the `brand_key` CHECK exist purely for this.
4. **GTIN is SKU-derived.** If a store changes its SKU convention the top matching tier decays
   from 54% to 0% with no error. Needs monitoring, not a one-off migration.
5. **Localized sitemap mirrors** inflate any naive URL count by 2× (proven on 3 stores). A
   coverage metric built on raw `<loc>` counts would report ~200% coverage.
6. **Residential proxy is 17× the base price** on `topapi` ($0.0076 vs $0.00045). One automatic
   fallback turns a $7.42 discovery into ~$128 without raising an error.
7. **`dataRetentionDays: 7`** — Apify dataset IDs expire in a week; nothing may reference them
   long-term, so rows must be copied into our own tables promptly.
8. **Tiered pricing.** `_charged_event_cost` (`apify_client.py:263`) reads flat `eventPriceUsd`
   and returns `None` for tiered events, so cost reconciliation would record ~$0 for `topapi`.
9. **`is_own` is on the row, not the domain** — 5 rows, one inactive. A domain-level view must
   aggregate with `OR`, or our own store reads as a competitor from some rows.
10. **3 custom storefronts can only be full-scanned** (`beautyharbour`, `hibeauty`, `watsans`),
    so brand-scoped refreshes are unavailable for them — and `watsans.lk` is the second most
    expensive store (2,787 products, $1.25) with JS-rendered prices.

### Open questions for you

1. **REVISED PLAN after Run 1 — I need your approval to continue.** Run 1 honoured both caps
   but delivered 1 item (a Shopify home page is not a listing), so it measured the caps but not
   the behaviour. Two changes are needed and both are cheap:

   * **Re-run the comparison on a LISTING URL**, not the home page:
     `https://cosmetics.lk/collections/all-products-in-sri-lanka` (the store's own "All
     Products", 2,755 products per its index) with `maxItems 25`, cap **$0.05**. Expected cost
     ≈ $0.011; this is the run that actually answers the duplicate/off-domain question.
   * **Keep every later run on a listing URL too.** Every store has one: Shopify
     `/collections/<handle>`, WooCommerce `/product-category/<slug>/`.

   Revised order (11 runs, **$4.13** of caps against $4.41, expected actual **$3.19**;
   planned + already spent = **$4.42**, inside the $5.00 cap):

   | # | target | items | expected | cap | purpose |
   |---|---|---|---|---|---|
   | 1b | `cosmetics.lk/collections/all-products-in-sri-lanka` | 25 | $0.0112 | $0.05 | **the real comparison**: duplicates, off-domain, field fill |
   | 2 | `cosmetics.lk/collections/cosrx-in-sri-lanka` | 25 | $0.0112 | $0.05 | collection URL + count check against **10** (index label) |
   | 3 | `orionxoxo.lk/collections/vendors?q=Beauty of Joseon` | 50 | $0.0225 | $0.05 | vendor route |
   | 4 | `realcosmetics.lk/product-category/aplb/` | 50 | $0.0225 | $0.05 | WooCommerce pagination |
   | 5 | naturalcosmeticslk.com (`/collections/all`) | 274 | $0.1233 | $0.16 | pilot store |
   | 6 | blushme.lk (`/collections/all`) | 623 | $0.2804 | $0.35 | pilot store |
   | 7 | cosmetics.lk full | 1239 | $0.5576 | $0.70 | our own store |
   | 8 | realcosmetics.lk full (WC API) | 1196 | $0.5382 | $0.68 | pilot store |
   | 9 | essentials.lk full | 2716 | $1.2222 | $1.53 | pilot store |
   | 10 | angelsbeauty.lk full | 510 | $0.2295 | $0.29 | difficult store |
   | 11 | beautyharbour.lk full | 386 | $0.1737 | $0.22 | difficult store (non-Shopify) |

   `libertystore.lk` stays deferred, as you directed. If you prefer to hold the budget further,
   runs 1b–4 alone cost **$0.20** of caps ($0.068 expected) and answer every mechanism question
   — I would do those first and return for a second look.

2. **`topapi` will not crawl a home page.** Confirm the listing-URL approach above. If a store
   has no usable listing URL, the run should be rejected before spending, not attempted.
3. **The brand counts in your brief were RIGHT and my earlier reading was wrong.** The index
   page says Cetaphil **74**, CeraVe **119**, Cantu **19**, COSRX **10** — your numbers exactly.
   `/collections.json` reports 143/148/48/22 for the same handles because it counts products a
   shopper cannot browse. §4.8 has the reconciliation; the count check must use the **index**
   number.
4. **Brand map source.** Built from `/pages/all-brands` as you required: **49 brands**, with
   **122 non-brands excluded**. The `-in-sri-lanka` suffix alone would have kept 30 categories
   ("all-products", "face-toners", "salicylic-acid"). No collection crawl will be queued for
   anything not on the index. Note the index yields 49 brands, not the 89 I estimated earlier
   from the suffix rule — the 89 was the wrong number.
5. **Does `topapi` stay on the start domain?** Run 1 stayed on-domain but only saw 1 row. Run 1b
   will give a real answer; if it follows off-site links like `apify` did, I stop and report.
6. **The brief and the snapshot both went missing.** `competitor_brand_intelligence_claude_brief.md`
   and `cosmetics-competitors-2026-11-24.json` are not in the workspace. The live read-only DB is
   a stronger source for §3, but the `_key`/`row_ids` quirks cannot be checked without the file.
7. **`cosmetics.lk` 403.** Our own store refuses `/products.json` **and** collection-scoped
   `/collections/*/products.json`. Reading 1,239 products via JSON-LD is ~1,239 polite requests
   (~25 min at 1.2 s). Approve that, or supply a Shopify Admin token (a new secret, which Phase 0
   forbade).
8. **Refresh cadence.** §9.4 assumes 2,000 products/day of brand refresh and 500 matched
   products. Those two numbers swing the monthly bill between $18 and $66; what are the real
   targets?
9. **`oz` in unit prices.** Imported sizes use `oz`, ambiguous between mass and volume. I mapped
   it to mass (28.3495 g). Confirm, or send those rows to the review queue instead.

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

CLEAN: no token value and no unapproved '<apify-token-prefix>' literal in the tree.
exit: 0
```

The scanner loads the 15 secret values in-process, compares them, and prints only their
**names**. The Apify token prefix appears in the committed tree only inside `secret_scan.py`'s
own detector (4 lines), which is unavoidable and allowlisted. A literal `git grep` for the
prefix under the audit directory returns exactly those 4 lines of `secret_scan.py` — its
docstring, its `FORBIDDEN_LITERALS` tuple, a comment, and its success message — and nothing
else. (The prefix is written here as `<apify-token-prefix>` rather than literally, so that this
report does not itself trip the scan it documents.)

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

The ledger self-test output is quoted in full in §6.6: **11/11 checks passed** (checks 10 and 11
were added in this run to pin the sub-cent precision bug that Run 1 exposed).

### 12.4 No migration, scheduled job, UI change or `.env.example` change

```
$ git status --porcelain | grep -E 'migration_|\.sql$'
(none)

$ git status --porcelain | grep -E '\.env\.example|\.env\.local'
(none)

$ git status --porcelain | grep -E 'frontend/|\.jsx?$|\.tsx?$'
(none)

$ git status --porcelain | grep -E 'scheduler|\.github/|fly\.|vercel\.'
(none)

$ git status --porcelain | grep 'cosmetics-video-qc/'
(none)
```

Every changed and added path is under `docs/audits/product-intel-phase0/`. The draft DDL for
migration 032 exists **only as text inside this report** (§10.1). No scheduled job was created.
No UI file was touched. No platform secret was set. The manual dataset was copied to
`E:\product-intel-phase0-raw\` and the copy that arrived in the repo root was **deleted**, so
the full 44-row file is not committed — only a 20-row sample is.

### 12.5 Ledger total is at or under the cap from §1, with planned-versus-actual

```
$ python scripts/ledger.py --status
hard cap        : $15.00
account ceiling : $5
effective cap   : $5
spent           : $0.292450
reserved        : $0.00
remaining       : $4.71

run_key                actor                              bucket   worst  actual   status
manual-cosmetics.lk-20 apify/e-commerce-scraping-tool     None     5.00   0.292    reconciled-manual
cosmetics.lk-step_c-20 topapi/ecommerce-product-scraper   step_c   0.50   0.00045  reconciled
```

| | amount |
|---|---|
| Phase 0 brief cap | $15.00 |
| Account usage credits | **$5.00** ← binds |
| Account hard ceiling | $10.00 |
| **Cap in force** | **$5.00** |
| **Actual spend** | **$0.292450** |
| Reserved now | $0.00 |
| **Remaining** | **$4.71** |
| Revised Step C plan (§11 Q1) | **$4.13** of caps |
| Planned + spent | **$4.42245** — inside the $5.00 cap ✅ |

**Planned versus actual, per run:**

| run | status | planned (worst case) | actual | gap |
|---|---|---|---|---|
| manual `fbqmBoRucwO0eg1DQ`, cosmetics.lk | executed by user, other account | $5.00 (console cap) | **$0.292** | −$4.708 |
| **Run 1** `3XgqserZVlcfPdw1F`, cosmetics.lk home | **executed** | $0.50 | **$0.00045** | −$0.49955 |
| Run 1b–11 (revised, §11 Q1) | planned, not executed | $4.13 total | – | – |
| libertystore.lk | **deferred** by your instruction | $2.21 | – | – |

Every executed run came in far under its worst case, which is the expected shape: the cap
bounds the *worst* case, and a run that delivers fewer products costs proportionally less.
The ledger records the gap explicitly for both runs rather than treating "under budget" as
unremarkable.

---

## Appendix — artefacts

| file | what it is |
|---|---|
| `data/run1_analysis.json` | **Run 16b Run 1**: caps honoured, on-domain, 1-item diagnosis |
| `data/brand_index_map.json` | **§4.8** brand map from `/pages/all-brands` (49 brands, 122 non-brands) |
| `data/brand_count_reconciliation.json` | **§4.8** brief's counts vs index vs `/collections.json` |
| `data/liberty_seed_case.json` | **§8.1b** variant-level sold-out check, offline |
| `data/direct_fetch_evaluation.json` | **§10.7b** direct `/products.json` feasibility, measurement only |
| `data/account_limit.json` | the real FREE-plan limits and the binding cap |
| `data/registry_snapshot_analysis.json` | §3, read-only registry read (snapshot absent) |
| `data/platform_probe.json` | §4 platform + sitemap + `/products.json` + WC Store API counts |
| `data/brand_url_map.json` | §4.4 raw collections per store |
| `data/brand_collections.json` | §4.4 brand-vs-category split from the collection list |
| `data/topapi_verification.json` | §5 pricing, schema and the open questions for `topapi` |
| `data/cost_estimate.json` | §9.1 full-discovery cost and the §9.3 staging order |
| `data/step_c_plan.json` | §6.5 the pre-Run-1 12-run plan (superseded by §11 Q1) |
| `data/grouping_experiment.json` | §6.4 / §8.2 filters, badges, effective cost per useful product |
| `data/repo_findings.json` | §2 Step A with file:line |
| `data/catalogue_ground_truth.json` | §4.7 real product counts |
| `data/field_completeness.json` | §7 field matrix per store |
| `data/sku_gtin_analysis.json` | §8.2 GTIN availability via the SKU field |
| `data/matching_experiment.json` | §8.2 three-tier matching on saved data |
| `data/seed_case_verification.json` | §8.1 seed-case recheck |
| `data/own_store_probe.json` | §4.3 cosmetics.lk 403 + JSON-LD evidence |
| `data/actor_pricing*.json`, `data/actor_verification.json` | Run 16 actor metadata (superseded by §5) |
| `data/pilot_plan.json`, `data/cost_projection.json` | Run 16 two-actor artefacts (superseded) |
| `samples/run1_cosmetics_compare_sample.json` | **Run 1's dataset** (1 row returned) |
| `samples/manual_run_fbqmBoRucwO0eg1DQ_sample.json` | **20 rows** of the manual run |
| `samples/*_sample.json` | 20-product slices of each competitor catalogue |
| `cost_ledger.json` | the spend ledger (manual + Run 1, both reconciled) |

Reproduce in order: `account_limit.py`, `registry_snapshot_analysis.py`, `platform_probe.py`,
`brand_url_discovery.py`, `brand_index_map.py`, `brand_count_reconciliation.py`,
`verify_topapi.py`, `read_topapi_readme.py`, `grouping_experiment.py`, `liberty_seed_case.py`,
`direct_fetch_evaluation.py`, `save_manual_sample.py`, `rebuild_ledger.py`, `reconcile_run1.py`,
`plan_step_c.py`, `verify_revised_plan.py`, `cost_estimate.py`, `ledger.py --self-test`,
`ledger.py --status`, `secret_scan.py`.

`pilot_run.py` is the only script that can spend money. It is dry-run by default, needs
`--confirm-spend`, accepts a full listing URL, and **refuses a store-root URL before spending**
because Run 1 proved a home page yields a single row.
