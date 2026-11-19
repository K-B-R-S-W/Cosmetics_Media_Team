# Media Team (Cosmetics.lk competitor intelligence) STATUS

Last updated: 2026-11-09. Written from the chat history, not from a fresh check of the repo. Where something is unconfirmed it says so.

## Rules the coding agent must follow (every prompt)
- Rule 13: run the full gate once at the end (ruff, backend suite, frontend unit tests, `npm run check`, `npm run e2e`, `run_golden --dry-run`).
- Rule 14: as defined in IMPLEMENTATION_PLAN.md section 0.
- Rule 15 (new): ANY UI change needs a Playwright test written or updated and run green, with screenshots at 1440x900, 1024x768 and 390x844 that the agent opens and describes. Recorded in IMPLEMENTATION_PLAN.md section 0 and memory-bank/agent-rules.md. No auth bypass is allowed for tests (a local fake auth provider is used).
- Never print key values. Never edit real .env / .env.local. Do not touch eval/, scheduler.py, Face++, ad ids or fingerprints.

## Branches and merge state
- `p4-1-ads` is UNMERGED (87+ commits ahead of main at the P5 report).
- `p5-tiktok-ads` was cut from `p4-1-ads`. Also unmerged.
- TODO: look through the Ad Intelligence and Organic screenshots yourself, then merge both into main.

## What is done
- P4.1 (hotfix, lint gate, render tests, sidebar email removed, AI verdict payload cut 112,597 to 6,422 chars).
- P4.2 (Ad Intelligence UI): mojibake fix in the ads tab, video ads show poster/placeholder, ONE shared "Competitors" picker (the right-hand dropdown failed because /api/competitors/check returns one row per platform, 16 rows for 14 brands), new Ad Details popup, Playwright suite (41 tests at the time), preview-image cache (`competitors/preview_cache.py`).
- T1 tests (TikTok sources): SilentFlow found Janet and Spa Ceylon; Adyntel found Blushme (5 Spark-boosted posts). Neither is complete.
- P5: separate `website_domain` field (profile_url keeps meaning "platform link"), domains seeded for all 16 competitors, TikTok organic root cause found (wrong handles on 2 legacy rows, empty captions, posts attributed to the account URL), TikTok ads stored under their competitor (sources tiktok_creative_center and tiktok_spark, migration 019), strict matching (landing domain, handle, @mention), Adyntel adapter with a credit cap.
- P5.1 (TikTok ad details in popup and cards): prompt written. NOT CONFIRMED that it was run. Check the progress log.
- P5.2 (automatic per-competitor TikTok keyword search) is done: chosen input is keyword + country Sri Lanka, 180 days first then 30, one batched run per competitor, spent $0.115 live. Result: found Janet's 3 ads (including the one seen by hand). Spa Ceylon and 8 other brands returned nothing by keyword. The wide ranked sweep (`TIKTOK_ADS_WIDE_SWEEP=1`) still finds Spa Ceylon.

## Decisions made
- Ad Intelligence & Creative Library stays AS IS for now (user decision, Nov 9).
- TikTok ads are shown as "partial": TikTok publishes no ad list for Sri Lanka; sources are SilentFlow (Creative Center ranked ads) and Adyntel (boosted posts). Only ads that match a competitor are stored; everything else is discarded.
- "Nautral Cosmeitcs" rename was SKIPPED (3 competitor rows and 1 stored report use the name as a key).

## Open items (in suggested order)
1. P6 Organic Feed & Trends fix: prompt in P6-organic-feed-fix-prompt.md (all four platforms, "âš¡" garbled badge, "-1" counts, raw ISO dates, run-together hashtags, wrong "Nightly" schedule text, only 10 posts all hibeauty.lk Instagram).
2. Merge `p4-1-ads` and `p5-tiktok-ads`, then run `python -m db.backfill_preview_cache --apply` on the REAL bucket (it was only unit-tested). Cached previews follow the bucket's 14-day lifecycle: exempt the previews folder if you want them to last.
3. Scheduling: scheduler.py is weekly (Sunday 03:00 by default via COMPETITOR_SCHEDULE_WEEKDAY/HOUR) and nothing in the repo proves a scheduler process is running. TikTok jobs need a cron or timer running `python -m competitors.tiktok_ads --sweep` (about $0.12 per weekly keyword run, about $0.57 for a wide sweep) and optionally `python -m competitors.adyntel_tiktok --run`. DECISION NEEDED: where does the backend run after leaving EC2?
4. Adyntel: ADYNTEL_ENABLED=1 is set in .env, so a check can spend up to the credit cap (default 20). About 20 of the 50 free credits were left after tests. Decide whether to top up or set it to 0.
5. TikTok: TIKTOK_ADS_ENABLED must be "1" for Check progress to run TikTok. Optional probe: build a Creative Center search URL for each competitor and pass it to the SilentFlow actor (unproven; test on Janet, Spa Ceylon, Blushme; cap about $0.30). Optional later: a "paste a TikTok ad link" box.
6. Confirm Watsans domain (`watsans.lk` vs `watsans.com`) and fill search_keywords for competitors that still return nothing.
7. Sidebar is 256px wide at 390px width (pre-existing, out of scope so far).

## Environment variable NAMES (values live only in .env)
APIFY_API_TOKEN_TIKTOK_ADS_1, ADYNTEL_API_KEY, ADYNTEL_EMAIL, ADYNTEL_ENABLED, ADYNTEL_MAX_CREDITS_PER_CHECK, TIKTOK_ADS_ENABLED, TIKTOK_ADS_SWEEP_BUDGET_USD, TIKTOK_ADS_WIDE_SWEEP, COMPETITOR_SCHEDULE_WEEKDAY, COMPETITOR_SCHEDULE_HOUR, COMPETITOR_POSTS_PER_ACCOUNT, E2E_EMAIL, E2E_PASSWORD (test user), GEMINI_API_KEY_VIDEO (empty, so caption classification is skipped).

## Known limits
- No source gives ALL TikTok ads of a Sri Lankan brand. Creative Center shows ranked "top ads" only. Budget level and CTR rank are relative, not amounts. No spend, reach or audience for TikTok in Sri Lanka.
- SilentFlow's keyword search is not the same as TikTok's website search (it falls back to a generic ~300-ad list when nothing matches). Janet's "Glow Booster Facial Kit" ad seen by hand was not returned.
- Meta ads: no spend, reach or impressions for Sri Lanka. Image links from Meta expire.
- Ads reporting model: Gemini gemini-3.7-flash (GEMINI_API_KEY_ADS falls back to GEMINI_API_KEY_VIDEO).

## Prompt files (in the chat outputs)
P4.2-ads-ui-fixes-prompt.md, T1-tiktok-sources-test-prompt.md, P5-tiktok-competitor-ads-prompt.md, P5.1-tiktok-ad-details-prompt.md, P5.2-tiktok-auto-search-prompt.md, P6-organic-feed-fix-prompt.md. Put them into the repo (for example docs/prompts/) so they are not lost.

## TikTok "Budget level" (Low / Medium / High)
A relative spend band TikTok's Creative Center puts on an ad compared with other ads. It is not an amount of money and TikTok does not publish the thresholds. Treat High as "in the bigger spend group", nothing more precise.

## UPDATE (2026-11-09, later): P6 result and next prompts
- P6 done and gated (backend 745 passed, frontend 195, e2e 60). Root cause of the 10-post feed: the batch ingest had never run (no scheduler process, "Scan Trends Now" only queued a row). Also fixed: Facebook token name alias and Reels URL key, brand attribution, counts, dates, hashtags, schedule text, YouTube settings field. Live scan cost 1.364 USD; now 290 posts (IG 102, TikTok 98, Facebook 90, YouTube 0).
- NOT applied yet: P5.1 (TikTok cards still show ACTIVE / Started / Running N days in screenshots). Run P5.1 before P7.
- Remaining gaps seen in screenshots: organic cards have no media/thumbnails; TikTok photo posts and Facebook reels show "Other" / "No caption provided" and no likes (Facebook reels normaliser reads the wrong keys); no slider to browse all ads of one competitor; broken second thumbnail and "Preview expired" text in the TikTok ad popup.
- Next prompts (in order): P5.1-tiktok-ad-details-prompt.md, P7-organic-media-and-ads-ui-prompt.md, P8-google-youtube-ads-prompt.md.
- YouTube: organic videos/Shorts use the already-wired streamers/youtube-scraper (token APIFY_API_TOKEN_YOUTUBE_1, none set yet; competitors have no YouTube links yet, add them in Settings). YouTube ads come from Google Ads Transparency Center via an Apify actor (probe first in P8, needs token APIFY_API_TOKEN_GOOGLE_ADS_1).
- TikTok spend: not available. Only a relative budget band; never show invented money figures.
- Still open: merge p4-1-ads and p5-tiktok-ads; preview-cache backfill on the real bucket; scheduler process (weekly Sunday 03:00 default) still not running anywhere; Adyntel credits; GEMINI_API_KEY_VIDEO empty (post classification skipped, which is why cards show "Other").
