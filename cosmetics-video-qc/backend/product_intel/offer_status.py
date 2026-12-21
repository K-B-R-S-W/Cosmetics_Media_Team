"""Competitor product status, from what a store published and when we read it. Pure.

The limits are mirrored in frontend/src/lib/productIntel/offerStatus.js; a parity
test keeps the two equal.
"""

from __future__ import annotations

import re
from datetime import datetime, timedelta, timezone
from typing import Any, Iterable

LONG_OUT_DAYS = 30
MAX_READ_GAP_DAYS = 14
LOW_STOCK_LIMIT = 5
# A listing is one of our products only when its match is accepted at one of
# these confidences (kpi.js, acceptsMatch).
ACCEPTED_CONFIDENCE = ("barcode_verified", "confirmed")

_PREORDER_RE = re.compile(r"\bpre[\s-]?order", re.I)


def is_preorder(title: Any, tags: Iterable[Any] | str | None = None) -> bool:
    """True only when the store itself says pre-order, in the title or a tag."""
    if isinstance(tags, str):
        tags = [tags]
    return any(_PREORDER_RE.search(str(text or "")) for text in (title, *(tags or [])))


def parse_time(value: Any) -> datetime | None:
    if isinstance(value, datetime):
        parsed = value
    else:
        try:
            parsed = datetime.fromisoformat(str(value or "").replace("Z", "+00:00"))
        except ValueError:
            return None
    return parsed if parsed.tzinfo else parsed.replace(tzinfo=timezone.utc)


def days_between(start: Any, end: Any) -> float | None:
    first, last = parse_time(start), parse_time(end)
    if first is None or last is None:
        return None
    return (last - first) / timedelta(days=1)


def out_of_stock_since(previous: dict[str, Any] | None, stock_state: Any, observed_at: str) -> str | None:
    """When the current unbroken out-of-stock run started, or None if not out.

    The run continues only if the last read also said out and was no more than
    MAX_READ_GAP_DAYS ago. A longer silence proves nothing, so the clock restarts.
    """
    if str(stock_state or "") != "out_of_stock":
        return None
    previous = previous or {}
    since = previous.get("out_of_stock_since")
    gap = days_between(previous.get("observed_at"), observed_at)
    if (
        since
        and str(previous.get("stock_state") or "") == "out_of_stock"
        and gap is not None
        and gap <= MAX_READ_GAP_DAYS
    ):
        return since
    return observed_at


def crossed_long_out(previous: dict[str, Any], current: dict[str, Any]) -> bool:
    """This read is the first one at which the same run is LONG_OUT_DAYS old."""
    since = current.get("out_of_stock_since")
    if not since or parse_time(since) != parse_time(previous.get("out_of_stock_since")):
        return False
    before = days_between(since, previous.get("observed_at"))
    after = days_between(since, current.get("observed_at"))
    return before is not None and after is not None and before < LONG_OUT_DAYS <= after


def is_low(row: dict[str, Any]) -> bool:
    left = row.get("low_stock_left")
    return (
        str(row.get("stock_state") or "") == "in_stock"
        and left is not None
        and 0 < int(left) <= LOW_STOCK_LIMIT
    )
