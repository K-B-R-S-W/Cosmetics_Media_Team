from competitors.ad_fingerprint import FINGERPRINT_VERSION, derive_ad_archive_id, normalize_text, normalize_url


def test_normalization_is_stable_and_removes_tracking():
    assert normalize_text("  BIG\n Sale ") == "big sale"
    assert normalize_url("HTTPS://EXAMPLE.COM/a/?utm_source=x&token=2") == "https://example.com/a"
    assert normalize_url("https://example.com/?utm_source=x", detail=True) == ""
    assert normalize_url("https://example.com/ads/library?utm_source=x", detail=True) == ""
    assert normalize_url("https://example.com/library?id=42&utm_source=x", detail=True) == "https://example.com/library?id=42"


def test_fingerprint_is_order_independent_and_rejects_empty_ads():
    first = {"competitor_name": " Brand A ", "platform": "Meta", "ad_text": " Sale ", "creative_urls": ["https://x.test/b?t=1", "https://x.test/a"]}
    second = {"competitor_name": "brand   a", "platform": "meta", "ad_text": "sale", "creative_urls": ["https://x.test/a", "https://x.test/b?new=2"]}
    assert derive_ad_archive_id(first) == derive_ad_archive_id(second)
    assert derive_ad_archive_id({"competitor_name": "Brand A", "platform": "meta", "ad_detail_url": "https://x.test/"}) is None


def test_fingerprint_is_competitor_scoped_and_preserves_provider_id():
    content = {"platform": "meta", "ad_text": "Same creative"}
    brand_a = derive_ad_archive_id({**content, "competitor_name": "Brand A"})
    brand_b = derive_ad_archive_id({**content, "competitor_name": "Brand B"})
    assert brand_a and brand_b and brand_a != brand_b
    assert derive_ad_archive_id({**content, "competitor_name": ""}) is None
    assert derive_ad_archive_id({**content, "ad_archive_id": " provider-42 "}) == "provider-42"
    assert FINGERPRINT_VERSION == 2


def test_detail_url_keeps_identity_parameters_only():
    base = {"competitor_name": "Brand A", "platform": "meta"}
    first = derive_ad_archive_id({**base, "ad_detail_url": "https://example.test/ad?id=42&utm_source=x"})
    same = derive_ad_archive_id({**base, "ad_detail_url": "https://example.test/ad?id=42&token=secret"})
    different = derive_ad_archive_id({**base, "ad_detail_url": "https://example.test/ad?id=43"})
    assert first == same
    assert first != different


def test_signed_url_query_strings_never_change_the_derived_id():
    """A re-capture of an id-less ad gets fresh signed CDN links (new query tokens);
    the derived id must stay the same so no duplicate row is created."""
    base = {"competitor_name": "Spa Ceylon", "platform": "meta", "ad_text": "Glow serum"}
    first = derive_ad_archive_id({**base, "creative_urls": ["https://cdn.example.com/v/img.jpg?oh=aaa&oe=111"]})
    second = derive_ad_archive_id({**base, "creative_urls": ["https://cdn.example.com/v/img.jpg?oh=bbb&oe=222"]})
    assert first and first.startswith("derived_")
    assert first == second
