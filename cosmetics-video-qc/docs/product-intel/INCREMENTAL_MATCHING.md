# Incremental matching: design note (no code)

Status: proposal only. Nothing here is implemented. It exists because
CHECKPOINT 10 E.2 found that a **tracked run of 21 URLs re-matches the whole
store**.

## The problem, measured

| Run | Offers in store | Our variants | Pairs compared | Wall | CPU |
|---|---|---|---|---|---|
| watsans tracked, 21 URLs | 2,615 | 1,244 | **3,253,060** | 348 s | 122 s |
| cosmetics.lk full | 1,244 own records | (own store) | n/a | 11 s | ~0.2 s |

A tracked run refreshes 21 pages but calls `generate_candidates(own_variants,
all_store_offers)`, so it burns 154 s of wall and 110 s of CPU generating
candidates for 3.25 million pairs, then writes all 5,701 match rows because
`last_seen_scan_id` is stamped on every one. The work is proportional to the
store's catalogue, not to what changed.

## The condition for "changed"

An offer needs re-matching only when any **matching input** changed. Matching
inputs are exactly the fields the evidence hash already covers:

- title (name tokens and score),
- brand key,
- size text / value / unit,
- variant and shade text,
- manufacturer code,
- GTIN (barcode),
- country edition,
- product form signal,
- bundle flag.

In practice, after `upsert_offers_bulk` returns the stored rows, an offer is
**changed** when either:

1. it is new this scan (no previous row, or `first_seen_scan_id == scan_id`), or
2. its `evidence_input_hash` differs from the hash stored on its existing
   matches, or it had no matches at all.

The safest cheap predicate is a single **offer input hash** computed from the
same fields when the offer is written:

```
offer_input_hash = sha256(title|brand_key|size_text|variant_text|
                          manufacturer_code|gtin|country_edition|is_bundle|form_class)
```

Store it on `product_intel_offers`. Then:

```
changed_offers = offers where offer_input_hash differs from the stored one
                 OR first_seen_scan_id = this scan
```

An offer whose hash is unchanged cannot produce a different candidate against
any of our variants, so skipping it is sound. Price, stock, image and timestamps
are deliberately **not** in the hash: they never affect matching.

## What the run would then do

1. Fetch and upsert the offers as it does today (unchanged).
2. Select `changed_offers` by the predicate above.
3. Call `generate_candidates(own_variants, changed_offers)`.
4. Merge the resulting rows against the existing matches **for those offers
   only**.
5. Leave every other offer's matches untouched, including their
   `last_seen_scan_id`.

For the measured tracked run this turns 3.25M pairs into about 21 pages ×
one variant row each ≈ tens of offers × 1,244 variants, a few tens of thousands
of pairs: roughly a 100× reduction, and the 154 s generation should fall under
2 s.

Removal detection still needs the **full** offer id set from the feed, which a
tracked run already has. Unchanged offers keep their existing matches, and an
offer absent from a complete full scan still goes through the existing
two-consecutive-complete-scan removal rule, so nothing about removal changes.

## Risks to correctness

1. **Missed input change.** If a matching input changes but the hash does not
   cover it, the pair keeps a stale decision. Mitigation: derive the hash from
   the same function that builds `evidence`, and add a test that changing any
   single input field changes the hash.
2. **Order dependence.** `generate_candidates` blocks by GTIN, code and brand
   index. Restricting the offer list changes nothing about those indexes because
   they are built from the offer list actually passed in; a candidate between a
   changed offer and a variant is unaffected by other offers. Must be proven by
   an equivalence test.
3. **Uniqueness in rule 3.** The auto rules count candidates per offer and per
   own variant **inside the store** at the 0.86 threshold. If only changed
   offers are generated, that count would miss unchanged candidates and rule 3
   could confirm an ambiguous pair. **This is the main risk.** The fix is to
   compute the counts from the **stored** matches (all candidates, changed or
   not) rather than from the batch being written. `candidate_counts` already
   takes a list of match rows, so it can be fed the union of stored and new rows.
4. **Starved re-checks.** An offer whose hash never changes is never re-matched.
   That is correct for matching but means a bug in the matcher stays invisible
   for that offer. Mitigation: a periodic full re-match (for example on every
   full-catalogue scan, which already exists) stays as the safety net.
5. **Evidence hash versus offer hash.** Two hashes now exist. The offer hash
   decides *what to match*; the match evidence hash decides *whether a
   decision's evidence changed*. They must not be conflated.

## Interaction with the auto rules

- Rules run on the rows the run writes. A skipped offer writes no rows, so its
  existing system decisions stand. That is correct: the evidence did not change.
- A rule decision undone by a person stays undone, because `was_undone` reads the
  audit table, not the run's row set.
- Rule 3's per-store uniqueness must read the full stored candidate set, per
  risk 3. Without that, incremental matching would make rule 3 unsafe, so the
  uniqueness fix is part of the same change, not a follow-up.
- A rule change (a new threshold or a new conflict rule) requires a full
  re-evaluation pass, exactly like the CHECKPOINT 9 rollout script. The
  `scripts/product_intel_apply_rules.py` pass already exists and is not affected.

## Interaction with the data epoch

- The epoch must still bump at the end of every terminal scan, changed offers or
  not, because store scan status, request counts and durations change.
- Snapshots keyed on the epoch will therefore still invalidate once per scan.
  That is intended: the Overview reports scan health, which did change.
- A finer-grained option (bump only when a match, offer or event row changed)
  would cut snapshot rebuilds but is **not** proposed here: it risks a stale
  snapshot, which is the exact failure the epoch was added to fix.

## Test plan

1. **Hash coverage.** For each matching input field, changing the field alone
   changes `offer_input_hash`. Changing price, stock, image or observed-at alone
   does not.
2. **Equivalence.** For a fixed store snapshot: run the current full matching and
   record every accepted/pending/rejected row; then run incremental matching
   with a subset of changed offers; assert the resulting match rows and rule
   decisions are identical to the full run for the whole store.
3. **Rule 3 uniqueness.** Construct a store where one offer has two candidates
   at >= 0.86 and only one of them changed. Assert rule 3 leaves the pair
   `ambiguous_name` in both the full and incremental runs.
4. **Tracked-run work reduction.** On the recorded 21-URL watsans fixture,
   assert the candidate count falls from 5,701 rows to only the changed offers,
   and that no match row outside the changed offer set is written.
5. **Removal unchanged.** A tracked run followed by a complete full scan still
   needs two consecutive complete full scans to record a removal.
6. **Epoch.** Every terminal status still bumps the epoch with incremental
   matching on.
7. **Performance.** Candidate generation for the tracked fixture under 2 s wall,
   measured the same way as CHECKPOINT 10 E.1.

## Why this is a note and not code

It changes how matches are produced, which touches the correctness of every KPI
and of rule 3's uniqueness test. Per CHECKPOINT 10, no new automatic decisions
or matching behaviour are to be introduced without approval, so this stays a
design note with a test plan for a later approved step.
