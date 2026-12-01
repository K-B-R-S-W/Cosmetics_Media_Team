# Product Intel egress — Step 0 inspection

Measured in production, 1 December 2026. No data was read, written or deleted for this
report; every number below is either the owner's measurement or a static reading of the
code paths named.

## (a) Every loader

`PAGE` is 1,000 because that is PostgREST's `db-max-rows` on this project.

| Loader | Table | Columns | Pages | Callers | Needs rejected rows? |
| --- | --- | --- | --- | --- | --- |
| `loadMatches` | `product_intel_matches` | `COLS.matches` = id, own_variant_id, store_id, offer_id, confidence, reason, decision_detail, state, reviewed_by, reviewed_at, review_note, system_rule, created_at, `evidence->edition` | 1 count + 58 | `server.coreAndOffers` (overview, prices incl. the non-snapshot path), `dashboard.loadDashboardData`, `server.loadReviewData`, `server.loadChangesData` | Only the Review Queue (see below) and the product-detail route |
| `hydrateEvidenceByIds` | `product_intel_matches` | id, evidence | 1 per 200 ids | review route (page only) | no |
| `loadOffers` | `product_intel_offers` | `COLS.offers` (25 cols) | 17 | `loadBrandData` (brands matrix + brand detail), `loadOffersByIds` fallback above 3,000 ids | n/a |
| `loadOffersByIds` | `product_intel_offers` | `COLS.offers` | 1 per 200 ids, or the whole table above 3,000 ids | `coreAndOffers`, dashboard (accepted + event offers), review, changes | n/a |
| `loadOwnVariants` | `product_intel_own_variants` | `COLS.ownVariants` (27 cols) | 2 | overview, prices, brands, dashboard, review | n/a |
| `loadOwnProducts` | `product_intel_own_products` | `COLS.ownProducts` | 1 | overview, prices, brands, review, product detail | n/a |
| `loadStoreScans` | `product_intel_store_scans` | `COLS.storeScans` | up to 4 (`maxRows` 4,000) | overview, prices, brands, dashboard, changes, stores, scans, product detail | n/a |
| `loadScans` | `product_intel_scans` | `*` | 1 | changes (30), stores, scans | n/a |
| `loadEvents` | `product_intel_events` | `COLS.events` | 1–5 (`limit` 5,000 default, 60 overview, 200 dashboard) | overview, dashboard, changes | n/a |
| `loadStores` | `product_intel_stores` | `COLS.stores` | 1 | every route | n/a |
| `loadBrandListings` | `product_intel_brand_listings` | `*` | 1 | brands | n/a |
| `loadBrandAliases` | `product_intel_brand_aliases` | `*` | 1 | (exported; no route calls it today) | n/a |
| `loadExclusionRules` | `product_intel_exclusion_rules` | `*` | 1 | overview, prices, product detail | n/a |
| `trackedUrlCounts` | `product_intel_matches` | store_id, offer_id | 1 per 1,000 accepted+verified rows | stores, changes | no (server-filtered) |
| `loadProductOfferData` | matches + variants + product | `COLS.matches` | 1 per table, filtered by `own_variant_id` | `prices/[productId]` | **yes** — this is the only bulk reader that must keep them |
| `countRows` | any | id (head) | 1 | `fetchAll` | n/a |

### Which tab needs which match states

| View | Route | States actually read |
| --- | --- | --- |
| Overview KPIs | `/overview` | accepted + pending. `recordStatus` inspects only accepted and pending; `computeVerification` counts accepted only |
| Price Comparison list | `/prices?snapshot=1` | accepted (+ pending only for the row `status` filter). `row.offers_total` is built from **verified** offers, so `pricePositionClass` needs no rejected row |
| Price Comparison (server-paged fallback) | `/prices` | as above — this path downloads every state today |
| Product detail (row expand) | `/prices/[productId]` | **all states for that one product** — `candidates_rejected` is `matches.length - verified.length` |
| Brand Presence | `/brands` | **no matches at all** — offers, stores, variants, listings only. The `/brands?brand=` detail is also match-free |
| Price Changes | `/changes` | accepted only (`matchedOffers` = `matches.filter(acceptsMatch)`) — 1,768 rows, not 57,582 |
| Review Queue (pending) | `/review?view=pending` | pending (266) |
| Review Queue (decided) | `/review?view=decided` | rows with `system_rule IS NOT NULL` — this set lives mostly in the rejected population |
| Review decision POST | `/review/[id]` | one row by id (`select("*")`) |
| Review undo POST | `/review/[id]/undo` | one row by id |
| Dashboard section | `/dashboard` | accepted only (`matches.filter(acceptsMatch)`) |
| Stores & Scans | `/stores`, `/scans` | accepted + barcode_verified/confirmed, counted in the database |

## (b) Why the existing snapshots did not prevent repeated full downloads

Three independent reasons. The first is the one that matters.

### 1. `data_version` moves after every scan because unchanged rows are rewritten

`snapshots.computeDataVersion` hashes `MAX(product_intel_matches.updated_at)`. Every
snapshot is therefore only reused while no match row is written.

`matching_service.persist_candidates` *does* contain a changed-only guard, but its
condition can never hold for a pre-existing row:

```python
if (
    existing
    and existing.get("evidence_hash") == candidate.get("evidence_hash")
    and str(existing.get("last_seen_scan_id") or "") == str(scan_id)   # <-- current scan id
):
    continue
```

`last_seen_scan_id` holds the id of the scan that last wrote the row — i.e. the
*previous* scan. The comparison is against the *current* `scan_id`. On a fresh scan the
two are never equal, so no candidate is skipped. Every candidate falls through to

```python
merged["updated_at"] = now_iso()
```

and `repo.upsert_matches_bulk(merged_rows, ...)` writes all 57,582 rows again, with a
new `updated_at`. That single write is:

- why the file has 149 MB of free space (the old tuple version of every row becomes dead),
- why `data_version` changes after every scan, so every snapshot is invalidated, and
- why `page.jsx`'s `/version` poll invalidates the whole client cache after every scan.

The guard would work if it compared the stored *evidence* rather than the scan id, e.g.
`existing["evidence_hash"] == candidate["evidence_hash"]` plus a no-op-state check. That
proposal is Step 5(a); it is not applied here.

### 2. Routes that bypass the snapshot entirely

| Route | Snapshot consulted? | What it downloads |
| --- | --- | --- |
| `/overview` | yes (`overview`) | matches only on a miss |
| `/prices?snapshot=1` | yes (`prices_rows`) | matches only on a miss |
| `/prices` (no `snapshot=1`) | **no** | full `loadPriceData` → 58 pages, every request |
| `/brands` | yes (`brand_presence`) | offers only on a miss |
| `/dashboard` | yes (`dashboard_section`, write still rejected by the unapplied 049 CHECK) | matches only on a miss |
| `/changes` | **no** | `loadChangesData` → 58 pages of matches + 5,000 events + 30 scans + `trackedUrlCounts` |
| `/review` | **no** | `loadReviewData` → 58 pages of matches + up to 10,000 undones |
| `/prices/[productId]` | no (correctly — it is one product) | rows for one product |

`page.jsx` makes this worse: `prefetchTasks` calls `getPrices(firstPage)` — the
**non**-snapshot path — on every mount and every version change. So the common page load
pays 58 pages of matches for a prefetch that the Price Comparison tab never uses.

`/version` is a fourth reason: it hashes only scan/match/rules, so a review decision
(which changes `data_version` through the epoch but not `/version`) never triggers a
client refresh, and conversely a scan-triggered `updated_at` change invalidates every
tab at once.

### 3. Nothing collapses the per-view recomputes

Each route that misses computes independently: overview, prices, dashboard, changes and
review each call `loadMatches` themselves. One fresh page load can therefore download
the match list five times over. The API log's ~1,081 GETs ≈ 18 full downloads is
consistent with this: one post-scan invalidation fanning out across the tabs, twice.

## (c) Bytes per page load, before and after

Assumptions, from the owner's measurements: one full list download of `COLS.matches`
is ≈46 MB over 58 pages, i.e. ≈800 B per row on the wire; a rejected row averages
1,264 B and its evidence is 48 MB of the 67 MB total.

| Load | Before | After Step 1+2 |
| --- | --- | --- |
| matches list | 59 requests / ≈46 MB | 4 requests / ≈1.6 MB (accepted 1,768 + pending 266 = 2,034 rows, 3 pages + 1 count) |
| offers (by match ids) | 1 request per 200 ids over ~3.3k ids ≈ 17 requests | one `in_(offer_id)` per 200 loaded matches ≈ 11 requests, and only for the 2,034 rows |
| events | 1–5 requests, up to 5,000 rows | 1 request, recent window |
| store scans | up to 4 requests, 4,000 rows | 1 request, latest per store |
| `/changes` | 58 pages + 5,000 events + 30 scans | 1 page of accepted offer ids + one events page |
| `/review` | 58 pages | 1 page (pending) + one filtered decided page |
| Worker per store scan | `select=*` on matches/offers/own_* | named columns, evidence only where the matcher reads it |

The 46 MB list download is 58 pages; after the state filter it is 3. The two thirds of
the match file that is free space is not read either way, but the *live* bytes that
leave the database drop by roughly 96% per list load.
