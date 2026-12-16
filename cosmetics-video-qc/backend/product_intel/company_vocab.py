"""Which brand vocabulary Product Intel may use in this deployment.

The built-in brands, spellings, store names, seeded aliases and the bundle-SKU rule all
belong to the original (Cosmetics) company. Every function here returns them unchanged
for that company and returns the deployment's own values for any other one.
"""

from __future__ import annotations

import logging
import re
import time
from typing import Any, Iterable

from config import company_profile

logger = logging.getLogger("product_intel.company_vocab")

# Inserted into EVERY new database by migrations 036, 046 and 047. They are Cosmetics'
# brand merges, so another company ignores them. Mirrored in
# frontend/src/lib/productIntel/companyVocab.js (a test pins both to the migrations).
SEEDED_ALIASES = frozenset({
    ("lorealparis", "loreal"),
    ("lorealprofessionnel", "loreal"),
    ("lorealprofessional", "loreal"),
    ("beautyjoseon", "beautyofjoseon"),
    ("purito", "puritoseoul"),
    ("axis", "axisy"),
    ("haruharu", "haruharuwonder"),
    ("victorias", "victoriassecret"),
    ("victoriasecret", "victoriassecret"),
    ("3w", "3wclinic"),
    ("4k", "4kplus"),
    ("b", "bblab"),
    ("bb", "bblab"),
    ("fade", "fadeout"),
    ("i", "idewcare"),
    ("im", "imfrom"),
    ("k", "ksecret"),
    ("qa", "qanda"),
    ("some", "somebymi"),
    ("st", "stives"),
    ("tresemm", "tresemme"),
    ("vt", "vtcosmetics"),
})

# Cosmetics' own SKU convention for bundles; on another catalogue it hides real products.
ORIGINAL_ONLY_RULES = frozenset({"bundle_sku_prefix"})

_TTL_SEC = 300.0
_store_cache: tuple[float, frozenset[str]] | None = None


def other_company() -> bool:
    return company_profile.is_other_company_env()


def _compact(value: Any) -> str:
    return re.sub(r"[^a-z0-9]+", "", str(value or "").lower())


def company_brands() -> list[tuple[str, str]]:
    """``(brand key, label)`` from the company profile's brand catalogue."""
    profile = company_profile.get_profile() or {}
    own = {_compact(profile.get("name"))} | {_compact(site) for site in profile.get("websites") or []}
    out: dict[str, str] = {}
    for entry in profile.get("brand_catalog") or []:
        label = str(entry).split("|", 1)[0].strip()
        key = _compact(label)
        if key and key not in own and not label.startswith("#"):
            out.setdefault(key, label)
    return list(out.items())


def tokens_for_domains(domains: Iterable[Any]) -> frozenset[str]:
    tokens: set[str] = set()
    for raw in domains:
        host = str(raw or "").strip().lower().removeprefix("www.")
        if not host:
            continue
        tokens.add(_compact(host))
        labels = [part for part in host.split(".") if len(part) > 3]
        if labels:
            tokens.add(_compact(labels[0]))
    tokens.discard("")
    return frozenset(tokens)


def shop_only_tokens(domains: Iterable[Any]) -> frozenset[str]:
    """Store-name tokens, minus the company's own brands: a shop may be named after a brand."""
    return tokens_for_domains(domains) - {key for key, _label in company_brands()}


def store_tokens() -> frozenset[str]:
    """Compact names of THIS company's stores, which are shops and never brands."""
    global _store_cache
    now = time.monotonic()
    if _store_cache is not None and now - _store_cache[0] < _TTL_SEC:
        return _store_cache[1]
    try:
        from db.client import get_db

        rows = get_db().table("product_intel_stores").select("domain").execute().data or []
        tokens = shop_only_tokens(row.get("domain") for row in rows)
    except Exception as exc:  # noqa: BLE001 - keep the last good answer
        logger.warning("store names could not be read (%s)", type(exc).__name__)
        return _store_cache[1] if _store_cache else frozenset()
    _store_cache = (now, tokens)
    return tokens


def clear_cache() -> None:
    global _store_cache
    _store_cache = None


def own_aliases(rows: list[dict]) -> list[dict]:
    if not other_company():
        return rows
    return [r for r in rows if (r.get("alias_key"), r.get("canonical_key")) not in SEEDED_ALIASES]


def own_rules(rows: list[dict]) -> list[dict]:
    if not other_company():
        return rows
    return [r for r in rows if r.get("rule_key") not in ORIGINAL_ONLY_RULES]
