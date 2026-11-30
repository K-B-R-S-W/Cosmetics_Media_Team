"""Trends — TikTok viral-reel finder for the cosmetics shop.

Phase 1 backend only. Nothing here is started by a scheduler or a Fly wake: the
CLI in ``trends.cli`` calls these functions directly, and the frontend enqueues
through the same worker run types only after the worker has been redeployed.
"""

from trends.constants import (  # noqa: F401
    ACTOR_ID,
    COVER_PREFIX,
    DEFAULT_MIN_VIEWS,
    DEFAULT_RESULTS_CAP,
    DEFAULT_RESULTS_PER_SEED,
    DEFAULT_SPEND_CAP_USD,
    DEFAULT_WINDOW_DAYS,
    MAX_VIDEO_BYTES,
    PLAY_RESET_DAYS,
    SCAN_SCOPE_KEY,
    SHORTLIST_WINDOW_DAYS,
    VIDEO_PREFIX,
    WORKLOAD,
)
