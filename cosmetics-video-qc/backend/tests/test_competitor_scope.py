from competitors.scope import (
    SECTION_ADS,
    SECTION_PRODUCT_INTEL,
    SECTION_SOCIAL,
    build_scope,
    name_key,
)


def row(name, **flags):
    base = {"name": name, "is_active": True, "is_own": False, "is_direct": True,
            "show_social": True, "show_ads": True, "show_product_intel": True}
    base.update(flags)
    return base


def test_default_rows_are_visible_and_counted_everywhere():
    scope = build_scope([row("Alpha")])
    for section in (SECTION_SOCIAL, SECTION_ADS, SECTION_PRODUCT_INTEL):
        assert scope.is_visible("Alpha", section) and scope.is_counted("alpha ", section)


def test_inactive_hides_everything_and_counts_nothing():
    scope = build_scope([row("Alpha", is_active=False)])
    for section in (SECTION_SOCIAL, SECTION_ADS, SECTION_PRODUCT_INTEL):
        assert not scope.is_visible("Alpha", section)
        assert not scope.is_counted("Alpha", section)


def test_non_direct_is_visible_but_never_counted():
    scope = build_scope([row("Spa Ceylon", is_direct=False)])
    for section in (SECTION_SOCIAL, SECTION_ADS, SECTION_PRODUCT_INTEL):
        assert scope.is_visible("Spa Ceylon", section)
        assert not scope.is_counted("Spa Ceylon", section)


def test_section_switch_only_affects_its_own_section():
    scope = build_scope([row("Alpha", show_ads=False)])
    assert scope.is_visible("Alpha", SECTION_SOCIAL)
    assert not scope.is_visible("Alpha", SECTION_ADS)
    assert not scope.is_counted("Alpha", SECTION_ADS)
    assert scope.is_visible("Alpha", SECTION_PRODUCT_INTEL)


def test_most_restrictive_row_wins_for_a_brand_with_several_platform_rows():
    scope = build_scope([row("Alpha", platform="instagram"), row("Alpha", show_social=False)])
    assert not scope.is_visible("Alpha", SECTION_SOCIAL)
    assert scope.is_visible("Alpha", SECTION_ADS)


def test_unknown_name_is_neither_visible_nor_counted():
    scope = build_scope([row("Alpha")])
    assert not scope.is_visible("Removed Brand")
    assert not scope.is_counted("Removed Brand")


def test_missing_new_columns_behave_as_before_migration_072():
    scope = build_scope([{"name": "Old", "is_active": True, "is_own": False}])
    assert scope.is_counted("Old", SECTION_SOCIAL) and scope.is_counted("Old", SECTION_ADS)


def test_own_brands_are_tracked_separately():
    scope = build_scope([row("Mine", is_own=True), row("Alpha")])
    assert "mine" in scope.own and "alpha" not in scope.own


def test_filters_keep_row_order():
    scope = build_scope([row("A"), row("B", is_direct=False), row("C", is_active=False)])
    posts = [{"competitor_name": n} for n in ("A", "B", "C", "Gone")]
    assert [p["competitor_name"] for p in scope.filter_visible(posts, "competitor_name")] == ["A", "B"]
    assert [p["competitor_name"] for p in scope.filter_counted(posts, "competitor_name")] == ["A"]


def test_name_key_normalises():
    assert name_key("  Spa Ceylon ") == "spa ceylon"


def test_hidden_and_reference_only_helpers():
    scope = build_scope([
        {"name": "Alpha", "is_active": True},
        {"name": "Beta", "is_active": True, "show_ads": False},
        {"name": "Gamma", "is_active": True, "is_direct": False},
    ])
    assert scope.is_hidden("Beta", "ads") and not scope.is_hidden("Beta", "social")
    assert not scope.is_hidden("Unknown name", "ads")  # no row: left as it was
    assert scope.is_reference_only("Gamma", "ads") and not scope.is_reference_only("Alpha", "ads")
    assert not scope.is_reference_only("Beta", "ads")  # hidden is not reference-only


def test_one_platform_switched_off_does_not_hide_the_brand():
    """Spa Ceylon has TikTok off and three platforms on: the brand stays visible."""
    from competitors.scope import SECTION_SOCIAL, build_scope

    rows = [
        {"name": "Spa Ceylon", "platform": "tiktok", "is_active": False},
        {"name": "Spa Ceylon", "platform": "instagram", "is_active": True},
        {"name": "Gone", "platform": "instagram", "is_active": False},
        {"name": "Gone", "platform": "tiktok", "is_active": False},
    ]
    scope = build_scope(rows)
    assert scope.is_visible("Spa Ceylon", SECTION_SOCIAL)
    assert scope.is_hidden("Gone", SECTION_SOCIAL)
