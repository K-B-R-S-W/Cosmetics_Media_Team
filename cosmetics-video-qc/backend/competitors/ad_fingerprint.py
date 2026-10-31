"""Stable identities for competitor ads whose provider ID is missing."""
from __future__ import annotations

import hashlib
import json
import re
from typing import Any
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit

IDENTITY_QUERY_KEYS = {"id", "ad_id", "archive_id", "story_fbid", "fbid"}
GENERIC_DETAIL_SEGMENTS = {"", "ads", "library", "ad-library", "topads", "inspiration"}
FINGERPRINT_VERSION = 2


def normalize_text(value: Any) -> str:
    return re.sub(r"\s+", " ", str(value or "")).strip().casefold()


def normalize_url(value: Any, *, detail: bool = False) -> str:
    raw = str(value or "").strip()
    if not raw:
        return ""
    try:
        parts = urlsplit(raw)
    except ValueError:
        return ""
    host = parts.netloc.casefold()
    path = re.sub(r"/+", "/", parts.path or "").rstrip("/")
    if not host:
        return ""
    query = ""
    if detail:
        kept = sorted(
            (key.casefold(), value.strip())
            for key, value in parse_qsl(parts.query, keep_blank_values=False)
            if key.casefold() in IDENTITY_QUERY_KEYS and value.strip()
        )
        query = urlencode(kept)
        last_segment = path.rsplit("/", 1)[-1].casefold()
        if not query and last_segment in GENERIC_DETAIL_SEGMENTS:
            return ""
    return urlunsplit(("https", host, path, query, ""))


def derive_ad_archive_id(ad: dict[str, Any]) -> str | None:
    """Return a provider ID or a competitor-scoped deterministic synthetic ID."""
    provider_id = str(ad.get("ad_archive_id") or "").strip()
    if provider_id:
        return provider_id

    competitor = normalize_text(ad.get("competitor_name"))
    if not competitor:
        return None
    platform = normalize_text(ad.get("platform"))
    text = normalize_text(ad.get("ad_text"))
    cta = normalize_text(ad.get("cta_text"))
    creative_urls = sorted(
        {url for value in (ad.get("creative_urls") or []) if (url := normalize_url(value))}
    )
    detail_url = normalize_url(ad.get("ad_detail_url"), detail=True)
    if not any((text, cta, creative_urls, detail_url)):
        return None
    canonical = {
        "fingerprint_version": FINGERPRINT_VERSION,
        "competitor": competitor,
        "platform": platform,
        "text": text,
        "cta": cta,
        "creative_urls": creative_urls,
        "detail_url": detail_url,
    }
    digest = hashlib.sha256(
        json.dumps(canonical, sort_keys=True, separators=(",", ":")).encode("utf-8")
    ).hexdigest()
    return f"derived_{digest}"
