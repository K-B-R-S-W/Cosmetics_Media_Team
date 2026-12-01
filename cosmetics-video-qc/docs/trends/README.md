# Trends (TikTok viral-reel finder)

Trends finds TikTok reels worth borrowing for the shop, keeps a shortlist with a
saved copy of each video, and lets the team write down how they would adapt it.

Two tabs on `/trends`:

- **Latest Trends** — every reel a scan kept, filtered by language, minimum views
  and age (7 / 14 / 30 days, default **Last 30 days**), sorted by Reach, views or
  share rate. Clicking a cover opens the TikTok embed.
- **Shortlist** — the reels the team kept, in the same card grid. Each card carries
  the video status, the adaptation note and the format tag. The popup plays our own
  saved copy, not the TikTok embed.

## What a scan does

1. Reads the **active** rows of `trend_seeds` (the eight search terms are seeded by
   migration 050). Hashtags are supported by the schema but not seeded.
2. Calls `clockworks/tiktok-scraper` through `_call_actor_with_failover("trends", …)`,
   which resolves **only** `APIFY_API_TOKEN_TRENDS_1` / `_2`.
3. Keeps rows that are not ads, have at least `DEFAULT_MIN_VIEWS` views, and were
   posted within `DEFAULT_WINDOW_DAYS` (30, matching the actor's `PAST_MONTH`).
4. Scores each kept row: `outlier = views / creator_followers` (shown as **Reach**)
   and `share_rate = shares / views`.
5. Caches the poster to `trends/covers/<video_id>.<ext>` and persists the row.
6. Records Apify's real `usage_total_usd` on the `trend_runs` row. The dialog's
   dollar figure is labelled **estimate**.

A second scan while one is queued or running is refused with a clear message: scans
use one fixed scope key (`trends_scan:tiktok:all`), video downloads use one key per
video.

### How a scan is queued (shared worker)

The Find New Reels button writes **two rows** and wakes the one Fly worker, the
same way Analyzer, Competitor Intel and Product Intel do:

1. `trend_runs` — the scan identity and history (`status: queued`);
2. `scraper_runs` with `run_type = "trends_scan"`, `scope_key =
   "trends_scan:tiktok:all"` and `details.trend_run_id` pointing at row 1;
3. `wakeWorkerSafely({ source: "trends-scan", runId })` with the existing
   `ON_DEMAND_WAKE` / `FLY_API_TOKEN` / `FLY_APP_NAME` / `FLY_WORKER_MACHINE_ID`.

`claim_next_scraper_run` does not filter by `run_type`, so the deployed worker's
dispatch is what routes the row to `trends.worker.run_scan_job`. The worker adopts
the queued `trend_runs` row (compare-and-set `queued → running`) instead of
creating a second one; the fixed scope key plus `activeScanRun` keep exactly one
scan active.

If the `scraper_runs` insert fails, the `trend_runs` row is cancelled, so no
orphan blocks the next scan. A failed **wake** never fails the enqueue: both rows
stay queued and the page says why. Shortlist and Re-download queue a
`trends_video_save` row (one scope key per video) and wake the worker the same
way.

A `trend_runs` row queued for over 15 minutes with no queued/running
`scraper_runs` row for it is closed as cancelled by the worker's startup
recovery and by the page's active-scan check, and the page offers **Cancel** for
a queued scan. Cleanup stays inline in the daily Vercel cron; no cleanup row is
queued.

## Reach, not "outlier"

`outlier` is the stored column and it never changes. The UI calls it **Reach**,
because a sub-1 multiple is a big account with ordinary reach, not an outlier:

| Value | Chip | Meaning |
| --- | --- | --- |
| ≥ 10× | accent | this reel reached far more people than the creator has followers |
| 1× – 10× | normal | more reach than followers |
| < 1× | muted | a large account with ordinary reach — never red, never an error |
| missing / 0 followers | no chip | never `Infinity×` or `NaN×` |

Tooltip: *"Views divided by the creator's followers. Above 1× means this reel
reached more people than the creator has followers."*

## Expiry rules

Only files expire. **No row is ever deleted by expiry.**

| Rule | Value |
| --- | --- |
| Shortlist window | 30 days rolling from `shortlisted_at` |
| Play reset | each play resets `expires_at` to `now + 30 days` |
| Hard cap | `shortlisted_at + 60 days` — a play can never extend past this |
| Sweep | daily Vercel cron `/api/cron/trends-cleanup`, plus an opportunistic sweep when the Shortlist tab opens |
| What is removed | the object under `trends/videos/` only; the row, its cover, its note and its TikTok link stay |

A video that is gone shows "Video expired" with **Re-download** (starts a fresh
30/60-day cycle) and **Open on TikTok**. A re-download reuses
`trends/videos/<video_id>.mp4`; the old object is overwritten.

**Un-shortlist** is the one place a file is deleted on demand: it removes the stored
object under `trends/videos/` (through the guarded helper, which refuses any other
prefix), clears the video fields and puts the item back to `new` in Latest Trends.
The note and the format tag are kept.

## Environment variables

### Fly worker (`cosmetics-media-worker`)

| Variable | Purpose |
| --- | --- |
| `APIFY_API_TOKEN_TRENDS_1` | primary Trends actor token |
| `APIFY_API_TOKEN_TRENDS_2` | failover slot for a 429 / quota error on slot 1 |
| `TRENDS_COST_PER_RESULT_USD` | estimate only, default `0.006`; the run records the real cost |
| `S3_ENDPOINT_URL`, `S3_ENDPOINT_URL_S3`, `S3_REGION` | object storage (Tigris) |
| `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` | bucket + credentials for covers and saved videos |
| `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` | the three `trend_*` tables |
| `TRENDS_WORKER_ENABLED` | optional on the worker; the **web** side is what gates the UI |

### Vercel (frontend)

| Variable | Purpose |
| --- | --- |
| `CRON_SECRET` | bearer checked by `/api/cron/trends-cleanup` and the competitor cron |
| `TRENDS_WORKER_ENABLED` | `"true"` only after the worker is deployed; off by default |
| `ON_DEMAND_WAKE` | `fly` — the same switch Analyzer / Competitor Intel / Product Intel use |
| `FLY_API_TOKEN`, `FLY_APP_NAME`, `FLY_WORKER_MACHINE_ID` | server-only wake target; no Trends-specific machine or token |
| `S3_*` (all six names) | server-side presigning for covers and playback |
| `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` | server-side reads and updates |

`TRENDS_WORKER_ENABLED` is a fail-closed flag. When it is not exactly `"true"`:

- the scan button, Shortlist and Re-download are **disabled** with a calm message
  (not an error state);
- the three POST routes answer **503 before any write**, so nothing is ever queued
  that an old worker could claim.

### Local development

`frontend/.env.local` needs the **`S3_*` values** for covers and saved videos to
work. Without them the app still runs and the API returns `cover_url: null`, so
every card shows the "No preview" placeholder and playback reports that the video
is not saved. That is the intended degraded state, not a bug.

The backend (`backend/.env`) needs the Supabase values plus the two Trends Apify
tokens for `python -m trends.cli`.

## Database

Migration `050_trends.sql` creates three tables and nothing else:

| Table | Holds |
| --- | --- |
| `trend_seeds` | the search terms, `is_active`, unique on `(term, kind)` |
| `trend_runs` | one row per scan, with `cost_usd` from Apify and the item counters |
| `trend_items` | one row per TikTok `video_id`, with the metrics, the cover key and the shortlist state |

RLS is on, `PUBLIC`/`anon`/`authenticated` are revoked, and `service_role` holds the
DML grants — the same shape as migrations 007 and 032–049. Seeds are inserted with
`ON CONFLICT (term, kind) DO NOTHING`, so re-running adds nothing.

`python -m db.migrate --status` before and after applying; `--apply --only
migration_050_trends.sql` applies just this file.

### Deleting a source

`DELETE /api/trends/seeds` removes **one** `trend_seeds` row, and that is the only
deletion in the feature besides the Un-shortlist video object. It requires a
signed-in user and a `seedId` in the body, answers 404 for an unknown id, and is
scoped by that id alone.

Nothing else is affected, because there is no foreign key to cascade:
`trend_items.found_by` is a plain `TEXT[]` of the terms that matched, and migration
050 declares no `REFERENCES` or `FOREIGN KEY` at all. Deleting a source therefore
leaves every reel, every run row, every cover and every saved video intact — the
reels simply keep their recorded term. The unique `(term, kind)` index means a
deleted default seed can be added again with **Add source**; migration 050 is not
re-run and does not need to be.

The switch (`is_active`) stays for pausing, which is reversible. With every source
deleted the Trends page disables the scan with a plain sentence and quotes `$0.000`.

## The TikTok embed popup

Clicking a cover on Latest Trends opens the TikTok embed
(`https://www.tiktok.com/embed/v2/<id>`). TikTok's document paints a white page
around its player, and because it is cross-origin no CSS of ours can reach it.

**Measured** (`e2e/trends-embed-measure.spec.mjs`, video
`7710269667759181070`, 2026-11-30): the iframe renders at 360 × 640, the player
plus controls occupy 325 × 578 at `x = 18`, leaving white bands of 18 left, 17
right, 62 bottom and 0 top — 26.1% of the frame. `color-scheme: dark`,
`prefers-color-scheme: dark` and both together changed **nothing** (identical
pixels), which proves the white is painted by TikTok's document rather than by
the iframe's backdrop.

**The fix is a clip.** `.tr-embed-stage` is sized to the measured 325 × 578 and
`overflow: hidden`; the iframe is scaled to 110.77% × 110.73% and shifted left by
5.5385% of the stage, so the white falls outside the clip. The controls sit
inside the measured box, so the crop never cuts them. The numbers live in
`frontend/src/app/trends/embedLayout.js` with the measurement in a comment —
**re-measure if TikTok changes its layout**. The stage is black underneath, so a
layout change can only ever show a dark frame, never a white block.

The Shortlist popup uses the same 325 × 578 stage around our own saved `<video>`,
so both players look identical.

### Deciding inside the popup

The embed popup carries the card's two decisions so the team does not have to close
it first:

| Action | What happens |
| --- | --- |
| **Shortlist** (primary) | The same handler the card runs: the row becomes `shortlisted`, the background download starts, and the click returns at once. The button becomes a disabled "Shortlisted", a "Saving video..." line appears while the download runs, and the card behind updates. The popup stays open. |
| **Not relevant** (secondary) | The same handler the card runs: the row becomes `hidden`, the popup closes and the card leaves the grid. A "Reel hidden. Undo" offer stays for 6 seconds; Undo puts the status back to `new`, **no row is deleted**. |

Both are the page's own handlers passed down as props, so the popup cannot drift from
the card and there is no second copy of the logic. With `TRENDS_WORKER_ENABLED` off
the Shortlist button is disabled with the card's calm message and no request is sent
(the handler refuses before the fetch); Not relevant still works, because hiding needs
no worker. A failure keeps the popup open, shows the calm error with Retry, and leaves
the buttons as they were. Both results are announced through a polite live region.

Re-prove the crop against the real embed at any time:

```powershell
cd cosmetics-video-qc\frontend
$env:TRENDS_EMBED_REAL="1"
npx playwright test e2e/trends-embed-clip.spec.mjs --config playwright.real.config.mjs
```

It fails if a white band reappears or if the controls stop being visible.

## Deploy order

Vercel auto-deploys on merge, and the worker deploys from GitHub Actions, so the
order below is what makes a Vercel-first window harmless.

1. **Apply migration 050** (already applied). Do not re-run it.
2. **Merge** the branch to `main`.
3. **Confirm the worker workflow is green.** `.github/workflows/deploy-worker.yml`
   runs on a `main` push touching `backend/**`, `fly.worker.toml`, the workflow or
   `scripts/ci/**`. It gates on the reusable `ci.yml`, then `scripts/ci/deploy_worker.sh`:
   builds `sha-<12>` on the Fly remote builder and runs
   `flyctl machine update <id> --image … --skip-start --yes`, waiting up to 25 min
   for an idle stop and retrying `MANIFEST_UNKNOWN` up to 5 times. It never starts
   the Machine and never uses `fly deploy`.
4. **Set the Fly secrets**: `APIFY_API_TOKEN_TRENDS_1`, `APIFY_API_TOKEN_TRENDS_2`,
   `TRENDS_COST_PER_RESULT_USD=0.006`, and confirm `S3_*` + `SUPABASE_*`.
5. **Set the Vercel variables**: `CRON_SECRET`, `S3_*`, `SUPABASE_*`, and only now
   `TRENDS_WORKER_ENABLED=true`. Redeploy so the running build picks them up.
6. **Confirm the second cron** in the Vercel dashboard: `0 20 * * *`
   (competitor scan) and `30 21 * * *` (trends cleanup) — 2 of the 2 Hobby slots.
7. Only then create the first production scan.

Vercel may go live before the worker. That is safe **because** step 5 keeps
`TRENDS_WORKER_ENABLED` off until the worker is confirmed; the UI disables every
action and no `scraper_runs` or `trend_runs` row is written.

The worker must still be deployed **before** `TRENDS_WORKER_ENABLED` is turned on
for a different reason: it carries the `trends_*` run-type branches. Once the
worker is confirmed, a Trends scan is an ordinary `scraper_runs` row that
`claim_next_scraper_run` hands to that dispatch. Until then the flag keeps the
web side from writing either row, so an old image can never meet a Trends row it
does not understand.

## Rollback

| Situation | Action |
| --- | --- |
| Worker needs reverting | run the **Deploy worker** workflow with `image_tag` = the previous `sha-<12>` or `deployment-…` tag, `dry_run=false`. The script skips the build and only updates the Machine image. |
| A regression in the page | set `TRENDS_WORKER_ENABLED` to anything but `"true"` and redeploy Vercel. The page still browses; scanning, Shortlist and Re-download are disabled and the POST routes refuse before writing. |
| Cron misbehaving | remove the `30 21 * * *` entry from `vercel.json` and redeploy; nothing else depends on it. A sweep that does not run only delays storage deletion. |
| The tables must go | **`migration_050_trends_down.sql` must not be run without written approval.** It drops the three tables and every item, cover reference and shortlist note with them. |

No part of the rollback deletes a `trend_*` row.

## CLI (Phase 1 entry points)

```bash
cd cosmetics-video-qc/backend
python -m trends.cli estimate                      # no spend
python -m trends.cli scan --results-per-seed 2 --results-cap 16 --spend-cap 0.30
python -m trends.cli save-video <video_id> <video_url>
python -m trends.cli cleanup --dry-run
python -m trends.cli replay <items.json> --cost-usd 0.0892   # re-persist a paid dataset
```

These call the job functions **directly** — no queue, no Fly wake, no
`scraper_runs` row. `replay` is for a run that succeeded at Apify but failed to
persist locally, so a persistence bug never costs a second scan.

## Tests

| Layer | Command |
| --- | --- |
| Backend | `cd cosmetics-video-qc/backend && python -m pytest tests/test_trends_*.py -q` |
| Frontend unit | `cd cosmetics-video-qc/frontend && npm test` |
| Trends UI (mocked, 1440/820/390) | `npm run e2e -- trends-ui.spec.mjs trends-style.spec.mjs trends-settings.spec.mjs --headed` |
| Real data (mandatory before sign-off) | see below |

### Real-data pass

It is read-only by construction: every non-GET request is aborted and recorded.

```powershell
cd cosmetics-video-qc\frontend
# 1. Start the app with the REAL environment (production .env.local).
npx next dev -p 3210

# 2. Capture a signed-in session once (opens a browser; sign in yourself).
powershell -ExecutionPolicy Bypass -File scripts\pi_login.ps1

# 3. Run the pass.
$env:TRENDS_REAL="1"
$env:PI_REAL_BASE="http://localhost:3210"
$env:PI_STATE_PATH="$env:TEMP\pi-real\storage.json"
npx playwright test e2e/trends-real-data.spec.mjs --config playwright.real.config.mjs
```

Screenshots land in `docs/trends/real-data/`.

### Data-only checks (no browser, no session)

Both are read-only and print a JSON report rather than any secret or signed URL.

```bash
node scripts/trends_covers_check.mjs       # every cover_key presigns and its object exists
node scripts/trends_items_contract.mjs     # the items-route decoration against real rows
```
