"""Competitor progress-check constants (P4.1 A2).

A constant, not an environment variable: the cooldown is a product rule, not
deployment configuration.
"""

# Refuse a new check for a competitor that was checked within this window unless the
# caller passes force=true.
CHECK_COOLDOWN_MINUTES = 60
# Captures run this many competitors at a time (a platform failure never aborts the rest).
MAX_PARALLEL_CAPTURES = 3
# The frontend may not poll faster than this.
STATUS_POLL_SECONDS = 3
