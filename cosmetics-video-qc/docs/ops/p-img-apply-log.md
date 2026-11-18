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
