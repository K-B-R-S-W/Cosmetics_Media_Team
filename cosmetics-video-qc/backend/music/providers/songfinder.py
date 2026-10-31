"""
music/providers/songfinder.py — RapidAPI SongFinder Fallback Recognition Provider
Master Spec v1 (§4, §9)
"""
from __future__ import annotations

import json
import logging
import urllib.request

from config.provider_settings import resolve_provider_value
from music.models import SongMatch

logger = logging.getLogger("music.songfinder")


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

        try:
            url = "https://songfinder.p.rapidapi.com/identify"
            with open(wav_sample_path, "rb") as f:
                audio_bytes = f.read()

            boundary = "----SongFinderBoundary"
            body = bytearray()
            body.extend(f"--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"sample.wav\"\r\nContent-Type: audio/wav\r\n\r\n".encode())
            body.extend(audio_bytes)
            body.extend(f"\r\n--{boundary}--\r\n".encode())

            req = urllib.request.Request(url, data=bytes(body), headers={
                "X-RapidAPI-Key": self.api_key,
                "X-RapidAPI-Host": "songfinder.p.rapidapi.com",
                "Content-Type": f"multipart/form-data; boundary={boundary}"
            })

            with urllib.request.urlopen(req, timeout=12) as resp:
                data = json.loads(resp.read().decode("utf-8"))

            track = data.get("track")
            if track:
                return SongMatch(
                    title=track.get("title"),
                    artist=track.get("subtitle") or track.get("artist"),
                    confidence_score=0.85,
                    raw_response=track
                )
            return None
        except Exception as e:
            logger.error("SongFinder fallback error: %s", e)
            return None
