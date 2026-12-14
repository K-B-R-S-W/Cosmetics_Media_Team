"""Constants shared by the Trends backend modules and mirrored by the frontend.

The scan input names and the numeric defaults are declared here once. The
frontend reads the same defaults from ``frontend/src/lib/trends/constants.js``;
a unit test on each side pins the pair, and a change to either without the other
is a test failure rather than a silent drift.
"""

from __future__ import annotations

import os

# ---------------------------------------------------------------- Apify actor ---
WORKLOAD = "trends"
ACTOR_ID = "clockworks/tiktok-scraper"

# Verified against https://apify.com/clockworks/tiktok-scraper/input-schema.
# ``/video`` restricts the search to the Videos tab; the sort and date filters are
# only valid with the Top and Video sections, which is why both are set together.
SEARCH_SECTION = "/video"
VIDEO_SEARCH_SORTING = "MOST_LIKED"
VIDEO_SEARCH_DATE_FILTER = "PAST_MONTH"
PROXY_COUNTRY_CODE = "None"
SUBTITLES_OPTION = "NEVER_DOWNLOAD_SUBTITLES"

# ---------------------------------------------------------------- scan budgets ---
DEFAULT_RESULTS_PER_SEED = 15
DEFAULT_RESULTS_CAP = 120
DEFAULT_SPEND_CAP_USD = 1.0
# Bigger pools for the two platforms whose reels carry the sound they use, so Latest Music
# finds more named songs. TikTok stays under the $1 spend cap (160 x $0.006 = $0.96);
# Instagram is about ten times cheaper per reel (240 x $0.00065 = $0.16).
TIKTOK_RESULTS_PER_SEED = 20
TIKTOK_RESULTS_CAP = 160
INSTAGRAM_RESULTS_CAP = 240

# The worker's process-level HardDeadline for ONE Trends job (worker.runner
# `run_scan_timeout`). A scan killed at this point leaves its trend_runs row
# "running" unless something closes it, so the stale-run rule below measures
# from the same number instead of repeating it.
#
# 240 s is the ONE hard ceiling. The three budgets below are derived against it
# and a normal 120-reel scan fits: collect up to 150 s, read the dataset for up
# to 20 s, score, then save until 210 s from scan start. The last 30 s are the
# explicit close-out margin (final row write + closing probe).
SCAN_HARD_TIMEOUT_SEC = 240

# A running scan that outlived that deadline by this much cannot still be
# executing, even if its queue row was never closed.
STALE_RUNNING_SCAN_GRACE_SEC = 300

# ---------------------------------------------------------------- scan progress ---
# Where each phase sits on the banner's bar. ONE mapping, mirrored by
# frontend/src/lib/trends/constants.js (a parity test pins the pair).
#
# `collecting` is the only phase with a real numerator/denominator, so it is the
# only one that moves: items/expected scaled onto 0..80 and capped, because a run
# may legitimately return fewer than the plan's cap. `starting` has no number at
# all and is rendered as an indeterminate bar.
PROGRESS_COLLECTING_CEILING = 80
PROGRESS_SCORING_PERCENT = 80
PROGRESS_SAVING_PERCENT = 90
PROGRESS_DONE_PERCENT = 100

# The item counter is refreshed at most this often; a phase change always writes.
PROGRESS_WRITE_INTERVAL_SEC = 3

# --------------------------------------------------------------- saving budget ---
# SAVING must finish before the process-level HardDeadline (SCAN_HARD_TIMEOUT_SEC).
# The previous 95/100/120 set could not fit a normal 120-reel scan: collection
# alone consumed the 95 s run deadline and the whole scan was failed, discarding
# the items already collected.
#
# This is a COOPERATIVE budget measured from SCAN START (not from saving start), so
# it leaves room for collecting. When it is reached the save stops cleanly and the
# run is closed as succeeded with the real counts plus a note; the reels that were
# not reached are simply picked up by the next scan, because saving is idempotent by
# video_id (see _persist_items / repository.update_item).
SAVING_BUDGET_SEC = 210

# The explicit close-out margin: the time between the end of the saving budget
# and the process HardDeadline. It covers the final trend_runs write and the
# pre-SIGKILL closing probe. This is the ONE derived relation in the set:
#   210 + 30 == 240.
SCAN_POST_COLLECT_MARGIN_SEC = SCAN_HARD_TIMEOUT_SEC - SAVING_BUDGET_SEC

# The bounded pool for cover download+store. Covers are network-bound (10 s
# per-cover timeout) while the DB writes stay on the calling thread, so this is the
# only place the scan parallelises. 6 keeps a 120-reel save well inside the budget
# without opening dozens of TLS connections to TikTok's CDN.
COVER_POOL_WORKERS = 6

# Saving is PIPELINED in chunks of this size: fetch a chunk's covers, write that
# chunk, report progress, then the next chunk.
#
# Chunking is what makes the two guarantees above real:
#   * the soft budget can stop the COVER phase - with 120 covers at a 10 s timeout
#     over 6 workers a slow CDN could spend ~200 s before a single row was written;
#   * progress moves from the first chunk instead of sitting at 0 for the whole
#     cover phase;
#   * a hard kill during the cover phase loses at most one chunk, not every reel.
# 12 == two full pool rounds (6 workers x 2), so a chunk keeps the pool busy.
SAVE_BATCH_SIZE = 12

# --------------------------------------------------- start + poll (Trends only) ---
# The Trends scan starts the actor run asynchronously and polls it, so the banner
# can show a real count while the actor collects. These ceilings keep the whole
# scan inside SCAN_HARD_TIMEOUT_SEC (240 s) with room for scoring and saving.
TRENDS_POLL_INTERVAL_SEC = 3
# How long one run may stay non-terminal before the poll aborts it and keeps the
# items already written. 150 s + the 20 s dataset read leaves 40 s of the 210 s
# saving budget for the save itself when collection runs to its limit.
TRENDS_RUN_DEADLINE_SEC = 150
# The final dataset read (after a terminal status, or after a deadline abort)
# gets its own short ceiling.
TRENDS_DATASET_DEADLINE_SEC = 20
# Margin maths (all from scan start):
#   collect 150 + dataset 20 = 170
#   saving budget 210          -> at least 40 s of saving remains
#   hard timeout 240 - 210     -> 30 s close-out margin
#   orphan threshold 240 + 300 = 540 s (RUNNING_SCAN_DEAD_AFTER_SEC)

# The dialog labels this an estimate; the run records Apify's real usage_total_usd.
DEFAULT_COST_PER_RESULT_USD = 0.006

# ---------------------------------------------------------------- scoring rules ---
# Matches videoSearchDateFilter=PAST_MONTH: the scan never pays for a result the
# default filter then hides. The grid keeps an adjustable 7 / 14 / 30 control.
DEFAULT_WINDOW_DAYS = 30
DEFAULT_MIN_VIEWS = 5_000

# ------------------------------------------------------- platforms and regions ---
# Mirrored by frontend/src/lib/trends/constants.js (parity test). TikTok and
# Instagram/Facebook run through Apify actors, YouTube through its Data API.
PLATFORMS = ("tiktok", "youtube", "instagram", "facebook")
SCANNABLE_PLATFORMS = ("tiktok", "youtube", "instagram", "facebook")
DEFAULT_PLATFORM = "tiktok"
REGIONS = ("global", "lk", "both")
DEFAULT_REGION = "global"
# trend_items.region_tag values
REGION_TAG_LK = "lk"
REGION_TAG_GLOBAL = "global"
COUNTRY_LK = "LK"

# Seed kinds. (term, kind) is unique in the database, so a platform's seeds are told
# apart by kind.
SEED_KIND_TIKTOK_SEARCH = "search"
SEED_KIND_YOUTUBE_SEARCH = "youtube_search"
SEED_KIND_YOUTUBE_CHART = "youtube_chart"
SEED_KIND_INSTAGRAM_SEARCH = "instagram_search"
SEED_KIND_FACEBOOK_SEARCH = "facebook_search"
SEED_KINDS_BY_PLATFORM = {
    "tiktok": (SEED_KIND_TIKTOK_SEARCH,),
    "youtube": (SEED_KIND_YOUTUBE_SEARCH, SEED_KIND_YOUTUBE_CHART),
    "instagram": (SEED_KIND_INSTAGRAM_SEARCH,),
    "facebook": (SEED_KIND_FACEBOOK_SEARCH,),
}

# Non-TikTok video ids are stored as "<platform>:<id>" so the single unique
# video_id index can never clash across platforms.
VIDEO_ID_SEPARATOR = ":"

# ------------------------------------------------------------------ YouTube ---
# Official YouTube Data API v3. No Apify spend; the cost is API quota (10,000 free
# units a day, shared with the competitor channel-stat calls).
YOUTUBE_SEARCH_QUOTA_UNITS = 100  # search.list
YOUTUBE_LIST_QUOTA_UNITS = 1  # videos.list / channels.list
# One scan stops asking for more once it has used this much, and keeps what it has.
YOUTUBE_SCAN_QUOTA_CAP = 1500
YOUTUBE_MAX_RESULTS = 50
# A Short can be up to 3 minutes; the API has no Shorts flag, so duration decides.
YOUTUBE_SHORTS_MAX_SEC = 180
YOUTUBE_REQUEST_TIMEOUT_SEC = 15

# ------------------------------------------------------- Instagram + Facebook ---
# Both run through Apify, on the same ``trends`` token pool as TikTok.
#
# Instagram: deepmine/instagram-reels-search. It only answers SINGLE-word keywords
# (a hashtag-like word such as "skincare"; multi-word queries and its own date/plays
# filters returned nothing in testing), so age and plays are filtered here instead.
# Facebook: apify/facebook-search-scraper in reels mode. It gives reactions, shares
# and comments but NO view count, and its results are not date-sorted, so Facebook
# reels are ranked on engagement and use a longer window.
INSTAGRAM_ACTOR_ID = "deepmine/instagram-reels-search"
FACEBOOK_ACTOR_ID = "apify/facebook-search-scraper"
INSTAGRAM_RESULTS_PER_SEED = 40
FACEBOOK_RESULTS_PER_SEED = 10
# Dollars per result, used only for the estimate shown before a scan and the cap.
INSTAGRAM_COST_PER_RESULT_USD = 0.00065
FACEBOOK_COST_PER_RESULT_USD = 0.006
# Facebook search is evergreen, not "this month": keep reels up to a year old.
FACEBOOK_WINDOW_DAYS = 365
# A reel with no view count (Facebook always, Instagram when plays are hidden) must
# show this much engagement (likes + comments + shares) to be kept.
MIN_ENGAGEMENT = 300

# ------------------------------------------------------------ relevance + score ---
# Reels scoring below this are FLAGGED low-relevance (hidden behind a toggle in the
# grid), never dropped. None means "not scored" (old rows) and is never low.
LOW_RELEVANCE_THRESHOLD = 0.25

# trend_score = relevance x (W_VELOCITY*velocity + W_SIZE*size + W_RECENCY*recency
#                            + W_REACH*reach), every term 0..1. When velocity is
# unknown its weight moves to size and recency in equal halves. Mirrored by
# frontend/src/lib/trends/constants.js (parity test).
TREND_WEIGHT_VELOCITY = 0.40
TREND_WEIGHT_SIZE = 0.25
TREND_WEIGHT_RECENCY = 0.20
TREND_WEIGHT_REACH = 0.15
# Normalisation anchors: a reel with this many views (size), views gained since the
# previous scan (velocity) or this reach multiple scores a full 1.0.
TREND_SIZE_FULL_VIEWS = 10_000_000
TREND_VELOCITY_FULL_VIEWS = 1_000_000
TREND_REACH_FULL_MULTIPLE = 99
# Size for a reel with no view count: engagement (likes + comments + shares) at which
# it scores a full 1.0. A stand-in anchor, never shown as "views".
TREND_ENGAGEMENT_FULL = 200_000

# ---------------------------------------------------------------- object keys ---
COVER_PREFIX = "trends/covers/"
VIDEO_PREFIX = "trends/videos/"

# The worker refuses anything over this size; the actor's file is discarded after
# the copy is stored.
MAX_VIDEO_BYTES = 100 * 1024 * 1024

# ---------------------------------------------------------------- retention ---
SHORTLIST_WINDOW_DAYS = 30
PLAY_RESET_DAYS = 30
HARD_CAP_DAYS = 60

# --------------------------------------------------------------------- music ---
# Latest Music: the YouTube Music chart (category 10) for two regions, plus sounds the
# scanned reels use, each matched once to a playable YouTube video. View-only: the
# app lists and embeds songs, it never downloads or extracts audio.
MUSIC_RUN_TYPE = "trends_music"
MUSIC_SCOPE_KEY = f"{MUSIC_RUN_TYPE}:youtube:all"
MUSIC_CATEGORY_ID = "10"  # YouTube "Music"
MUSIC_SOURCE_CHART = "chart"
MUSIC_SOURCE_SOUND = "sound"
MUSIC_SOURCES = (MUSIC_SOURCE_CHART, MUSIC_SOURCE_SOUND)
# region key -> YouTube regionCode. "Global" is the US list in the API, so it is "usa".
MUSIC_REGIONS = {"lk": "LK", "us": "US"}
# The official YouTube chart is not shown in the app (the team wants sounds from the reels
# they scan, not a copy of the public chart), so the job skips it and saves the quota.
MUSIC_INCLUDE_CHART = False
MUSIC_RESULTS_PER_REGION = 25
# search.list costs 100 units, so each run matches at most this many NEW sounds; the
# match cache means a sound is never searched twice.
MUSIC_MAX_SOUND_SEARCHES = 10
# Sounds from scanned reels: the best reels' sounds, ranked by the reel's views. Sounds
# almost never repeat across niche scans (48 reels gave 47 sounds), so there is no
# "used by at least N reels" rule.
MUSIC_MAX_REEL_SOUNDS = 40
# Only songs from reels at least this relevant to the shop are listed (0..1, the same
# relevance score the Latest Trends grid uses). Off-topic viral reels are not our sounds.
MUSIC_MIN_RELEVANCE = 0.5
# A clip is at most this long (seconds); reels use short sounds.
MUSIC_MAX_CLIP_SEC = 60
# How the team plans to use a sound (set on the shortlist).
MUSIC_SOUND_TYPES = ("background", "start", "end")
# Latest Music refreshes itself when its data is older than this (hours).
MUSIC_STALE_HOURS = 12
# Per-run ceiling: 2 chart lists + 10 searches (+ their detail lookups) with headroom.
MUSIC_QUOTA_CAP = 1300
MUSIC_STATUS_NEW = "new"
MUSIC_STATUS_SHORTLISTED = "shortlisted"


# ---------------------------------------------------------------- run scope ---
# A second manual scan while one is queued/running is refused. The video-save job
# uses one scope key per video instead (see repository.video_scope_key).
SCAN_SCOPE_KEY = f"{WORKLOAD}_scan:tiktok:all"


def cost_per_result_usd() -> float:
    """The estimate shown in the confirm dialog; overridable, never authoritative."""
    raw = os.getenv("TRENDS_COST_PER_RESULT_USD")
    if raw is None or str(raw).strip() == "":
        return DEFAULT_COST_PER_RESULT_USD
    try:
        value = float(raw)
    except (TypeError, ValueError):
        return DEFAULT_COST_PER_RESULT_USD
    return value if value > 0 else DEFAULT_COST_PER_RESULT_USD


def default_seeds() -> list[str]:
    """The eight active search queries. Hashtags are deliberately not seeded."""
    return [
        "beauty advisor skit",
        "makeup counter skit",
        "retail worker skit beauty",
        "funnyretail",
        "retailtiktok beauty",
        "memecut skincare",
        "skincare meme",
        "cosmetics shop funny",
    ]
