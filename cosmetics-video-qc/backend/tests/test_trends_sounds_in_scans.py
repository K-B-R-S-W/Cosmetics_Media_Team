"""TikTok and Instagram reels keep the sound they use (live field names)."""

from __future__ import annotations

from datetime import datetime, timezone

from trends.normalise import normalise_instagram_item, normalise_item

NOW = datetime(2026, 12, 14, tzinfo=timezone.utc)


def _tiktok(**extra) -> dict:
    return {
        "id": "7700000000000000001",
        "webVideoUrl": "https://www.tiktok.com/@a/video/7700000000000000001",
        "playCount": 90000,
        "createTimeISO": "2026-12-10T00:00:00.000Z",
        **extra,
    }


def test_tiktok_keeps_a_licensed_sound():
    row = normalise_item(
        _tiktok(musicMeta={"musicName": "The Spins", "musicAuthor": "Mac Miller", "musicOriginal": False}),
        found_by="skincare", now=NOW,
    )
    assert (row["sound_title"], row["sound_artist"], row["sound_original"]) == ("The Spins", "Mac Miller", False)


def test_the_sound_id_is_kept_for_both_platforms():
    tiktok = normalise_item(
        _tiktok(musicMeta={"musicName": "x", "musicAuthor": "y", "musicOriginal": False, "musicId": "7081765378220623874"}),
        found_by="a", now=NOW,
    )
    assert tiktok["sound_id"] == "7081765378220623874"
    ig = normalise_instagram_item(
        {"shortCode": "DF0wi6jTsdJ", "audioTitle": "t", "audioArtist": "a", "audioId": "999"}, found_by="a", now=NOW,
    )
    assert ig["sound_id"] == "999"


def test_tiktok_flags_an_original_sound():
    row = normalise_item(
        _tiktok(musicMeta={"musicName": "original sound - mioxide", "musicAuthor": "mio", "musicOriginal": True}),
        found_by="skincare", now=NOW,
    )
    assert row["sound_original"] is True


def test_no_music_means_no_sound_keys_so_a_rescan_never_overwrites():
    row = normalise_item(_tiktok(), found_by="skincare", now=NOW)
    assert "sound_title" not in row and "sound_original" not in row


def test_instagram_keeps_the_audio():
    row = normalise_instagram_item(
        {"shortCode": "DF0wi6jTsdJ", "mediaType": "reel", "plays": 5000, "audioTitle": "The Spins",
         "audioArtist": "Mac Miller, Empire Of The Sun", "isOriginalAudio": False},
        found_by="skincare", now=NOW,
    )
    assert row["sound_title"] == "The Spins"
    assert row["sound_artist"] == "Mac Miller, Empire Of The Sun"
    assert row["sound_original"] is False


def test_instagram_original_audio_is_flagged():
    row = normalise_instagram_item(
        {"shortCode": "DF0wi6jTsdJ", "audioTitle": "Original audio", "audioArtist": "kacishiers", "isOriginalAudio": True},
        found_by="skincare", now=NOW,
    )
    assert row["sound_original"] is True
