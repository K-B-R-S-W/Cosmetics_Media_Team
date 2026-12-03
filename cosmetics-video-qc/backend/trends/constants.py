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

# The worker's process-level HardDeadline for ONE Trends job (worker.runner
# `run_scan_timeout`). A scan killed at this point leaves its trend_runs row
# "running" unless something closes it, so the stale-run rule below measures
# from the same number instead of repeating it.
SCAN_HARD_TIMEOUT_SEC = 120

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
# Apify now returns the FULL result set, so a 120-reel save at the old ~1.2 s per
# reel could not fit in the remaining time and the worker was SIGKILLed mid-save.
#
# This is a COOPERATIVE budget measured from SCAN START (not from saving start), so
# it leaves room for collecting. When it is reached the save stops cleanly and the
# run is closed as succeeded with the real counts plus a note; the reels that were
# not reached are simply picked up by the next scan, because saving is idempotent by
# video_id (see _persist_items / repository.update_item).
#
# 100 < 120 (SCAN_HARD_TIMEOUT_SEC) with 20 s of headroom for the final row write
# and the closing probe. SCAN_HARD_TIMEOUT_SEC is deliberately NOT raised: parallel
# saving (COVER_POOL_WORKERS) plus this budget is comfortably sufficient, and the
# 420 s orphan threshold derives from it (RUNNING_SCAN_DEAD_AFTER_SEC).
SAVING_BUDGET_SEC = 100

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
# scan inside SCAN_HARD_TIMEOUT_SEC (120 s) with room for scoring and saving.
TRENDS_POLL_INTERVAL_SEC = 3
# How long one run may stay non-terminal before the poll gives up and aborts it.
TRENDS_RUN_DEADLINE_SEC = 95
# The final dataset read (after a terminal status) gets its own short ceiling.
TRENDS_DATASET_DEADLINE_SEC = 20

# The dialog labels this an estimate; the run records Apify's real usage_total_usd.
DEFAULT_COST_PER_RESULT_USD = 0.006

# ---------------------------------------------------------------- scoring rules ---
# Matches videoSearchDateFilter=PAST_MONTH: the scan never pays for a result the
# default filter then hides. The grid keeps an adjustable 7 / 14 / 30 control.
DEFAULT_WINDOW_DAYS = 30
DEFAULT_MIN_VIEWS = 5_000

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
