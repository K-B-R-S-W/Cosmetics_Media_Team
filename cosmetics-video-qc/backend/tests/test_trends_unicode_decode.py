"""Literal ``\\uXXXX`` escape text in captions and creator names.

The actor sometimes hands us the escape SEQUENCE as text instead of the character:

    "\\ud83d\\udd25 QUALITY YOU CAN FEEL"   ->  "🔥 QUALITY YOU CAN FEEL"

The fixtures below are shared with ``frontend/tests/trendsUnicode.test.mjs``; both
sides must produce the same output for the same input, which is what makes the
frontend decoder safe for rows already stored (no DB backfill).

The rule is deliberately narrow: decode a well-formed 4-hex-digit escape, combine a
high+low surrogate pair into ONE character, and leave every other backslash alone.
"""

from __future__ import annotations

from datetime import datetime, timezone

import pytest

from trends.normalise import decode_unicode_escapes, normalise_item

NOW = datetime(2026, 12, 2, 9, 0, tzinfo=timezone.utc)

# THE SHARED FIXTURES. Same strings, same expectations, in both test suites.
SHARED_CASES = [
    # the exact two the owner reported
    ("\\ud83d\\udd25 QUALITY YOU CAN FEEL", "\U0001F525 QUALITY YOU CAN FEEL"),
    ("\\ud83d\\ude0d", "\U0001F60D"),
    # a lone BMP escape is a normal character
    ("\\u2764", "\u2764"),
    # a legitimate backslash must survive untouched
    ("cheap \\ product", "cheap \\ product"),
    ("C:\\videos\\new", "C:\\videos\\new"),
    # an escaped escape is not an escape sequence
    ("\\\\u0041", "\\\\u0041"),
    # not enough hex digits: left as text
    ("\\u12", "\\u12"),
    ("\\uZZZZ", "\\uZZZZ"),
    # a lone surrogate is not a character: left as the literal text it was
    ("\\ud83d", "\\ud83d"),
    ("\\udd25", "\\udd25"),
    # a high surrogate followed by a non-low escape stays literal, then decodes
    ("\\ud83d\\u0041", "\\ud83d" + "A"),
    # mixed content keeps everything around it
    ("hot \\ud83d\\udd25 drop \\u0041", "hot \U0001F525 drop A"),
]


@pytest.mark.parametrize("raw,expected", SHARED_CASES)
def test_the_shared_fixtures_decode_exactly(raw, expected):
    assert decode_unicode_escapes(raw) == expected


def test_a_lone_surrogate_never_raises():
    # Every case above must be total. This pins it as one assertion too, so a future
    # rewrite cannot reintroduce a chr() that raises on a surrogate.
    for raw, _expected in SHARED_CASES:
        decode_unicode_escapes(raw)


def test_missing_and_non_string_values_are_total():
    assert decode_unicode_escapes(None) == ""
    assert decode_unicode_escapes("") == ""
    assert decode_unicode_escapes(123) == "123"


def test_a_caption_with_no_escape_is_returned_unchanged():
    text = "the girls that get it #lipbalm"
    assert decode_unicode_escapes(text) == text


# --------------------------------------------------------------------------- #
# Ingest: the four fields a person reads.                                      #
# --------------------------------------------------------------------------- #
def _item(**overrides):
    base = {
        "id": "7703216349580938526",
        "text": "a caption",
        "textLanguage": "en",
        "createTimeISO": "2026-11-30T09:13:29.000Z",
        "isAd": False,
        "isSlideshow": False,
        "authorMeta": {"name": "katestts0", "nickName": "Kate S TTS", "fans": 9822},
        "videoMeta": {"coverUrl": None, "duration": 7.2},
        "webVideoUrl": "https://www.tiktok.com/@katestts0/video/7703216349580938526",
        "playCount": 586779,
        "diggCount": 14565,
        "shareCount": 200,
        "collectCount": 657,
        "commentCount": 108,
    }
    base.update(overrides)
    return base


def test_the_reported_caption_is_stored_decoded():
    row = normalise_item(
        _item(text="\\ud83d\\udd25 QUALITY YOU CAN FEEL"),
        found_by="skincare meme",
        now=NOW,
    )
    assert row["caption"] == "\U0001F525 QUALITY YOU CAN FEEL"


def test_a_creator_name_is_decoded_too():
    row = normalise_item(
        _item(authorMeta={"nickName": "\\ud83d\\ude0d beauty sam", "fans": 10}),
        found_by="s",
        now=NOW,
    )
    assert row["creator_name"] == "\U0001F60D beauty sam"


def test_the_creator_name_falls_back_to_name_with_decoding():
    row = normalise_item(
        _item(authorMeta={"name": "\\u2764 studio", "nickName": None, "fans": 10}),
        found_by="s",
        now=NOW,
    )
    assert row["creator_name"] == "\u2764 studio"


def test_a_legitimate_backslash_in_a_caption_is_not_eaten():
    row = normalise_item(_item(text="C:\\beauty\\new"), found_by="s", now=NOW)
    assert row["caption"] == "C:\\beauty\\new"
