# P6 ORGANIC FEED & TRENDS FIX: agent prompt

Paste everything below the line into the coding agent.

---

P6 ORGANIC FEED & TRENDS FIX (all platforms, garbled text, "-1", dates, honest status). Continue on branch p5-tiktok-ads (tell me if it is unmerged or the tree is dirty). Follow rules 13, 14 and 15 (Playwright for every UI change, screenshots at 1440x900, 1024x768 and 390x844, opened and described). Before writing code, list every file you will change and why. Never print key values. Do NOT edit any real .env or .env.local. Do not touch eval/, Face++, the Ad Intelligence tab behaviour (it stays exactly as it is), ad ids or fingerprints. No existing rows are deleted or rewritten. Every change is additive with safe fallbacks. Do not start any other phase. Do not edit scheduler.py.

WHAT I SEE ON THE ORGANIC FEED & TRENDS TAB (my screenshots)
1. Only 10 tracked posts, all Instagram, all hibeauty.lk. The other 15 competitors have none, and the TikTok, YouTube and Facebook tabs are empty or limited. The code can scrape Instagram, TikTok, YouTube and Facebook (apify_client.py), and the competitors table has 16 Instagram, 16 TikTok and 15 Facebook rows, so something is not running or failing silently.
2. Garbled text: the short-video badge shows "âš¡ SHORT" instead of the lightning-bolt emoji SHORT. It is in the source of competitors/page.jsx (around line 470). The P4.2 mojibake test did not catch it because its patterns only cover "â€", "Â·", "â†", "Ã" and "ï¿½", not "âš" and other emoji-mojibake.
3. I saw a "-1" on a count. Instagram returns -1 for hidden like counts and for disabled comments, the backend passes likesCount through, and formatNumber does `Number(val) || 0`, which keeps -1 and prints "-1". A missing count also prints "0", which is wrong (unknown is not zero).
4. Dates show raw ISO text such as "2026-10-04T18:29:32+00:00"; "Last sync" shows "2026-11-05 19:49:12" with no timezone.
5. Hashtags show run together ("skincaremicroneedlingprp") instead of "#skincare #microneedling #prp".
6. The panel says "Scheduled: Nightly at 03:00 UTC" but scheduler.py is weekly (COMPETITOR_SCHEDULE_WEEKDAY default sunday, HOUR 3) and nothing proves a scheduler process is running.
7. Instagram and Facebook posts are normalised with the raw account string instead of the competitor name (TikTok and YouTube were fixed in P5), so the card title shows a handle or URL instead of the brand for every competitor whose handle differs from its name.

STEP 0. READ-ONLY DIAGNOSIS (print before changing anything)
a. From competitor_posts and scraper_runs: per competitor and per platform, number of posts, newest posted_at, the last scraper_runs row (time, status, error text, items). Print a table of 16 competitors x 4 platforms with the posts count and last run status. Say plainly why only hibeauty.lk Instagram has posts (never ran, failed, skipped, handle problem, provider error, the 25-post limit, the date filter).
b. What "Scan Trends Now" (the check/scan route) actually does: which platforms, which competitors, in which order, what it reports back to the page, and where errors go. Is it the same code path as ingest_all_active_competitors()?
c. What the Last sync and Tracked posts numbers are computed from, and whether any scheduler process is running or configured to run (docker-compose, systemd, cron, Procfile, run scripts in the repo). Report only what the repo shows.
d. Whether competitor rows exist for YouTube (there is no YouTube field in the settings export) and which Facebook rows have a usable page URL.

STEP 1. CAPTURE FIXES (backend, small and tested)
a. Attribute Instagram and Facebook posts to the competitor name like TikTok and YouTube already are (label = competitor_name, falling back to the account only when no name). Existing stored rows are NOT rewritten: in the posts API/display layer map any stored competitor_name that equals a known handle, handle URL or profile URL of a competitor to that competitor's name, so old and new rows group under one brand.
b. Counts: in the Instagram, Facebook, TikTok and YouTube normalisers store NULL (not -1, not 0) when a count is negative or missing. Old rows with -1 are handled at read time (below). Unit tests with -1, null, 0 and real numbers for each platform.
c. If step 0 shows a real failure (a wrong actor input, a provider change, a skipped platform, an error swallowed in the loop), fix the root cause. If it needs a new vendor or a paid plan, STOP after the diagnosis and tell me the options and costs.
d. YouTube: add an optional "YouTube" link per competitor on the settings page, saved as a new platform row 'youtube' like the other platforms (additive, empty by default, validated as a youtube.com URL or @handle, included in export and in both import shapes). The capture path for YouTube already exists; wire the new rows into ingest_all_active_competitors without breaking the existing platforms.
e. Per-platform result after a scan: the scan/check endpoint returns, per competitor and platform, posts added, posts skipped and the error text, so the page can show exactly what happened.

STEP 2. UI FIXES (Organic Feed & Trends tab only)
a. Replace the garbled badge with the real emoji written as a Unicode escape in the source ("\u26A1 SHORT") so it can never be garbled again. Extend the mojibake guard test to catch emoji and symbol mojibake patterns too (for example "âš", "âœ", "ðŸ", "â€", "Â", "Ã" followed by Latin-1 supplement characters) over frontend/src, backend templates and exported strings, and make it run in `npm run check`. Fix every other occurrence it finds. Also check that captions stored in the database are not garbled; if some are, report which rows and how they got that way.
b. Counts: negative or missing values are never printed. Show "-" in grey only when it helps layout, otherwise hide the stat; never "-1" and never "0" for unknown. Real zero stays "0". Apply to views, likes and comments on every platform card.
c. Dates: show "4 Oct 2026" (en-GB style) with the full timestamp in a tooltip. Last sync: "5 Nov 2026, 19:49 (Sri Lanka time)"; use Asia/Colombo explicitly.
d. Hashtags: show "#skincare #microneedling #prp" (with the hash and spaces); never run together.
e. The schedule text must be true: have the API return the real schedule from the same env settings the scheduler uses (weekday and hour) and print "Scheduled weekly: Sundays 03:00" accordingly. If the last successful sync is older than 8 days, show a clear amber note "No sync for N days: the scheduler may not be running" instead of pretending it is scheduled. Never claim "Nightly" unless the config says so.
f. Platform tabs: show a count on each tab (Instagram 10, TikTok 5, YouTube 0, Facebook 0). An empty tab explains why from the per-platform scan results ("No Facebook pages scanned yet", "Scan failed: <short reason>", "Scanned, no posts"), and the Scan Trends Now button shows a per-platform result summary after it finishes (posts added, errors).
g. Add a competitor filter dropdown to this tab only if it is a small change using the existing picker component (one shared picker, deduplicated by brand name). Skip it and say so if it is not small.
h. All other behaviour, the card design and the P4.2 design tokens stay as they are.

STEP 3. TESTS
Playwright with fixtures for all four platforms: posts with hidden likes (-1), null views, real zero, long Sinhala captions, hashtag lists, a post stored under a handle name (must show the brand), an empty YouTube tab, a failed Facebook scan, a stale last-sync note, the schedule text, the per-platform scan summary, mobile layout. Screenshots at three viewports, opened and described. Assert: no "-1", no "undefined", no garbled sequences in the rendered page text, correct date format, hashtags with "#", no console errors. Unit tests for the normalisers, the read-time handle-to-brand mapping, the count rules, the date/timezone formatting and the schedule text.

STEP 4. ONE LIVE SCAN (cap 1.50 USD; stop and tell me if the next run would exceed it)
After all tests are green, run one real scan for all competitors and platforms (25 posts per account as configured, or lower if the cap requires, saying so). Print a table of 16 competitors x 4 platforms: posts added and any error, plus the total spend. Report which competitors still return nothing and the likely reason (private account, no posts, wrong handle, provider issue). Do not store results from any other run.

FINISH
Rule 13 checks once (ruff, backend suite, frontend unit tests, `npm run check`, `npm run e2e`, run_golden --dry-run). One commit per step, committed by name, one progress-log line. Final report max 30 lines: the step 0 table and the root cause of the 10-post problem, what was fixed, the screenshot list, test counts, spend, and what you could not do. STOP after the report.
