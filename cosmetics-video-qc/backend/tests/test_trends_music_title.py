"""Real chart titles (Sri Lanka and US) turn into a short Song - Artist."""

from __future__ import annotations

import pytest

from trends.music_title import clean_channel, clean_music_title, song_artist_label, sound_key


@pytest.mark.parametrize(
    "title, channel, song, artist",
    [
        (
            "FUERZA REGIDA X NETON VEGA - LA NOCHE PERFECTA (LIVE SESSION)",
            "FUERZA REGIDA",
            "LA NOCHE PERFECTA (LIVE SESSION)".replace(" (LIVE SESSION)", ""),
            "FUERZA REGIDA X NETON VEGA",
        ),
        ("LNMLDM - Hades66 (Official Video)", "Hades 66", "Hades66", "LNMLDM"),
        ("Suzuki", "Fuerza Regida - Topic", "Suzuki", "Fuerza Regida"),
        ("Last Thing You Need", "Morgan Wallen - Topic", "Last Thing You Need", "Morgan Wallen"),
        ("Alaakaa Loova (Tamil) Video Song | OM | Dhanush | Mammo", "Divo Music", "Alaakaa Loova (Tamil)", "Divo Music"),
        ("#Video - जवानी प | #Pramod Premi Yadav | Hamra Ghamnad", "Wave Music", "जवानी प", "Wave Music"),
        ("60 Lakh (Official Video) | Masoom Sharma | Manjeet Mor", "Bajewala Records", "60 Lakh", "Bajewala Records"),
        ("SMOKIO - ASAWEN | Official M/V", "Smokio", "ASAWEN", "SMOKIO"),
        ("Sansare | සංසාරේ | swapnaflash", "sudam chamara", "Sansare", "sudam chamara"),
        # the first segment IS the channel: the song is the second segment
        ("Dinuli Damsandi | Angara Natum (අඟර නැටුම්) | Official Video", "Dinuli Damsandi", "Angara Natum (අඟර නැටුම්)", "Dinuli Damsandi"),
        # ...unless the second segment is only noise
        ("Dinuli Damsandi | Official Video", "Dinuli Damsandi", "Dinuli Damsandi", "Dinuli Damsandi"),
    ],
)
def test_real_titles(title, channel, song, artist):
    assert clean_music_title(title, channel) == (song, artist)


def test_empty_title_falls_back_to_the_channel():
    assert clean_music_title("", "Some Artist VEVO") == ("", "Some Artist")
    assert clean_music_title(None, None) == ("", "")


def test_channel_cleaning_and_label_and_key():
    assert clean_channel("Fuerza Regida - Topic") == "Fuerza Regida"
    assert clean_channel("Taylor Swift VEVO") == "Taylor Swift"
    assert song_artist_label("Suzuki", "Fuerza Regida") == "Suzuki - Fuerza Regida"
    assert song_artist_label("Suzuki", "") == "Suzuki"
    assert song_artist_label("", "") == ""
    # the same sound written two ways keys the same
    assert sound_key("The Spins", "Mac Miller, Empire Of The Sun") == sound_key("the spins!", "Mac Miller  Empire of the Sun")
