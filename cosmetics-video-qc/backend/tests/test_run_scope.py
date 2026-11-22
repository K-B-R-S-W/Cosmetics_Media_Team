"""RUN 2 / W5: the scope key names one unit of scraper work.

The partial unique index in migration 028 refuses a second ACTIVE row with the
same key, so two enqueue paths can no longer duplicate work. These tests pin the
key's shape and the properties the index depends on.
"""

from __future__ import annotations

import pytest

from competitors.run_scope import (
    canonical_run_type,
    canonical_target,
    details_with_scope,
    scope_key,
    scope_key_hash,
)


def test_the_same_work_always_produces_the_same_key():
    first = scope_key("competitor_posts", "all", "all", 7)
    second = scope_key("competitor_posts", "all", "all", 7)
    assert first == second


def test_the_key_is_readable_and_ordered():
    assert scope_key("competitor_posts", "all", "all", 7) == "competitor_posts:all:all:7"
    assert scope_key("competitor_ads", "all", "all") == "competitor_ads:all:all"


def test_different_work_produces_different_keys():
    keys = {
        scope_key("competitor_posts", "all", "all", 7),
        scope_key("competitor_posts", "all", "all", 30),
        scope_key("competitor_posts", "instagram", "all", 7),
        scope_key("competitor_posts", "all", "somebrand", 7),
        scope_key("competitor_ads", "all", "all", 7),
    }
    assert len(keys) == 5, "each difference in scope must change the key"


def test_platform_and_target_differences_are_preserved():
    assert scope_key("competitor_posts", "Instagram", " @SomeBrand ") == (
        "competitor_posts:instagram:somebrand"
    )


def test_the_legacy_run_type_folds_onto_the_new_one():
    assert canonical_run_type("competitor") == "competitor_posts"
    assert scope_key("competitor", "all", "all", 7) == scope_key(
        "competitor_posts", "all", "all", 7
    )


def test_missing_values_become_all():
    assert canonical_target("") == "all"
    assert canonical_target(None) == "all"
    assert scope_key("competitor_posts") == "competitor_posts:all:all"


@pytest.mark.parametrize("days", [None, 0, -1, "", "abc", True])
def test_an_invalid_window_is_omitted_rather_than_invented(days):
    assert scope_key("competitor_posts", "all", "all", days) == "competitor_posts:all:all"


def test_a_days_string_is_accepted():
    assert scope_key("competitor_posts", "all", "all", "14") == "competitor_posts:all:all:14"


def test_names_are_sanitised_so_the_key_stays_a_single_token():
    key = scope_key("competitor_posts", "all", "../../etc passwd")
    assert ".." not in key.split(":")[2]
    assert " " not in key


def test_details_keep_existing_keys_and_gain_the_scope():
    details = details_with_scope({"days": 7, "trigger": "manual"}, "k:1")
    assert details == {"days": 7, "trigger": "manual", "scope_key": "k:1"}
    # A non-dict details is replaced safely rather than crashing the enqueue.
    assert details_with_scope(None, "k:2") == {"scope_key": "k:2"}


def test_the_hash_is_fixed_width_and_stable():
    key = scope_key("competitor_posts", "all", "all", 7)
    digest = scope_key_hash(key)
    assert len(digest) == 32
    assert digest == scope_key_hash(key)
    assert digest != scope_key_hash(scope_key("competitor_ads", "all", "all", 7))
