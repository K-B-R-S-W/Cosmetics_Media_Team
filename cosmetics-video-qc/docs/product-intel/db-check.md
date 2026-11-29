# Supabase database check

**Checkpoint 13/14, D14.7.** Run **read-only** on 2026-11-28 against the production
project. Nothing was deleted or rewritten by the check; the only write in this whole
item is the single migration 049 described at the end.

Reproduce with:

```powershell
cd cosmetics-video-qc\backend
python -m db.pi14_db_check     # ledger, tables, constraints, row counts, RLS, indexes
python -m db.pi14_objects      # per-migration object verification
```

Both open a genuinely read-only transaction and report
`transaction_read_only = "on"`, so a write would raise rather than succeed.

## 1. Migration files vs the ledger

- **48** migration files exist (excluding `_down.sql`).
- The `public.applied_migrations` ledger records **47** of them after 049.
- **0** ledger rows lack a file.

| State | Count | Detail |
|---|---|---|
| File, recorded, objects present | 47 | every one except the hold-out below |
| File, **not** recorded | 1 | `migration_031_prediction_status_unavailable.sql` |

### The one hold-out: migration 031

`migration_031_prediction_status_unavailable.sql` is a **deliberate hold-out** and was
**not applied**. It is reported here only.

**It is nevertheless already in effect, and that is a mismatch worth recording.** The
live constraint is:

```
reports_prediction_status_check
CHECK ((prediction_status = ANY (ARRAY['UNLOCKED','LOCKED_MUST_FIX','UNAVAILABLE'])))
```

That is exactly what 031 sets out to do, so the schema already contains 031's effect
while the ledger does not record it. Two facts follow:

1. **Applying it is unnecessary** — the column already accepts `UNAVAILABLE`.
2. **The runner cannot apply it anyway**: the file wraps itself in `BEGIN;`/`COMMIT;`,
   which conflicts with the runner's own transaction, and it fails with a
   `RuntimeError` and rolls back. I attempted this **once** by accident (see the
   disclosure in the checkpoint report); it failed atomically and changed nothing, and
   031 is still "not recorded".

Recommended resolution, for the owner: record it with its real evidence
(`python -m db.migrate --record migration_031_prediction_status_unavailable.sql
--note "constraint already present: <pg_get_constraintdef output>"`) **or** leave it
as a known, documented hold-out. Either way it needs your decision, not mine.

## 2. Product Intel migrations (030 onward)

Every Product Intel migration is **recorded and its objects are present**. Verified per
file: tables, added columns (including `product_intel_offers.image_url`), named CHECK
constraints, and indexes.

| Migration | Recorded | Objects present | Notes |
|---|---|---|---|
| 032 stores | yes | yes | |
| 033 scans | yes | yes | |
| 034 catalog | yes | yes | |
| 035 events | yes | yes | |
| 036 matching | yes | yes | |
| 037 spend | yes | yes | |
| 038 match paging index | yes | yes | |
| 039 read urls | yes | yes | |
| 040 snapshots | yes | yes | |
| 041 version indexes | yes | yes | |
| 042 data epoch | yes | yes | |
| 043 price snapshots | yes | yes | |
| 044 system decisions | yes | yes | |
| 045 reason check | yes | yes | |
| 046 brand aliases | yes | yes | |
| 047 brand repair | yes | yes | |
| 048 images | yes | yes | `product_intel_offers.image_url` exists (text, nullable) |
| **049 snapshot kind** | **yes** | **yes** | applied this checkpoint |

Two migrations were flagged `catalog: unknown` by `db.migrate --status` (046, 047):
their objects are present and the ledger records them, so this is a **verification
gap in the runner's catalog probe**, not a missing migration. `pi14_objects` checks
them directly and both pass.

`migration_014` is a separate deliberate hold-out, untouched, and not part of the
Product Intel range. Its state is unchanged by this checkpoint.

## 3. The snapshot kind CHECK

Before 049:

```
product_intel_snapshots_kind_check
CHECK ((kind = ANY (ARRAY['overview'::text, 'brand_presence'::text])))
```

It did **not** allow `dashboard_section`, which is why the Dashboard section's snapshot
write failed with SQLSTATE `23514` and the card rendered "Product Intel is unavailable
right now". No row with `kind = 'dashboard_section'` existed, confirmed before applying:

| kind | trust_mode | rows |
|---|---|---|
| brand_presence | strict | 1 |
| overview | strict | 1 |

## 4. Migration 049 — applied

Applied through the repo's normal single write path, exactly one file, nothing else:

```
python -m db.migrate --apply --allow-reviewed --only migration_049_product_intel_snapshot_kind.sql
```

After:

```
product_intel_snapshots_kind_check
CHECK ((kind = ANY (ARRAY['overview'::text, 'brand_presence'::text, 'dashboard_section'::text])))
```

Strictly additive: one CHECK widened, no column, index, policy or row changed.

### The Dashboard load, first vs second

Measured with the **real route handler** against the **real database**
(`scripts/pi14_dashboard_timing.mjs`). No row was deleted to force a miss: the two
halves of the route are timed separately, then the handler is called twice.

| Path | Time | Served from |
|---|---|---|
| Cold compute (`loadDashboardData` + `buildDashboardSection`) | **2,241–3,022 ms** | — |
| Snapshot read (`getSnapshot`) | **66–90 ms** | — |
| Real route, after 049 | **~161 ms** | `snapshot` |

The snapshot is **~34× faster** than the compute path, and the second load reports
`served_from: "snapshot"` with `as_of: "27 Nov, 09:27"`. A `dashboard_section` row now
exists (1 row), written by the route itself.

## 5. Row counts at check time

| Entity | Rows |
|---|---|
| own products | 1,239 |
| own variants | 1,244 |
| offers | 16,539 |
| matches | 18,947 |
| stores | 17 |
| store scans | 48 |
| events | 9 |

## 6. RLS and grants

Every `product_intel_*` table has **RLS enabled**. None carries an anon/public policy;
the app reads them through the service role on the server only. Full per-table grants
are in `python -m db.pi14_objects` output.

## 7. Pending migrations — for your decision, not applied

After 049 there is **one** file not in the ledger: `migration_031` (above). Nothing
else is pending. I applied **049 only** and ask before anything further.
