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
