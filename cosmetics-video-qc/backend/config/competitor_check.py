"""Competitor progress-check constants (P4.1 A2).

A constant, not an environment variable: the cooldown is a product rule, not
deployment configuration.
"""

import os

from config.env_numbers import env_float

# Refuse a new check for a competitor that was checked within this window unless the
# caller passes force=true.
CHECK_COOLDOWN_MINUTES = 60
# A queued row that was never claimed within this window is ignored by the cooldown;
# it cannot block a retry forever after a failed worker launch.
CHECK_STALE_QUEUE_MINUTES = 10
# The database CHECK constraint (migration_021) allows exactly these two kinds.
# brand_check is the default for every real progress check; post_refresh is local-only.
CHECK_RUN_KIND = "brand_check"
POST_REFRESH_KIND = "post_refresh"
# Captures run this many competitors at a time (a platform failure never aborts the rest).
MAX_PARALLEL_CAPTURES = 3
# The frontend may not poll faster than this.
STATUS_POLL_SECONDS = 3

# How many of a competitor's newest ads one check keeps, per competitor, chosen at
# click time (P4.1 A2 follow-up). 2 is the default because it is enough to see change
# and cheap to run; 30 is the hard cap (the Meta actor is asked for max(30, N) items).
DEFAULT_ADS_PER_COMPETITOR = 2
MIN_ADS_PER_COMPETITOR = 1
MAX_ADS_PER_COMPETITOR = 30
# The Meta actor cannot sort by recency (only impressions/relevancy), so it is always
# asked for at least this many and the newest are picked by start date. 10 was too few:
# a brand with more than 10 active ads could miss its newest ones. Mirrored in
# frontend/src/lib/adsPerCompetitor.js (ITEMS_REQUESTED_PER_PLATFORM); a parity test
# (frontend/tests/adsPerCompetitor.test.mjs) keeps the two equal.
ITEMS_REQUESTED_PER_PLATFORM = 30

# Profile capture (followers/subscribers) spends an actor run per platform row. A check
# run is capped so one large brand list cannot spend without bound. The estimate is the
# reservation made before a call; the actor's reported cost replaces it afterwards.
# RUN 15 / F2-11: blank/garbage means the documented default, never an import crash.
DEFAULT_PROFILE_COST_CAP_USD = env_float("COMPETITOR_PROFILE_COST_CAP_USD", 0.25, minimum=0.0)
DEFAULT_PROFILE_CALL_EST_COST_USD = env_float(
    "COMPETITOR_PROFILE_CALL_EST_COST_USD", 0.01, minimum=0.0
)


class AdsPerCompetitorError(ValueError):
    """ads_per_competitor is not a whole number inside the allowed range."""


def validate_ads_per_competitor(value, *, default: int | None = None) -> int:
    """The ads-per-competitor limit as an int in 1..30, or a clear error.

    ``None`` (or an empty string) means "not given" and returns ``default`` when one
    was supplied, so a caller can keep the documented default without re-checking.
    """
    if value is None or (isinstance(value, str) and not value.strip()):
        if default is not None:
            return int(default)
        raise AdsPerCompetitorError(
            f"ads_per_competitor is required ({MIN_ADS_PER_COMPETITOR}-{MAX_ADS_PER_COMPETITOR})"
        )
    if isinstance(value, bool):
        raise AdsPerCompetitorError("ads_per_competitor must be a whole number, not a boolean")
    try:
        number = int(str(value).strip())
    except (TypeError, ValueError):
        raise AdsPerCompetitorError(
            f"ads_per_competitor must be a whole number ({MIN_ADS_PER_COMPETITOR}-"
            f"{MAX_ADS_PER_COMPETITOR}), got {value!r}"
        ) from None
    if number < MIN_ADS_PER_COMPETITOR or number > MAX_ADS_PER_COMPETITOR:
        raise AdsPerCompetitorError(
            f"ads_per_competitor must be between {MIN_ADS_PER_COMPETITOR} and "
            f"{MAX_ADS_PER_COMPETITOR}, got {number}"
        )
    return number


def items_to_request(ads_per_competitor: int) -> int:
    """Items to ask the actor for: never fewer than it needs to sort by recency."""
    return max(ITEMS_REQUESTED_PER_PLATFORM, int(ads_per_competitor))


def tiktok_ads_in_check() -> bool:
    """Whether a progress check runs the SilentFlow TikTok ads sweep.

    Off by default: the Creative Center library covers the EU/EEA/UK only, so a Sri
    Lankan advertiser never matches and the run is pure spend. Set
    ``TIKTOK_ADS_IN_CHECK=1`` to switch it back on.
    """
    raw = (os.getenv("TIKTOK_ADS_IN_CHECK") or "").strip().lower()
    return raw in {"1", "true", "yes", "on"}

