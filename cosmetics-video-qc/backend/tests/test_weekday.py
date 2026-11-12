import pytest

from competitors.weekday import WEEKDAY_NAMES, normalize_weekday, to_python_weekday, weekday_name


@pytest.mark.parametrize(
    ("value", "expected"),
    [
        (0, 0),
        (6, 6),
        ("sun", 0),
        ("sunday", 0),
        ("Sunday", 0),
        (" sun ", 0),
        ("7", None),
        ("", None),
        ("xyz", None),
        (None, None),
        (True, None),
    ],
)
def test_normalize_weekday(value, expected):
    assert normalize_weekday(value) == expected


def test_full_names_keep_their_existing_schedule_day():
    expected = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"]
    assert list(WEEKDAY_NAMES) == expected
    for index, name in enumerate(expected):
        assert normalize_weekday(name) == index
        assert weekday_name(index) == name


def test_cron_to_python_weekday():
    assert to_python_weekday(0) == 6
    assert to_python_weekday(1) == 0
    assert to_python_weekday(6) == 5
