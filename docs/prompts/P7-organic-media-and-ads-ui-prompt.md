# P7 ORGANIC MEDIA + ADS UI: agent prompt

Paste everything below the line into the coding agent. Run P5.1 first (my screenshots still show "ACTIVE", "Started" and "Running 4 days" on TikTok ads, so P5.1 does not look applied).

---

P7 (organic feed media previews, Facebook reels fix, YouTube organic, per-competitor ad slider, TikTok popup cleanup). Continue on branch p5-tiktok-ads (tell me if it is unmerged or the tree is dirty). Follow rules 13, 14 and 15 (Playwright for every UI change, screenshots at 1440x900, 1024x768 and 390x844, opened and described). Before writing code, list every file you will change and why. Never print key values. Do NOT edit any real .env or .env.local. Do not touch eval/, scheduler.py, Face++, ad ids or fingerprints. No existing rows are deleted. All schema changes are additive and idempotent. Do not start any other phase. Live scraping: total cap 0.60 USD for this prompt, checked before each run.

WHAT I SEE (my screenshots)
1. Organic Feed cards have NO media at all (no thumbnail). Many TikTok posts carry the grey tag "Other": those are photo posts with swipeable images (for example Real Cosmetics, 22 Oct 2023). "Other" is not a media type: it looks like the default product category shown when classification is skipped (GEMINI_API_KEY_VIDEO is empty).
2. Facebook cards show "No caption provided" and only a view count. The real reel (Janet, "Happy Deepavali!!!", 43 likes) has a caption, likes and a video; none of it is stored or shown. The normaliser reads text/likes keys that the Reels actor does not use.
3. Ad Intelligence: when I choose "All Ad Networks" I cannot browse the other ads of the same competitor (no slider, no way to scroll through them).
4. TikTok ad popup: the thumbnail strip shows a broken second image and the main area says "Preview expired - open in Ad Library". I do not want that state for TikTok ads.
5. I asked whether TikTok spend can be estimated. It cannot (TikTok publishes only a relative budget band, no amounts for Sri Lanka). Do NOT invent money figures anywhere.

STEP 0. READ-ONLY AUDIT AND RAW SAMPLES (print before changing anything)
a. competitor_posts columns today (no thumbnail or media columns exist). What decides the grey tag next to the platform chip on organic cards (content_type vs product_category), and what it shows when classification is skipped.
b. Take ONE raw item per source and print its KEYS and the values of media/caption/stat fields (no secrets): a TikTok photo/slideshow post (Real Cosmetics, posted 22 Oct 2023, "CeraVe Acne Control Cleanser" caption), a TikTok video post, a Facebook reel (Janet or hibeauty.lk, via the existing Facebook reels actor), an Instagram carousel and an Instagram reel (hibeauty.lk), and one YouTube channel video and Short if a YouTube channel link exists in settings (if none exists, run streamers/youtube-scraper once on ONE public channel just to print keys, writing nothing to the database). Cap 0.25 USD. Save samples to the git-ignored backend/data/scratch/ folder. Use these REAL key names for everything below; do not guess names from the old code.
c. Confirm whether P5.1 is applied (TikTok cards still say ACTIVE and "Started ... Running N days"). If it is not applied, tell me and STOP: I will run P5.1 first.
d. Reproduce item 3 with Playwright: one competitor with 20+ ads, filter "All Ad Networks". Report whether the page does not scroll, the rows are cut, or there is simply no slider.

STEP 1. STORE MEDIA FOR POSTS (backend, additive)
- New nullable columns on competitor_posts (idempotent migration): thumbnail_url TEXT, media_urls JSONB (ordered image URLs for photo posts and carousels), media_type TEXT (video, reel, short, photo, carousel, stream), preview_cache_key TEXT / preview_cache_url TEXT (same pattern as ads in competitors/preview_cache.py).
- Normalisers (Instagram, TikTok, Facebook, YouTube) fill them from the REAL payload keys found in step 0: cover/thumbnail, all slide images for TikTok photo posts and Instagram carousels, the post type, duration, caption, hashtags, views, likes, comments, shares, saves. TikTok slideshows/photo posts become media_type photo/carousel, not reel. YouTube Shorts become short.
- Facebook: fix caption, likes, comments, shares, views and thumbnail from the real reel payload. "No caption provided" must only appear when the post truly has none.
- Cache the thumbnail (and the first image of a photo post) with the existing preview cache at capture time (CDN links expire quickly; small images only, cap about 400 KB, skip silently on failure). Do not download videos.
- Existing rows: when a scan sees a post whose URL already exists, fill ONLY its empty new columns (and empty caption/likes/comments/shares) and never overwrite non-empty values. Add `python -m db.backfill_post_media --apply` (dry-run by default) that does the same for a limited re-scan of the latest posts per competitor, with a spend cap; tell me the cost estimate before running it. Unit tests with the real-shaped payloads from step 0 for every platform, including missing and -1 counts.

STEP 2. ORGANIC FEED UI
- Card: a media tile at the top (reserved aspect ratio, no layout shift). Video, reel, short, stream: thumbnail with a play badge and duration. Photo and carousel: the first image with an "n photos" badge and left/right arrows plus swipe/keyboard to move through the images inside the card. If a thumbnail is missing or fails to load show a designed placeholder tile (icon + media type), never an empty box and never the words "Preview expired".
- Type chip: show the media type (Reel, Video, Short, Photo, Carousel, Stream). Show the category chip ("Product", etc.) ONLY when a real classification exists; never show "Other" as a default.
- Clicking the media tile or a "Details" button opens a post popup built like the ad popup from P4.2 (header with brand + platform + media type + posted date, media with the same carousel, stat tiles for views/likes/comments/shares/saves with only the values that exist, caption with Copy and Show more, hashtags with # and spaces, "Open on <platform>", Previous/Next within the same competitor, Esc and overlay close, focus trap, Sinhala rendering). Do not duplicate the ad popup code: extract shared pieces.
- Facebook reels: show thumbnail, caption, likes, comments, shares and views when stored, hide the ones that are unknown.
- Keep the P6 fixes (counts, dates, hashtags, tabs with counts, scan summary).

STEP 3. AD INTELLIGENCE: SEE ALL ADS OF A COMPETITOR
- For each competitor group render the ads in a horizontal slider rail (scroll-snap, previous/next arrow buttons, keyboard arrows, touch swipe, a small "3 / 12" position indicator, a "Show all" toggle that switches that competitor to the current wrapped grid and back). Works for every filter including "All Ad Networks" and at 390px. The page's vertical scrolling must keep working. Keep the existing card design and counts. Playwright with a competitor that has 25 ads (fixtures) and one with 1 ad.

STEP 4. TIKTOK AD POPUP AND CARD CLEANUP
- TikTok ads never show "Preview expired - open in Ad Library". Build the gallery only from images that really load: drop failed thumbnails from the strip (onError), dedupe identical images (the cover and the cached copy are the same picture), and hide the strip when only one image is left. If the video cannot play, show the cover with a play badge that opens the TikTok page; if there is no cover at all, show the designed placeholder tile (icon + "Video ad") without any "expired" wording.
- The "Ad Library" link on TikTok cards must open the TikTok Creative Center page for that ad (https://ads.tiktok.com/business/creativecenter/topads/<ad id>?period=180 for top ads; the TikTok post URL for Spark/boosted posts). Meta cards keep the Meta Ad Library link.
- Budget tier: label the band exactly "Budget tier: Medium" (or High, Low). No tooltip, no note, no explanation text next to it. No money estimate anywhere.

STEP 5. YOUTUBE ORGANIC (use what is already wired)
Keep streamers/youtube-scraper (Apify-maintained, about 92K users, rating about 4.9, about 2.40 USD per 1,000 videos, reads the Videos, Shorts and Streams tabs of a channel). Do not swap vendors. Verify the existing path end to end with fixtures: a competitor with a youtube row produces posts with media_type video/short/stream, thumbnail (the i.ytimg.com thumbnail), views, likes, comments, duration and the right title/caption; YouTube cards and popup use the same media tile (play badge). The token is read from APIFY_API_TOKEN_YOUTUBE_1 (or _2 / APIFY_API_TOKEN_YOUTUBE): check by NAME only whether it is set and tell me. If it is not set or no competitor has a YouTube link yet, test with fixtures only and say so. The empty YouTube tab explanation from P6 must say which of the two is missing.

STEP 6. TESTS AND ONE LIVE VERIFICATION
Playwright with fixtures built from the real payload shapes: TikTok photo carousel, TikTok video, Facebook reel with caption and likes, Facebook reel without caption, Instagram carousel and reel, YouTube video and Short, a missing thumbnail, a thumbnail that fails to load, a competitor with 25 ads, a TikTok ad with one broken cover. Assert: no "Other" chip without classification, no "Preview expired" text for TikTok ads, no empty media box, no "-1", no garbled text, no console errors; screenshots at three viewports, opened and described. After all tests are green, ONE live scan for Facebook and TikTok for at most 4 competitors that have posts (cap 0.35 USD) to confirm captions, likes and thumbnails now arrive; print the table.

FINISH
Rule 13 checks once (ruff, backend suite, frontend unit tests, `npm run check`, `npm run e2e`, run_golden --dry-run). One commit per step, committed by name, one progress-log line. Final report max 30 lines: the step 0 raw-key findings and the cause of the Facebook gap, the answer to the "All Ad Networks" reproduction, what was fixed, screenshots list, test counts, spend, and what you could not do. STOP after the report.
