"""competitors/search_keywords.py — the brand-search keywords for one competitor (P5.2).

P5.2 STEP 0 proved that a plain brand name typed into the Creative Center search box returns
the brand's own ads ("Janet" + Sri Lanka + 180 days returned all three Janet ads, including
the ad the user found by hand). The stored brand name alone is not enough though: it can hold
a typo (the live table has "Nautral Cosmeitcs") or differ from the handle (watsan.lk vs
@watsans.com), so three keywords are built from the competitors table:

  1. the brand name as stored;
  2. the TikTok handle without punctuation (``janetsrilanka``);
  3. the website domain stem without the TLD (``naturalcosmeticslk`` from
     ``naturalcosmeticslk.com``, ``spaceylon`` from ``lk.spaceylon.com``);
  4. plus every value of the optional per-competitor ``search_keywords`` list.

Duplicates are dropped after lowercasing and removing spaces and punctuation, and anything
shorter than :data:`MIN_KEYWORD_LEN` is dropped: a three-letter word returns noise, not ads.
"""

from __future__ import annotations

import re

from competitors.domains import normalize_domain

#: A keyword shorter than this finds nothing but unrelated ads.
MIN_KEYWORD_LEN = 4
#: How many extra keywords one competitor may carry in ``search_keywords``.
MAX_SEARCH_KEYWORDS = 5

#: Labels that are not the brand's own name when they sit right before the TLD
#: (``brand.com.lk`` -> ``brand``, not ``com``).
SECOND_LEVEL_LABELS = frozenset(
    {"com", "co", "net", "org", "gov", "edu", "ac", "ltd", "pvt", "web", "biz", "info", "lk"}
)


def keyword_key(value) -> str:
    """The comparison key of a keyword: lowercase, letters and digits only."""
    return re.sub(r"[^a-z0-9]", "", str(value or "").lower())


def _dedupe(values) -> list[str]:
    """Keep the first spelling of every distinct keyword, dropping the too-short ones."""
    kept: list[str] = []
    seen: set[str] = set()
    for value in values:
        text = re.sub(r"\s+", " ", str(value or "").strip())
        key = keyword_key(text)
        if len(key) < MIN_KEYWORD_LEN or key in seen:
            continue
        seen.add(key)
        kept.append(text)
    return kept


def normalize_search_keywords(values) -> list[str]:
    """Normalise the per-competitor extras (a comma/semicolon separated string or a list).

    ``"Janet skincare, glow booster"`` -> ``["Janet skincare", "glow booster"]``. An empty
    value is an empty list, which is the default for every competitor.
    """
    if values is None:
        return []
    if isinstance(values, str):
        candidates = re.split(r"[,;\n]+", values)
    elif isinstance(values, (list, tuple, set)):
        candidates = list(values)
    else:
        return []
    return _dedupe(candidates)[:MAX_SEARCH_KEYWORDS]


def handle_keyword(handle) -> str | None:
    """The TikTok handle without punctuation (``@janetsrilanka`` -> ``janetsrilanka``)."""
    text = str(handle or "").strip().lower()
    if not text:
        return None
    text = text.split("?")[0].rstrip("/")
    if "/" in text:
        text = text.rsplit("/", 1)[-1]
    text = text.lstrip("@")
    key = keyword_key(text)
    return key if len(key) >= MIN_KEYWORD_LEN else None


def domain_stem(domain) -> str | None:
    """The domain without its TLD (``naturalcosmeticslk.com`` -> ``naturalcosmeticslk``)."""
    host = normalize_domain(domain)
    if not host:
        return None
    labels = host.split(".")
    if len(labels) < 2:
        return None
    stem = labels[-2]
    if stem in SECOND_LEVEL_LABELS and len(labels) >= 3:
        stem = labels[-3]
    key = keyword_key(stem)
    return key if len(key) >= MIN_KEYWORD_LEN else None


def competitor_search_keywords(record: dict | None) -> list[str]:
    """Every keyword to search for one competitor, in order, deduplicated.

    Built from the competitors table only: the name, the TikTok handle and the website
    domain(s), plus the optional ``search_keywords`` extras.
    """
    if not isinstance(record, dict):
        return []
    values: list[str] = []
    name = str(record.get("name") or "").strip()
    if name:
        values.append(name)
    handle = handle_keyword(
        record.get("tiktok_handle") or record.get("handle") or record.get("profile_url")
    )
    if handle:
        values.append(handle)
    domains = [record.get("website_domain")] + list(record.get("alternate_domains") or [])
    for domain in domains:
        stem = domain_stem(domain)
        if stem:
            values.append(stem)
    values.extend(normalize_search_keywords(record.get("search_keywords")))
    return _dedupe(values)
