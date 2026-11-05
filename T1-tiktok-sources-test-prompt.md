# T1 TEST PROMPT: two TikTok ad sources (SilentFlow + Adyntel)

Paste everything below the line into the coding agent. TEST ONLY. Nothing is wired into the app. This replaces T1-silentflow-tiktok-test-prompt.md.

---

T1 TEST (two TikTok ad sources for Sri Lankan competitors). Continue on branch p4-1-ads. This is a read-only probe: write NO app code, NO migrations, NO UI, and store NOTHING in the database. Do not touch eval/, scheduler.py, Face++, or any real .env / .env.local. Never print or save key values or the account email, only variable NAMES and set/empty. Never write a request body to disk (it contains the API key). Rule 15 does not apply (no UI change). Tokens/keys: APIFY_API_TOKEN_TIKTOK_ADS_1 (SilentFlow), ADYNTEL_API_KEY and ADYNTEL_EMAIL (Adyntel). If any is empty, STOP and tell me which. Raw results go only to a git-ignored scratch folder (for example backend/data/scratch/t1_tiktok/); check .gitignore covers it before writing.

STEP 0. COMPETITOR MATCH KEYS (read-only)
Read the competitors table and print for each competitor: name, website domain (bare form: company.com, no https, no www), Instagram handle, TikTok handle, Facebook page name. Also read how the Organic Feed stores competitor TikTok posts (table and column holding the video id and posted date) so Part B can cross-check against it. Print which competitors have no website domain or no TikTok handle.

PART A. SILENTFLOW (Apify actor silentflow/tiktok-creative-ads-scraper, TikTok Creative Center top ads)
A0. Open the actor page, its input schema and pricing pages. Print the exact input field names and allowed values (country, period, sortBy, industries, objective, keywords, maxItems, includeDetails, URL and ad-id inputs), price per 1,000 ads and per run, last build date, users, rating. If the schema differs from what I describe, use the real schema and say what differs. Confirm the exact value to send for Sri Lanka. Find the real industry value for Beauty & Personal Care and Skincare (id or name per the schema; do not guess; if unclear run a maxItems=5 check and read the industry field of the results). Print the estimated total cost of Part A. If it is over about $1, STOP and ask me.
A1. Country Sri Lanka, beauty industry, period 180, sortBy reach, objective all, maxItems 100, includeDetails true, no keywords.
A2. Same filters, once per competitor, keywords = [name] and a second variant [name + " skincare"], maxItems 30 (skip if the actor has no keyword input and say so).
A3. A1 again with period 7 and 30, and sortBy likes and ctr, to see how much the sets differ (union of unique ad ids).
A4. Take ONE ad id from A1 (a competitor ad if any was found) and fetch it through the single-ad URL or id input; say whether it returns more fields than list mode.
Matching (every hit must say HOW it matched; never accept a different brand): normalise (lowercase, strip spaces and punctuation, "lk", "official", "pvt", "ltd") and compare each ad to each competitor on brandName, landing-page domain vs the competitor domain, ad text containing the competitor name or handle, TikTok handle in any advertiser/author field. List near misses separately.

PART B. ADYNTEL (POST https://api.adyntel.com/tiktok, resolves a company domain to the brand's TikTok account)
B0. Read https://docs.adyntel.com/ad-libraries/tiktok and print: request fields, the meaning of is_ad, ad_source and bc_type, how the account is resolved from the domain, what 204 means, credit cost per call, pagination, rate limits, and whether the data is limited to certain regions. I have 50 free credits and no card on file: do NOT buy or upgrade anything, and stop at 40 credits used.
B1. For every competitor that has a website domain: one call WITHOUT influencer_ads (1 credit). Record: did the domain resolve to a TikTok handle, is that handle the same as the handle in our table, number of brand_ads returned on page 1, how many have is_ad true, the distribution of ad_source and bc_type, the posted_at range, region values, stats fields present, caption language (Sinhala/English), 204 or error.
B2. For the competitors that returned ads or resolved, one call WITH influencer_ads true (2 credits): count influencers, their trust_tier values, follower counts, and whether they are Sri Lankan accounts (bio, region, caption language).
B3. For the single competitor with the most ads, follow ONE continuation token to see how deep the history goes.
B4. FRESHNESS AND OVERLAP (the "does it add anything" test): for each competitor, compare the brand_ads videos with the competitor's posts already in our Organic Feed by video id. Report: how many returned ads are already in our organic posts, how many are new, and for the newest ad the gap in hours between its posted_at and now. Also report whether is_ad videos look like boosted/Spark organic posts or separate ad creatives (use the URL pattern, caption and ad_source).

REPORT (max 45 lines)
- Table A1: run, filters, ads returned, unique ads, cost.
- Table A2: competitor, SilentFlow ads matched, match methods, ad ids.
- Table A3: SilentFlow field coverage (ad id, brandName, text, likes, comments, shares, CTR, cost level, objective, industry, cover URL, video URL, landing URL, country list, dates, duration, Sinhala text) and how many ads had an empty brandName but could still be matched by landing domain or text. Do the cover and video URLs still load after the run (one HEAD request each; any expiry hint)?
- Table B1: competitor, domain resolved (Y/N), handle matches our table (Y/N), ads on page 1, is_ad true count, newest ad age, creators found.
- Table B2: Adyntel field coverage and the overlap/new numbers from B4.
- Credits used, dollars spent, and the number of runs a weekly watch would need for each source.
- VERDICT per source, one line each, using these rules and nothing else: SilentFlow is "worth wiring" only if 3 or more of the 5 named competitors matched; Adyntel is "worth wiring" only if 3 or more competitors that have a TikTok handle resolved AND returned is_ad ads that are new relative to our Organic Feed. Otherwise "keep the empty state" for that source. If both fail, say TikTok stays an empty state.
Do not wire anything either way; I decide. STOP after the report and do not start any other phase.
