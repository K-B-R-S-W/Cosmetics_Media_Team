"""
music/providers/songfinder.py — RapidAPI SongFinder Fallback Recognition Provider
Master Spec v1 (§4, §9)
"""
from __future__ import annotations

import json
import logging
import socket
import time
import urllib.error
import urllib.request
from typing import Any

from config.provider_settings import resolve_provider_value
from music.models import SongMatch

logger = logging.getLogger("music.songfinder")

SONGFINDER_HOST = "songfinder-file-recognition.p.rapidapi.com"
SONGFINDER_PATH = "/api/rapidapi/recognize/file"
SONGFINDER_URL = f"https://{SONGFINDER_HOST}{SONGFINDER_PATH}?startTime=0"
SONGFINDER_USER_AGENT = "cosmetics-video-qc/1.0"
SONGFINDER_TIMEOUT_SEC = 12


def _is_timeout_error(exc: BaseException) -> bool:
    if isinstance(exc, (socket.timeout, TimeoutError)):
        return True
    if isinstance(exc, urllib.error.URLError) and isinstance(
        exc.reason, (socket.timeout, TimeoutError)
    ):
        return True
    return "timed out" in str(exc).lower()


def _extract_non_empty_str(value: Any) -> str | None:
    if isinstance(value, str):
        cleaned = value.strip()
        if cleaned:
            return cleaned
    return None


def _extract_artist(container: dict[str, Any]) -> str | None:
    for key in ("artist", "subtitle", "artists", "author"):
        value = container.get(key)
        if isinstance(value, list):
            parts: list[str] = []
            for item in value:
                if isinstance(item, str) and item.strip():
                    parts.append(item.strip())
                elif isinstance(item, dict):
                    name = _extract_non_empty_str(item.get("name"))
                    if name:
                        parts.append(name)
            if parts:
                return ", ".join(parts)
        else:
            cleaned = _extract_non_empty_str(value)
            if cleaned:
                return cleaned
    return None


def _extract_track_fields(data: dict[str, Any]) -> tuple[str | None, str | None]:
    candidates: list[dict[str, Any]] = [
        container
        for container in (data.get("track"), data.get("result"), data.get("data"), data)
        if isinstance(container, dict)
    ]
    list_parents = [
        parent
        for parent in (data, data.get("data"), data.get("result"))
        if isinstance(parent, dict)
    ]
    first_list_item: dict[str, Any] | None = None
    for parent in list_parents:
        for list_key in ("matches", "tracks", "results"):
            items = parent.get(list_key)
            if isinstance(items, list) and items and isinstance(items[0], dict):
                first_list_item = items[0]
                break
        if first_list_item is not None:
            break
    if first_list_item is not None:
        candidates.append(first_list_item)

    for container in candidates:
        title = _extract_non_empty_str(container.get("title")) or _extract_non_empty_str(
            container.get("name")
        )
        if title:
            artist = _extract_artist(container) or _extract_artist(data)
            return title, artist
    return None, None


class SongFinderProvider:
    """Fallback music recognition provider using RapidAPI SongFinder."""

    def __init__(self, api_key: str | None = None):
        self.api_key = api_key or resolve_provider_value("SONGFINDER_RAPIDAPI_KEY", aliases=("RAPIDAPI_KEY",))

    def is_configured(self) -> bool:
        return bool(self.api_key)

    def identify_sample(self, wav_sample_path: str) -> SongMatch | None:
        if not self.is_configured():
            logger.info("SongFinder API key not configured. Skipping fallback provider.")
            return None

        sample_size = 0
        started = time.monotonic()
        try:
            with open(wav_sample_path, "rb") as f:
                audio_bytes = f.read()

            sample_size = len(audio_bytes)
            logger.info("Sending %d-byte sample to SongFinder.", sample_size)

            boundary = "----SongFinderBoundary"
            body = bytearray()
            body.extend(
                f'--{boundary}\r\nContent-Disposition: form-data; name="file"; filename="sample.wav"\r\nContent-Type: audio/wav\r\n\r\n'.encode()
            )
            body.extend(audio_bytes)
            body.extend(f"\r\n--{boundary}--\r\n".encode())

            req = urllib.request.Request(
                SONGFINDER_URL,
                data=bytes(body),
                headers={
                    "x-rapidapi-key": self.api_key,
                    "x-rapidapi-host": SONGFINDER_HOST,
                    "Content-Type": f"multipart/form-data; boundary={boundary}",
                    "User-Agent": SONGFINDER_USER_AGENT,
                },
                method="POST",
            )

            started = time.monotonic()
            with urllib.request.urlopen(req, timeout=SONGFINDER_TIMEOUT_SEC) as resp:
                raw_text = resp.read().decode("utf-8", errors="replace")
            elapsed = time.monotonic() - started

            data = json.loads(raw_text)
            if not isinstance(data, dict):
                logger.warning("SongFinder returned unexpected payload: %s", raw_text[:500])
                return None

            if data.get("noMatch") is True or data.get("success") is False:
                logger.info("SongFinder returned no match in %.2fs.", elapsed)
                return None

            title, artist = _extract_track_fields(data)
            if title:
                logger.info("SongFinder matched track in %.2fs.", elapsed)
                return SongMatch(
                    title=title,
                    artist=artist,
                    confidence_score=0.85,
                    raw_response=data,
                )

            logger.warning("SongFinder returned an unrecognized reply: %s", raw_text[:500])
            return None
        except urllib.error.HTTPError as e:
            elapsed = time.monotonic() - started
            try:
                error_body = (e.read(300) or b"")[:300].decode("utf-8", errors="replace")
            except Exception:
                error_body = ""
            if e.code in (401, 403):
                logger.error(
                    "SongFinder auth or subscription problem (HTTP %s, %.2fs): %s",
                    e.code,
                    elapsed,
                    error_body,
                )
            elif e.code == 429:
                logger.warning(
                    "SongFinder rate limit or monthly quota (HTTP %s, %.2fs): %s",
                    e.code,
                    elapsed,
                    error_body,
                )
            else:
                logger.error(
                    "SongFinder HTTP error (HTTP %s, %.2fs): %s",
                    e.code,
                    elapsed,
                    error_body,
                )
            return None
        except Exception as e:
            elapsed = time.monotonic() - started
            if _is_timeout_error(e):
                logger.warning(
                    "SongFinder timed out after %.1fs (limit %ds, sample %d bytes)",
                    elapsed,
                    SONGFINDER_TIMEOUT_SEC,
                    sample_size,
                )
                return None
            logger.error("SongFinder fallback error after %.2fs: %s", elapsed, e)
            return None
