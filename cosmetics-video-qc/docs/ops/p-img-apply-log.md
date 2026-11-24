# P-IMG apply log

All commands were run from `cosmetics-video-qc/backend` on 2026-11-14 unless noted.
No secret values are recorded here. No Apify run was started and the worker Machine was
never started.

## 1. Lifecycle rules (S3-compatible bucket)

Rollback record: `docs/ops/lifecycle-before-2026-11-14.json` (the raw
`get_bucket_lifecycle_configuration` result before the change).

Commands:

```powershell
python -m competitors.preview_cache --check-lifecycle
python -m storage.s3 --dry-run
python -m competitors.preview_cache --exempt-lifecycle --apply
python -m competitors.preview_cache --check-lifecycle
```

Result: the single whole-bucket `expire-objects-14-days` rule was replaced by five
prefix-scoped 14-day rules (`uploads/`, `reports/`, `videos/`, `frames/`,
`healthcheck/`). `competitor-posts/previews/` and `competitor-ads/previews/` are not
covered. Final check: `exposed=false`, `covers_previews=[]` for both preview prefixes.

**Later change (RUN 11 / F-04, 2026-11-23):** the report prefix was REMOVED from the
rule set. A finished report PDF is the audit trail and is not regenerable — the worker
renders it once and stores the key in `reports.pdf_key` — so expiring the object while
the key survived produced History rows whose download 403'd. The set applied on
2026-11-14 above included that prefix; the CURRENT set is four prefixes:
`uploads/`, `videos/`, `frames/`, `healthcheck/`. `python -m storage.s3 --dry-run` is
the ground truth for what should be live. The frontend also HEADs the object before
signing and answers "This PDF has expired" if an older object is already gone.

Rollback:

```powershell
python -c "import json; from storage import s3; c=json.load(open('../docs/ops/lifecycle-before-2026-11-14.json')); s3.get_client().put_bucket_lifecycle_configuration(Bucket=c['bucket'], LifecycleConfiguration=c['LifecycleConfiguration'])"
```

## 2. Free ad preview re-cache (no Apify)

```powershell
python -m db.backfill_preview_cache --limit 1000
python -m db.backfill_preview_cache --limit 1000 --apply
```

Result: 473 ads scanned; 218 candidates; 197 cached; 199 already present; 21 skipped
because the live poster URL had expired (403/400). No Apify credit was used. The data
change is additive (`metrics.preview_cache_key`, `metrics.preview_cache_url`).

## 3. Free post preview re-cache (no Apify)

```powershell
python -m db.backfill_post_previews --limit 2000
python -m db.backfill_post_previews --limit 2000 --apply
```

The first apply attempt exceeded the local 10-minute shell cap and was resumed with the
same idempotent command in a background process. Combined result from the final database
state: 41 posts newly cached; 166 posts remain `thumbnail_cache_status='failed'`; 230
posts remain without a `preview_cache_key` (74 of the 1,697 have no live thumbnail URL).
The 166 failures are expired signed CDN links and are intended to be picked up by a
future scan. No Apify credit was used. The data change only writes the preview cache
columns.

Rollback: none required; the cache rows/objects are additive. To force a retry, set
`thumbnail_cache_status='failed'` for the affected ids; the next scan retries them.

## 4. Ship

Branch: `fix/audit-nov13-r5` (pushed without force).

Commits:

| Commit | Message |
|---|---|
| `d7c8c3b` | P-IMG: cache-first post growth and image fallback chains |
| `7d263f7` | P-IMG: durable previews, ad poster sources, and free re-cache tools |
| `94df230` | P-IMG: clean CI tests, fly update runbook, and apply log |

Vercel: the Git push succeeded. `https://cosmetics-media-team.vercel.app/login` returned
HTTP 200 with `X-Vercel-Cache: PRERENDER`; the local Vercel CLI token is invalid, so the
deployment id/commit could not be queried. The Git integration owns the deployment.

Fly worker image (built from `backend/` with `--config fly.toml`):

- `registry.fly.io/cosmetics-media-worker:94df230` — digest
  `sha256:f7cf2ba3cede5c74e06f9375defcbe4984d4b968eefcd8803011e274d6c1c07f`
- `registry.fly.io/cosmetics-media-worker:worker` — same manifest digest

Machine update:

```powershell
fly machine update 8365e4f7904568 --app cosmetics-media-worker \
  --image registry.fly.io/cosmetics-media-worker:94df230 \
  --skip-start --yes
```

Final state (verified): machine `8365e4f7904568` (`quiet-wave-8220`, region `sin`,
process group `worker`), `state=stopped`, image `94df230` at digest
`sha256:f7cf2ba3...`, `restart.policy=no`, `auto_destroy=false`, `services=0`.
The command was never run without `--skip-start`; the Machine was not started by this
change. (The status history already showed two external start/exit events around
05:15–05:17Z before the update; no P-IMG command was the source.)

Previous image (rollback):

`registry.fly.io/cosmetics-media-worker:deployment-01M7A8R7HRBJYND071JTF5S1PC`
(digest `sha256:e6da6bb9f66111553b5a7dd9679abeacfc7cc7c86cd72bf24a4b6cb48b9d1443`)

```powershell
fly machine update 8365e4f7904568 --app cosmetics-media-worker \
  --image registry.fly.io/cosmetics-media-worker:deployment-01M7A8R7HRBJYND071JTF5S1PC \
  --skip-start --yes
```

## 5. Paid post-media backfill (approved 2026-11-18)

Three gap-mode scans were run with `--since-days 400`, each with its own hard cap.
No worker Machine was started; it remained stopped before and after these commands.
No secret values are recorded.

```powershell
python -m db.backfill_post_media --since-days 400 --platform tiktok --budget-usd 0.60 --apply
python -m db.backfill_post_media --since-days 400 --platform facebook --budget-usd 0.60 --apply
python -m db.backfill_post_media --since-days 400 --platform instagram --budget-usd 0.10 --apply
```

| Platform | Estimate | Applied | Added rows | Estimated spend | Still missing |
|---|---:|---:|---:|---:|---:|
| TikTok | $0.487 | 6 accounts | 14 | $0.561 | 96 |
| Facebook | $0.515 | 4 accounts | 66 | $0.504 | 100 |
| Instagram | $0.010 | 1 account | 10 | $0.058 | 3 |

Total estimated spend: **$1.123**. The loop stopped at each per-command cap before the
next account (TikTok 6/13, Facebook 4/15, Instagram 1/3).

Post state after the run: **1,787 rows**, 1,558 cached, 132 failed, 97 null status,
201 without a cache key, 75 without a live thumbnail URL. Before the run: 1,697 rows,
1,435 cached, 166 failed, 96 null status, 230 without a key, 74 without a live URL.

Remaining read-only estimate: **$0.889** for Facebook 100, Instagram 3, TikTok 96.
Gap mode scans only the newest 25 posts per account, so some older missing posts remain
outside that window even after a scan. Instagram logged `Poster download failed after 3
attempts: ConnectTimeout` for some posters; those rows should be retried by the next
scan.

Rollback: no rollback is needed. The scan only adds/updates its own posts and cache
columns; no destructive update was made. Deleting the 90 newly added posts would be a
separate, destructive decision and is not recommended.
