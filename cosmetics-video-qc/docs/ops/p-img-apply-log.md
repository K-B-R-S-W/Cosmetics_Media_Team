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

Pending at the time this log was created; see the final section after the commits,
Vercel deployment and Fly image update.
