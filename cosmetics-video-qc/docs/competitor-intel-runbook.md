# Competitor Intelligence runbook

Two ways to run a scan, and they are different:

1. **Hosted (the normal path).** A single Vercel cron entry,
   `frontend/vercel.json` → `"0 20 * * *"` UTC = **01:30 Sri Lanka time**, calls
   `/api/cron/competitor-scan`. It enqueues the work and wakes the on-demand Fly
   worker. The frontend itself only reads Supabase; it never scrapes.
2. **From a local backend** (PowerShell, Anaconda Python, working directory
   `cosmetics-video-qc/backend`, `PYTHONPATH` set to that directory). Use this only for
   a manual seed, a dry run, or a one-off repair.

Never commit `backend/.env`, and never print token values.

## Vercel function region and feed load (P-PERF, 2026-11-19)

- `frontend/vercel.json` pins serverless functions to **`sin1`** (Singapore), next
  to Supabase. Do not set a conflicting region in the Vercel dashboard
  (Settings -> Functions -> Region); leave it on the project default or set the
  same `sin1`. A dashboard region overrides/conflicts with `vercel.json`.
- The organic feed and ads routes now order/page in Postgres for the default
  `scope=all` views instead of reading every row. Engagement, unclassified and
  own/competitors scope still use the exact full-read fallback.
- `GET /api/competitors` and `GET /api/competitors/ads` return a `Server-Timing`
  header with per-step durations (`schedule`, `count`, `page`, `rows`, `visible`,
  etc.). Counts-only responses may be cached privately for 30 s; list responses
  are `no-store`.
- The index migration is `backend/db/migration_024_competitor_page_indexes.sql`
  (and its down file). It is applied by hand; the API does not apply it.

## Quick reference

| Job | Command | Cost model |
|---|---|---|
| Own brands only (organic posts + ads) | `python -m competitors.ingest_competitor --all --only-own --n 30 --force` | Apify posts/profile only |
| All competitors (organic posts) | `python -m competitors.ingest_competitor --all --n 30 --force` | Apify posts only |
| One account | `python -m competitors.ingest_competitor --platform instagram --account <url> --n 30 --force` | Apify posts only |
| Progress check (profiles + Meta ads) | a small Python script: `start_check_run(...)` then `run_check(run_id, allow_ai=False)` | Apify profiles + Meta ads |
| Google Ads Transparency (own only) | `python -m competitors.google_ads --sweep --only-own --domain cosmetics.lk --budget 0.50` | ~$0.0013/ad + video rows |
| Google Ads Transparency (all) | `python -m competitors.google_ads --sweep --budget 1.50` | ~$1.19 at the 50-ads cap |
| Google plan only (free) | `python -m competitors.google_ads --plan [--only-own] [--domain x]` | $0 |
| Metrics refresh | worker/`competitors.refresh_posts` (or the post refresh API) | Apify actor only |
| KPI lookups | frontend API (`/api/competitors/kpi`) | free (DB reads) |

Costs seen in practice: a 61-target organic run was ~$1.40; profiles ~$0.004 each; Meta ads
~$0.006–0.12 per brand depending on results; Google ~$0.11 for 17 domains (66 ads).
Always run a `--dry-run`/`--plan` first and keep a per-run budget.

## Profiles-only capture

Run from `cosmetics-video-qc/backend`. `--dry-run` prints the targets and the cap without
calling Apify. `--platform` accepts one platform or a comma list; `--name` selects one brand.

```powershell
# One platform, one competitor (YouTube)
python -m competitors.ad_capture --name "Spa Ceylon" --profiles-only --platform youtube --max-profile-cost 0.10 --profile-call-est 0.008

# One platform, one competitor (Facebook)
python -m competitors.ad_capture --name "Spa Ceylon" --profiles-only --platform facebook --max-profile-cost 0.10 --profile-call-est 0.012

# One platform, every active competitor
python -m competitors.ad_capture --all-active --profiles-only --platform youtube --max-profile-cost 0.25 --profile-call-est 0.008 --dry-run

# All four platforms, every active competitor
python -m competitors.ad_capture --all-active --profiles-only --max-profile-cost 0.50 --profile-call-est 0.008 --dry-run
```

Remove `--dry-run` to capture. The cap is a hard ceiling checked before each call; the estimate
is the per-call reserve, and each call is settled to the actor-reported cost.

Expected Free-plan event costs (2026-11): YouTube `$0.004 × 2 events = $0.008` per channel,
Facebook `$0.012` per page, Instagram `$0.0026` per profile, TikTok `$0.0037/result + $0.001
actor start = $0.0047` per profile. With 10 YouTube, 16 Facebook, 17 Instagram and 17 TikTok
rows, one full all-active capture is about **$0.40**; use `--max-profile-cost 0.50`.

## Token slots

Per-workload `APIFY_API_TOKEN_*` slots, in priority order (fallback is the next slot):

| Workload | Slots |
|---|---|
| Instagram posts/profiles | `APIFY_API_TOKEN_INSTAGRAM_1`, `_2` |
| TikTok posts | `APIFY_API_TOKEN_TIKTOK_1`, `_2` |
| YouTube | `APIFY_API_TOKEN_YOUTUBE_1`, `_2` |
| Facebook pages | `APIFY_API_TOKEN_FACEBOOK_1`, `_2` (also `FACEBOOK_PAGES_*` names accepted) |
| Meta ad library | `APIFY_API_TOKEN_META_ADS_1`, `_2` |
| TikTok Creative Center ads | `APIFY_API_TOKEN_TIKTOK_ADS_1`, `_2` |
| Google Ads Transparency | `APIFY_API_TOKEN_GOOGLE_ADS_1`, `_2` |
| Reserve for failures | `APIFY_API_TOKEN_RESERVE_1`, `_2` |

Free Apify plans may cap actor results (for example 5 per run); paid plans do not.

## Feature flags and defaults

| Variable | Default | Meaning |
|---|---|---|
| `GOOGLE_ADS_ENABLED` | 0 | Run the Google Ads Transparency step inside a check |
| `GOOGLE_ADS_BUDGET_USD` | 0.50 | Hard budget for one Google sweep (competitors/google_ads.py `DEFAULT_BUDGET`) |
| `GOOGLE_ADS_MAX_ADS` | 10 | Ads requested per advertiser (competitors/google_ads.py `DEFAULT_MAX_ADS`) |
| `ADYNTEL_ENABLED` | 0 (this `.env` currently sets 1) | Adyntel TikTok boosted-ad lookup (credit-metered) |
| `ADYNTEL_MAX_CREDITS_PER_CHECK` | — | Credit cap for Adyntel per check |
| `TIKTOK_ADS_ENABLED` | 0 | Allow SilentFlow at all |
| `TIKTOK_ADS_IN_CHECK` | 0 | Let a progress check launch SilentFlow (P18) |
| `TIKTOK_ADS_SWEEP_BUDGET_USD` | — | SilentFlow budget per sweep |
| `COMPETITOR_POSTS_PER_ACCOUNT` | 30 | Hard cap on posts per account (backend + UI) |
| `DAILY_BUDGET_USD` | — | Daily video-analysis budget guard |
| `POST_REFRESH_MAX_USD` / `POST_REFRESH_MAX_ITEMS` | — | Guardrails for the metrics refresh |

## Known limits

- **Caption classification has been removed.**
- **Meta ad library** returns a single blank item (no ad id, no page id) when a page has no ads.
  That is “0 ads”, not a failed scrape. A stored `is_active` flag is the only source of truth for
  “active”; the `active_status` request parameter does not filter reliably.
- **TikTok ads are not available for Sri Lanka** (Creative Center covers EU/EEA/UK), hence
  `TIKTOK_ADS_ENABLED` / `TIKTOK_ADS_IN_CHECK` default off.
- **Our brands** are `competitors.is_own = true` rows. The legacy own-account guard only skips
  rows that are *not* flagged own; add brands in Settings > Our brands (max 2) and scan with
  `--only-own`.
- **Ad details** load on demand via `/api/competitors/ads/[id]`; the list only carries a slim raw.
- **Ads list size**: never select the whole `raw_json` (≈2.7 KB/row). Use `LIST_COLUMNS`.
- **Meta ads token** must be a paid-plan token; a blank item or Unauthorized means the slot is
  empty/invalid.
- **Hosted rule:** the deployed frontend only reads Supabase. Scheduled scans come
  from the Vercel cron (`0 20 * * *` UTC = 01:30 Sri Lanka), which enqueues the run
  and wakes the Fly worker; ad-hoc scans are run from a local backend as above.
