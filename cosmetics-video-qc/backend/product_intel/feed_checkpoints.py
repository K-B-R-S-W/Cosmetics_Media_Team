"""Resume cursor for a Shopify feed scan that was blocked by HTTP 429.

A blocked scan already keeps the products it read; what it loses is the page it
was on. This module is that cursor: one row per (store, feed pass), holding the
page that was REFUSED so the next attempt starts there instead of at page 1.

Three rules decide whether a stored cursor may be used:

  * it must be fresh — older than PRODUCT_INTEL_FEED_CHECKPOINT_MAX_AGE_HOURS
    (default 24) and it is discarded, because the catalogue has moved on;
  * it must describe the same request — a page number only means something
    against the same page size and the same hostname;
  * a stop or an error between pages never touches it. Only a natural end to
    pagination clears it, because only then is the catalogue whole.

Nothing here deletes on a 429: that is the one case the cursor exists for.
"""

from __future__ import annotations

import logging
import os
from datetime import datetime, timedelta, timezone
from typing import Any

from product_intel import repository as repo

logger = logging.getLogger(__name__)

PASS_PLAIN = "plain"
PASS_COUNTRY_LK = "country_lk"
MAX_AGE_ENV = "PRODUCT_INTEL_FEED_CHECKPOINT_MAX_AGE_HOURS"
DEFAULT_MAX_AGE_HOURS = 24.0


def feed_pass_for(*, is_own: bool, route: str = "") -> str:
    """Which feed pass this store is read with.

    Our own store is read from the myshopify origin with country=LK (the custom
    domain returns 403), so its prices come from the LK pass. Every competitor
    reads the plain feed. The two are separate catalogues and never share a
    cursor.
    """
    if is_own or str(route).endswith("country_lk"):
        return PASS_COUNTRY_LK
    return PASS_PLAIN


def max_age_hours() -> float:
    """The freshness window, read fresh so a deploy change needs no restart."""
    raw = os.getenv(MAX_AGE_ENV)
    if raw is None or not str(raw).strip():
        return DEFAULT_MAX_AGE_HOURS
    try:
        value = float(str(raw).strip())
    except ValueError:
        logger.warning("ignoring unparseable %s=%r", MAX_AGE_ENV, raw)
        return DEFAULT_MAX_AGE_HOURS
    if value <= 0:
        logger.warning("ignoring non-positive %s=%r", MAX_AGE_ENV, raw)
        return DEFAULT_MAX_AGE_HOURS
    return value


class FeedCheckpoint:
    """One stored cursor, already validated against the current scan."""

    def __init__(self, row: dict[str, Any]):
        self.row = dict(row)
        self.next_page = max(1, int(row.get("next_page") or 1))
        self.pages_read_total = int(row.get("pages_read_total") or 0)
        self.products_read_total = int(row.get("products_read_total") or 0)
        self.pages_read_before_last_429 = row.get("pages_read_before_last_429")
        self.contributing_scan_ids = [
            str(value) for value in (row.get("contributing_scan_ids") or []) if value
        ]
        self.last_429_at = row.get("last_429_at")

    def __repr__(self) -> str:  # pragma: no cover - debugging aid
        return (
            f"FeedCheckpoint(next_page={self.next_page}, "
            f"pages_read_total={self.pages_read_total}, "
            f"contributing={len(self.contributing_scan_ids)})"
        )


def _parse_time(value: Any) -> datetime | None:
    if not value:
        return None
    if isinstance(value, datetime):
        return value if value.tzinfo else value.replace(tzinfo=timezone.utc)
    try:
        parsed = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
    except ValueError:
        return None
    return parsed if parsed.tzinfo else parsed.replace(tzinfo=timezone.utc)


def is_fresh(row: dict[str, Any], *, now: datetime | None = None) -> bool:
    """False when the cursor is older than the configured window."""
    moment = _parse_time(row.get("updated_at") or row.get("created_at"))
    if moment is None:
        return False
    current = now or datetime.now(timezone.utc)
    return current - moment <= timedelta(hours=max_age_hours())


def matches_scan(
    row: dict[str, Any],
    *,
    page_size: int,
    feed_host: str,
) -> bool:
    """True when the stored cursor describes the same request shape.

    Page 4 at limit=250 on host A is a different place from page 4 at limit=100
    on host B, so a mismatch means the cursor cannot be used at all.
    """
    try:
        stored_size = int(row.get("page_size") or 0)
    except (TypeError, ValueError):
        stored_size = 0
    stored_host = str(row.get("feed_host") or "").strip().lower()
    return stored_size == int(page_size) and stored_host == str(feed_host).strip().lower()


def load(
    store_id: str,
    *,
    feed_pass: str,
    page_size: int,
    feed_host: str,
    db: Any = None,
    now: datetime | None = None,
) -> FeedCheckpoint | None:
    """The usable cursor for this store and pass, or None.

    Returns None — never raises — when there is no cursor, it is stale, it was
    taken against a different page size or hostname, or the database is
    unreadable. A missing cursor simply means "start at page 1".
    """
    try:
        row = repo.get_feed_checkpoint(store_id, feed_pass, db=db)
    except Exception:  # noqa: BLE001 - a cursor read must never fail a scan
        logger.warning(
            "could not read the feed checkpoint for %s/%s", store_id, feed_pass,
            exc_info=True,
        )
        return None
    if not row:
        return None
    if not is_fresh(row, now=now):
        logger.info(
            "discarding a stale feed checkpoint for %s/%s (updated %s)",
            store_id, feed_pass, row.get("updated_at"),
        )
        return None
    if not matches_scan(row, page_size=page_size, feed_host=feed_host):
        logger.info(
            "discarding a feed checkpoint for %s/%s: page_size/host changed "
            "(%s/%s vs %s/%s)",
            store_id, feed_pass,
            row.get("page_size"), row.get("feed_host"), page_size, feed_host,
        )
        return None
    return FeedCheckpoint(row)


def save(
    store_id: str,
    *,
    feed_pass: str,
    next_page: int,
    pages_read_total: int,
    products_read_total: int,
    contributing_scan_ids: list[str],
    page_size: int,
    feed_host: str,
    pages_read_before_last_429: int | None = None,
    last_429_at: datetime | str | None = None,
    db: Any = None,
) -> bool:
    """Upsert the cursor. Returns whether it was written.

    Best effort by design: a checkpoint that cannot be saved must not fail the
    scan that is still reading pages. The scan simply restarts at page 1 next
    time, which is the behaviour before this feature.
    """
    payload = {
        "store_id": store_id,
        "feed_pass": feed_pass,
        "next_page": max(1, int(next_page)),
        "pages_read_total": max(0, int(pages_read_total)),
        "products_read_total": max(0, int(products_read_total)),
        "contributing_scan_ids": [str(value) for value in contributing_scan_ids if value],
        "page_size": int(page_size),
        "feed_host": str(feed_host).lower(),
        "pages_read_before_last_429": (
            None if pages_read_before_last_429 is None
            else max(0, int(pages_read_before_last_429))
        ),
        # A cursor read back from the database carries its timestamp as a string;
        # re-saving it must not demand a datetime.
        "last_429_at": (
            None if last_429_at is None
            else (
                last_429_at.astimezone(timezone.utc).isoformat()
                if isinstance(last_429_at, datetime)
                else str(last_429_at)
            )
        ),
    }
    try:
        repo.upsert_feed_checkpoint(payload, db=db)
        return True
    except Exception:  # noqa: BLE001 - see docstring
        logger.warning(
            "could not save the feed checkpoint for %s/%s", store_id, feed_pass,
            exc_info=True,
        )
        return False


def clear(store_id: str, *, feed_pass: str, db: Any = None) -> bool:
    """Remove the cursor after pagination ended naturally.

    Only a naturally finished catalogue calls this. A stop, an error or a 429
    must leave the cursor exactly where it is.
    """
    try:
        return repo.delete_feed_checkpoint(store_id, feed_pass, db=db)
    except Exception:  # noqa: BLE001 - a stale cursor is harmless, a failed scan is not
        logger.warning(
            "could not clear the feed checkpoint for %s/%s", store_id, feed_pass,
            exc_info=True,
        )
        return False
