"""Which competitor stores each kind of product is compared against.

Optional, and read from the company's own database: ``settings.product_intel_scope``::

    {"categories": [{"label": "Creatine", "keywords": ["creatine"], "domains": ["shop.lk"]}],
     "daily_domains": ["shop.lk"]}

A product whose title matches a category is compared only with the stores listed for
that category. A product that matches no category is compared with every store, and a
store that is listed in no category is compared on every product. With no setting at
all nothing is filtered.
"""

from __future__ import annotations

import logging
import re
from typing import Any, Iterable

logger = logging.getLogger("product_intel.store_scope")

SETTINGS_KEY = "product_intel_scope"


def _domain(value: Any) -> str:
    return str(value or "").strip().lower().removeprefix("www.")


def load(db: Any) -> list[dict[str, Any]]:
    """The configured categories, or [] when there are none or they cannot be read."""
    try:
        rows = db.table("settings").select("value").eq("key", SETTINGS_KEY).limit(1).execute().data
        value = rows[0].get("value") if isinstance(rows, list) and rows else None
    except Exception as exc:  # noqa: BLE001 - scoping is optional; a scan never fails on it
        logger.warning("product_intel_scope could not be read (%s)", type(exc).__name__)
        return []
    raw = value.get("categories") if isinstance(value, dict) else None
    out = []
    for entry in raw if isinstance(raw, list) else []:
        if not isinstance(entry, dict):
            continue
        keywords = [str(k).strip().lower() for k in entry.get("keywords") or [] if str(k).strip()]
        domains = {_domain(d) for d in entry.get("domains") or [] if _domain(d)}
        if keywords:
            pattern = "|".join(re.escape(k).replace(r"\ ", r"[\s-]*") for k in keywords)
            out.append({
                "pattern": re.compile(rf"(?<![a-z0-9])(?:{pattern})(?![a-z])", re.I),
                "domains": domains,
            })
    return out


def allowed(categories: list[dict[str, Any]], title: Any, domain: Any) -> bool:
    store = _domain(domain)
    listed = set().union(*(c["domains"] for c in categories)) if categories else set()
    if store not in listed:
        return True
    matching = [c for c in categories if c["pattern"].search(str(title or ""))]
    return not matching or any(store in c["domains"] for c in matching)


def own_variants_for_store(
    own_variants: Iterable[dict[str, Any]], domain: Any, *, db: Any
) -> list[dict[str, Any]]:
    rows = list(own_variants)
    categories = load(db)
    if not categories:
        return rows
    return [row for row in rows if allowed(categories, row.get("title"), domain)]
