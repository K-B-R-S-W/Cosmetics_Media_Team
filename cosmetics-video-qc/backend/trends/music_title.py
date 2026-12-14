"""Clean a YouTube music title into a short ``song`` and ``artist``.

Pure functions, no I/O. The team copies "Song - Artist" to search for the same sound
in their editing app, so a clean pair matters more than a perfect one: when the title
is ambiguous the artist falls back to the channel, and the raw title stays on the card.

Typical inputs (real chart titles):

* ``FUERZA REGIDA X NETON VEGA - LA NOCHE PERFECTA (LIVE SESSION)`` -> "Artist - Song"
* ``Suzuki`` on channel ``Fuerza Regida - Topic`` -> artist from the channel
* ``#Video | ... | #Shilpi Raj`` -> hashtag prefix and label segments are dropped
* ``Alaakaa Loova (Tamil) Video Song | OM | Dhanush | Divo Music`` -> "Video Song" noise
"""

from __future__ import annotations

import re

_NOISE_WORDS = (
    r"official|video|audio|lyric|lyrics|lyrical|mv|m/v|hd|4k|8k|song|music|full|visualizer|"
    r"visualiser|remastered|live session|clip|teaser|promo|exclusive|out now|new"
)
# (...) or [...] that holds only noise words, e.g. "(Official Video)", "[HD]".
_BRACKET_NOISE = re.compile(rf"\s*[\(\[][^()\[\]]*\b(?:{_NOISE_WORDS})\b[^()\[\]]*[\)\]]", re.I)
_TRAILING_NOISE = re.compile(
    r"\s*[-–—:]?\s*\b(?:official\s+)?(?:music\s+|lyric(?:al)?\s+|8k\s+|4k\s+|hd\s+)?"
    r"(?:video\s+song|video|audio|song|m/v|mv|lyrical)\b\s*$",
    re.I,
)
_HASHTAG_PREFIX = re.compile(r"^\s*(?:#\w+\s*[-|:]?\s*)+")
_CHANNEL_SUFFIX = re.compile(r"\s*(?:-\s*topic|vevo|official(?:\s+channel)?)\s*$", re.I)
_SPACES = re.compile(r"\s+")


def _squash(text: str) -> str:
    return _SPACES.sub(" ", text).strip(" -–—|:,")


def clean_channel(channel: str | None) -> str:
    """The channel as an artist name: "Fuerza Regida - Topic" -> "Fuerza Regida"."""
    return _squash(_CHANNEL_SUFFIX.sub("", str(channel or "")))


def clean_music_title(title: str | None, channel: str | None = None) -> tuple[str, str]:
    """``(song, artist)``. Both are strings; the artist may be empty."""
    text = _HASHTAG_PREFIX.sub("", str(title or ""))
    channel_artist = clean_channel(channel)
    segments = [segment.strip() for segment in text.split("|")]
    # The first "|" segment is the title; later ones are labels and credits. Exception:
    # "Artist | Song | Official Video" on the artist's own channel, where the first
    # segment IS the channel and the song is the second.
    if (
        len(segments) > 1
        and channel_artist
        and _squash(segments[0]).casefold() == channel_artist.casefold()
    ):
        second = _squash(_TRAILING_NOISE.sub("", _BRACKET_NOISE.sub("", segments[1])))
        if second and not re.fullmatch(rf"(?:{_NOISE_WORDS})(?:\s+(?:{_NOISE_WORDS}))*", second, re.I):
            return second, channel_artist
    text = segments[0]
    text = _BRACKET_NOISE.sub("", text)
    text = _TRAILING_NOISE.sub("", text)
    text = _squash(text)

    if " - " in text:
        left, right = text.split(" - ", 1)
        left, right = _squash(left), _squash(right)
        if left and right:
            # "Artist - Song" is the common order on YouTube.
            return right, left
    if not text:
        return "", channel_artist
    return text, channel_artist


def song_artist_label(song: str, artist: str) -> str:
    """The text the Copy button puts on the clipboard."""
    song, artist = (song or "").strip(), (artist or "").strip()
    if song and artist:
        return f"{song} - {artist}"
    return song or artist


def sound_key(title: str | None, artist: str | None) -> str:
    """A stable key for one sound across platforms (lower-case, letters and digits)."""

    def norm(value: str | None) -> str:
        return re.sub(r"[^\w]+", " ", str(value or "").lower(), flags=re.UNICODE).strip()

    return f"{norm(title)}|{norm(artist)}"


__all__ = ["clean_channel", "clean_music_title", "song_artist_label", "sound_key"]
