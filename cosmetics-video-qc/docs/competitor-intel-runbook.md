# Competitor Intelligence runbook

All scans currently run **from the local backend** on the Windows machine (PowerShell, Anaconda
Python, working directory `cosmetics-video-qc/backend`, `PYTHONPATH` set to that directory).
Hosting (Vercel + Fly.io) is a later phase; nothing here assumes a deployed worker.

Never commit `backend/.env`, and never print token values.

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
| `GOOGLE_ADS_BUDGET_USD` | 2.5 | Hard budget for one Google sweep |
| `GOOGLE_ADS_MAX_ADS` | 50 | Ads requested per advertiser |
| `ADYNTEL_ENABLED` | 0 (this `.env` currently sets 1) | Adyntel TikTok boosted-ad lookup (credit-metered) |
| `ADYNTEL_MAX_CREDITS_PER_CHECK` | — | Credit cap for Adyntel per check |
| `TIKTOK_ADS_ENABLED` | 0 | Allow SilentFlow at all |
| `TIKTOK_ADS_IN_CHECK` | 0 | Let a progress check launch SilentFlow (P18) |
| `TIKTOK_ADS_SWEEP_BUDGET_USD` | — | SilentFlow budget per sweep |
| `COMPETITOR_POSTS_PER_ACCOUNT` | 30 | Hard cap on posts per account (backend + UI) |
| `GEMINI_MODEL_CLASSIFY` | `gemini-3.7-flash` | Caption classifier only (video stages untouched) |
| `GEMINI_CLASSIFIER_TIMEOUT_MS` | 20000 | Per-call classifier ceiling (set a number, not blank) |
| `DAILY_BUDGET_USD` | — | Daily video-analysis budget guard |
| `POST_REFRESH_MAX_USD` / `POST_REFRESH_MAX_ITEMS` | — | Guardrails for the metrics refresh |

## Known limits

- **Caption classification needs Gemini credits.** When the project returns 402/429
  RESOURCE_EXHAUSTED the classifier raises `QuotaExhausted`, batches stop, and posts are saved
  with `content_type = NULL` (shown as “Unclassified”). Nothing is mislabelled “other”.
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
- **Local-only rule:** scans, checks, refreshes and Google sweeps run from the local backend.
  The deployed frontend only reads Supabase. Do not trigger scans from Vercel until a Fly worker
  exists.
