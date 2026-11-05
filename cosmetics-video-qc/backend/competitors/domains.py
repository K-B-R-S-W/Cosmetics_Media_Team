"""competitors/domains.py — a competitor's own website domain (P5 STEP 1).

``profile_url`` on a ``competitors`` row is the link of THAT platform row (a facebook.com,
instagram.com or tiktok.com URL). The brand's own website is a different fact and lives in
``website_domain`` with up to ``MAX_ALTERNATE_DOMAINS`` alternates.

The JavaScript twin lives in ``frontend/src/lib/competitorStore.js`` (``normalizeDomain``)
and both are covered by the same cases, so the settings page and the backend cannot drift.
"""

from __future__ import annotations

import re
from typing import Any, Iterable

MAX_ALTERNATE_DOMAINS = 3

# A social/link-shortener host is never a brand website: it is already a platform link.
REJECTED_HOSTS = (
    "instagram.com",
    "tiktok.com",
    "facebook.com",
    "fb.com",
    "fb.watch",
    "linktr.ee",
    "linktree.com",
    "wa.me",
    "whatsapp.com",
    "youtube.com",
    "youtu.be",
    "twitter.com",
    "x.com",
    "t.me",
    "bit.ly",
    "google.com",
    "tiktokcdn.com",
)

_LABEL = r"[a-z0-9](?:[a-z0-9-]*[a-z0-9])?"
DOMAIN_RE = re.compile(rf"^{_LABEL}(?:\.{_LABEL})+$")
TLD_RE = re.compile(r"^[a-z]{2,24}$|^xn--[a-z0-9-]+$")


def normalize_domain(raw: Any) -> str | None:
    """Return the bare lowercase host of a brand website, or None when it is not one.

    ``"beautyharbour.lk/en"`` -> ``"beautyharbour.lk"``, ``"blushme.lk/"`` ->
    ``"blushme.lk"``, ``"https://www.Spaceylon.com/x"`` -> ``"spaceylon.com"``. A social
    or link-shortener host, a bare handle, an IP address and an empty value all return
    None, because none of them is the brand's own website.
    """
    text = str(raw or "").strip().lower()
    if not text:
        return None
    text = re.sub(r"^[a-z][a-z0-9+.-]*://", "", text)
    text = text.split("#", 1)[0].split("?", 1)[0]
    text = text.split("/", 1)[0]
    text = text.strip().strip(".")
    if text.startswith("www."):
        text = text[4:]
    text = text.rstrip(".")
    if not text or "@" in text or " " in text:
        return None
    if not DOMAIN_RE.match(text):
        return None
    labels = text.split(".")
    if len(labels) < 2 or not TLD_RE.match(labels[-1]):
        return None
    if all(part.isdigit() for part in labels):
        return None
    for host in REJECTED_HOSTS:
        if text == host or text.endswith(f".{host}"):
            return None
    return text


def normalize_domains(values: Any) -> list[str]:
    """Normalise a list (or comma/space separated string) of alternates, max 3, unique."""
    if values is None:
        return []
    if isinstance(values, str):
        candidates: Iterable[Any] = re.split(r"[,\s]+", values)
    elif isinstance(values, (list, tuple, set)):
        candidates = values
    else:
        return []
    cleaned: list[str] = []
    for value in candidates:
        domain = normalize_domain(value)
        if domain and domain not in cleaned:
            cleaned.append(domain)
        if len(cleaned) >= MAX_ALTERNATE_DOMAINS:
            break
    return cleaned


def competitor_domains(record: dict | None) -> list[str]:
    """The primary domain first, then the alternates (deduplicated, normalised)."""
    if not isinstance(record, dict):
        return []
    primary = normalize_domain(record.get("website_domain"))
    alternates = normalize_domains(record.get("alternate_domains"))
    ordered: list[str] = []
    for domain in ([primary] if primary else []) + alternates:
        if domain and domain not in ordered:
            ordered.append(domain)
    return ordered


def host_of(url: Any) -> str:
    """The bare host of a landing page URL (``https://lk.spaceylon.com/x`` -> ``lk.spaceylon.com``)."""
    text = str(url or "").strip().lower()
    if not text:
        return ""
    text = re.sub(r"^[a-z][a-z0-9+.-]*://", "", text)
    host = text.split("/", 1)[0].split("?", 1)[0].split("#", 1)[0]
    if host.startswith("www."):
        host = host[4:]
    return host.rstrip(".")


def matched_domain(candidate: Any, domains: Iterable[str]) -> str | None:
    """Which of ``domains`` this landing host belongs to (equal, or a subdomain of it)."""
    host = host_of(candidate)
    if not host:
        return None
    for domain in domains:
        if host == domain or host.endswith(f".{domain}"):
            return domain
    return None
