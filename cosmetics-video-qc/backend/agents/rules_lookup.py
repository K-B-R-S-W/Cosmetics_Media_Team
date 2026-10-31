"""
agents/rules_lookup.py

rules.json moved from a single global product to a list of products keyed
by SKU (see rules.json, spec.md Section 4.2 "Known limitation, now resolved").
This helper resolves which product entry the Brand Agent should check a
given video against.

The Classifier/Visual agents already extract product name mentions from the
transcript/keyframes as part of their normal output — this function expects
that detected name (or a shortlist of candidate names) as input rather than
re-deriving it, keeping this module a pure lookup, no LLM call.
"""

import json
import logging
import os
import time
from pathlib import Path

logger = logging.getLogger("agents.rules_lookup")

_cached_rules: dict | None = None
_last_rules_fetch: float = 0.0
_CACHE_TTL_SEC: float = 30.0


def _resolve_rules_path(path: str = "rules.json") -> Path:
    p = Path(path)
    if p.exists():
        return p
    env_p = os.getenv("RULES_JSON_PATH")
    if env_p and Path(env_p).exists():
        return Path(env_p)
    default_p = Path(__file__).resolve().parent.parent / "rules.json"
    if default_p.exists():
        return default_p
    return p


def load_rules(path: str = "rules.json", force_refresh: bool = False) -> dict:
    global _cached_rules, _last_rules_fetch
    now = time.time()
    if not force_refresh and _cached_rules is not None and (now - _last_rules_fetch) < _CACHE_TTL_SEC:
        return _cached_rules

    try:
        from db.client import get_db
        db = get_db()
        res = db.table("settings").select("value").eq("key", "app_rules").maybe_single().execute()
        if res and res.data and isinstance(res.data.get("value"), dict):
            _cached_rules = res.data["value"]
            _last_rules_fetch = now
            return _cached_rules
    except Exception as e:
        logger.debug("Failed to fetch rules from Supabase settings: %s", e)

    try:
        resolved = _resolve_rules_path(path)
        if resolved.exists():
            with open(resolved, "r", encoding="utf-8") as f:
                disk_rules = json.load(f)
                _cached_rules = disk_rules
                _last_rules_fetch = now
                return disk_rules
    except Exception as e:
        logger.warning("Failed to load rules from disk: %s", e)

    return _cached_rules or {}



def find_product_rules(rules: dict, detected_product_name: str) -> dict | None:
    """
    Case-insensitive substring match against each product's product_names
    list. Returns the matching product's rule dict (with current_price),
    or None if no product could be matched — callers should treat "no
    match" as its own Brand Agent finding (e.g. "recommended: could not
    confirm which product this video features, price not checked") rather
    than silently skipping the price check.
    """
    if not detected_product_name:
        return None

    needle = detected_product_name.strip().lower()
    for product in rules.get("products", []):
        for name in product.get("product_names", []):
            if name.strip().lower() in needle or needle in name.strip().lower():
                return product
    return None


def global_rules(rules: dict) -> dict:
    """Non-product-specific rules (CTA, logo, forbidden items) — unchanged
    from the single-object version, still one set for the whole brand."""
    return {
        "cta_text": rules.get("cta_text") or (rules.get("brand_rules") or {}).get("mandatory_cta"),
        "logo_path": rules.get("logo_path"),
        "forbidden_items": rules.get("forbidden_items") or (rules.get("brand_rules") or {}).get("prohibited_claims", []),
    }

