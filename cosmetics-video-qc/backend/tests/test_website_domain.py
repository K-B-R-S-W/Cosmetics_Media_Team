"""P5 STEP 1 — the competitor website domain is its own field.

Covers the Python twin of normalizeDomain, the old and new import shapes, the export
shape, the profile_url repair and the seed plan.
"""

import pytest

from competitors.domains import (
    MAX_ALTERNATE_DOMAINS,
    competitor_domains,
    host_of,
    matched_domain,
    normalize_domain,
    normalize_domains,
)
from db import manage_competitors as cli
from db import repair_profile_urls as repair
from db import seed_website_domains as seed


@pytest.mark.parametrize(
    "raw,expected",
    [
        ("beautyharbour.lk/en", "beautyharbour.lk"),
        ("blushme.lk/", "blushme.lk"),
        ("https://www.Spaceylon.com/x", "spaceylon.com"),
        ("  HTTPS://WWW.Janet.LK/products?x=1 ", "janet.lk"),
        ("lk.spaceylon.com", "lk.spaceylon.com"),
        ("brand.lk.", "brand.lk"),
        ("", None),
        (None, None),
        ("   ", None),
        ("instagram.com/blushme", None),
        ("https://www.tiktok.com/@blushme.lk", None),
        ("facebook.com/blushme", None),
        ("linktr.ee/blushme", None),
        ("janetsl", None),
        ("192.168.0.1", None),
        ("http://localhost:3000", None),
        ("brand", None),
        ("brand.123", None),
        ("not a domain", None),
    ],
)
def test_normalize_domain(raw, expected):
    assert normalize_domain(raw) == expected


def test_normalize_domains_is_bounded_and_unique():
    assert normalize_domains(["Spaceylon.com", "spaceylon.com", "lk.spaceylon.com"]) == [
        "spaceylon.com",
        "lk.spaceylon.com",
    ]
    assert normalize_domains("a.lk, b.lk c.lk d.lk") == ["a.lk", "b.lk", "c.lk"]
    assert len(normalize_domains(["a.lk", "b.lk", "c.lk", "d.lk"])) == MAX_ALTERNATE_DOMAINS
    assert normalize_domains(None) == []


def test_competitor_domains_puts_the_primary_first():
    row = {"website_domain": "lk.spaceylon.com", "alternate_domains": ["spaceylon.com"]}
    assert competitor_domains(row) == ["lk.spaceylon.com", "spaceylon.com"]
    assert competitor_domains({"website_domain": None, "alternate_domains": ["a.lk"]}) == ["a.lk"]
    assert competitor_domains({}) == []


def test_host_and_matched_domain_accept_subdomains():
    assert host_of("https://lk.spaceylon.com/s/x?utm=1") == "lk.spaceylon.com"
    assert matched_domain("https://lk.spaceylon.com/s/x", ["spaceylon.com"]) == "spaceylon.com"
    assert matched_domain("https://spaceylon.com", ["spaceylon.com"]) == "spaceylon.com"
    assert matched_domain("https://notspaceylon.com", ["spaceylon.com"]) is None
    assert matched_domain("", ["spaceylon.com"]) is None



def test_website_fields_accepts_the_old_export_shape():
    # The file the user exported before P5: profile_url holds the bare domain.
    old = {"name": "Blushme", "profile_url": "blushme.lk/", "tiktok_handle": "tiktok.com/@blushme.lk"}
    assert cli.website_fields(old) == ("blushme.lk", [])

    new = {"name": "Spa Ceylon", "website_domain": "lk.spaceylon.com", "alternate_domains": ["spaceylon.com"]}
    assert cli.website_fields(new) == ("lk.spaceylon.com", ["spaceylon.com"])

    # A platform link is never read as a website.
    link = {"name": "Janet", "profile_url": "https://www.tiktok.com/@janetsrilanka"}
    assert cli.website_fields(link) == (None, [])


def test_build_records_carries_the_website_and_never_touches_the_platform_link():
    built = cli.build_records(
        [{
            "name": "Blushme",
            "instagram_handle": "instagram.com/blushme.lk",
            "tiktok_handle": "tiktok.com/@blushme.lk",
            "facebook_url": "facebook.com/blushme.lk",
            "website_domain": "blushme.lk",
            "alternate_domains": ["blushme.com"],
        }]
    )
    assert {row["platform"] for row in built["records"]} == {"instagram", "tiktok", "facebook"}
    for row in built["records"]:
        assert row["website_domain"] == "blushme.lk"
        assert row["alternate_domains"] == ["blushme.com"]
        assert row["profile_url"] == row["handle"]
        assert row["profile_url"].startswith("https://")


def test_build_records_from_the_old_shape_keeps_the_platform_link():
    built = cli.build_records(
        [{
            "name": "Janet",
            "profile_url": "janet.lk",
            "tiktok_handle": "https://www.tiktok.com/@janetsrilanka",
            "facebook_url": "https://facebook.com/JanetSriLanka",
        }]
    )
    tiktok = next(row for row in built["records"] if row["platform"] == "tiktok")
    assert tiktok["profile_url"] == "https://www.tiktok.com/@janetsrilanka"
    assert tiktok["website_domain"] == "janet.lk"



def test_collect_competitors_exports_the_website_next_to_the_links(monkeypatch):
    rows = [
        {"id": "1", "name": "Spa Ceylon", "platform": "tiktok",
         "handle": "https://www.tiktok.com/@spaceylonofficial",
         "profile_url": "https://www.tiktok.com/@spaceylonofficial", "is_active": True,
         "website_domain": "lk.spaceylon.com", "alternate_domains": ["spaceylon.com"]},
        {"id": "2", "name": "Spa Ceylon", "platform": "instagram",
         "handle": "https://www.instagram.com/spaceylonofficial",
         "profile_url": "https://www.instagram.com/spaceylonofficial", "is_active": True,
         "website_domain": "lk.spaceylon.com", "alternate_domains": ["spaceylon.com"]},
    ]

    class FakeDb:
        def table(self, _name):
            return self

        def select(self, *_a, **_k):
            return self

        def order(self, *_a, **_k):
            return self

        def execute(self):
            return type("R", (), {"data": rows})()

    monkeypatch.setattr(cli, "get_db", lambda: FakeDb())
    exported = cli.collect_competitors(include_id=False)
    assert len(exported) == 1
    brand = exported[0]
    assert brand["website_domain"] == "lk.spaceylon.com"
    assert brand["alternate_domains"] == ["spaceylon.com"]
    assert brand["tiktok_handle"] == "https://www.tiktok.com/@spaceylonofficial"


def test_repair_moves_a_domain_out_of_profile_url_and_restores_the_link():
    row = {"id": "r1", "name": "Blushme", "platform": "tiktok",
           "profile_url": "blushme.lk", "handle": "https://www.tiktok.com/@blushme.lk",
           "website_domain": None}
    change = repair.plan_row(row)
    assert change["website_domain"] == "blushme.lk"
    assert change["profile_url_after"] == "https://www.tiktok.com/@blushme.lk"
    assert change["restorable"] is True


def test_repair_never_touches_a_row_it_cannot_restore(capsys):
    rows = [{"id": "r2", "name": "Blushme", "platform": "facebook",
             "profile_url": "blushme.lk", "handle": "blushme.lk", "website_domain": None}]
    assert repair.plan_row(rows[0])["restorable"] is False
    result = repair.repair(rows, apply=True, db=object())
    assert result["changes"] == []
    assert len(result["skipped"]) == 1
    assert "left untouched" in capsys.readouterr().out


def test_repair_ignores_healthy_rows_and_bare_handles():
    healthy = {"id": "r3", "name": "Janet", "platform": "facebook",
               "profile_url": "https://facebook.com/JanetSriLanka",
               "handle": "https://facebook.com/JanetSriLanka"}
    assert repair.plan_row(healthy) is None
    assert repair.plan_row({"platform": "tiktok", "profile_url": "janetsl", "handle": "janetsl"}) is None


def test_seed_plan_fills_empty_values_and_skips_existing():
    current = [
        {"name": "Blushme", "website_domain": ""},
        {"name": "Janet", "website_domain": "janet.lk"},
        {"name": "Spa Ceylon", "website_domain": ""},
        {"name": "watsan.lk", "website_domain": ""},
    ]
    entries, filled, missing = seed.plan(current)
    names = {row["name"] for row in filled}
    assert names == {"Blushme", "Spa Ceylon", "watsan.lk"}
    spa = next(row for row in filled if row["name"] == "Spa Ceylon")
    assert spa["website_domain"] == "lk.spaceylon.com"
    assert spa["alternate_domains"] == ["spaceylon.com"]
    watsan = next(row for row in filled if row["name"] == "watsan.lk")
    assert watsan["alternate_domains"] == ["watsans.com"]
    assert "Glow Skin" in missing
    assert {row["name"] for row in entries} == names


def test_seed_covers_all_sixteen_confirmed_brands():
    assert len(seed.SEEDS) == 16
    assert seed.SEEDS["essential.lk"]["website_domain"] == "essentials.lk"
    assert seed.SEEDS["Nautral Cosmeitcs"]["website_domain"] == "naturalcosmeticslk.com"


def test_meta_page_url_never_hands_a_domain_to_meta():
    from competitors.ad_capture import is_facebook_url, meta_page_url

    assert is_facebook_url("https://facebook.com/JanetSriLanka") is True
    assert is_facebook_url("https://www.facebook.com/p/Hi-Beauty-100089751177707") is True
    assert is_facebook_url("janet.lk") is False
    assert is_facebook_url("https://www.instagram.com/janetsrilanka") is False


    # profile_url is a domain, the row's facebook_url is the real page link.
    assert meta_page_url(
        {"profile_url": "janet.lk", "facebook_url": "https://facebook.com/JanetSriLanka"},
        "facebook",
    ) == "https://facebook.com/JanetSriLanka"
    # Nothing but a bare slug: still usable (the behaviour before P5).
    assert meta_page_url({"profile_url": None, "handle": "spacelyon"}, "facebook") == "spacelyon"
    # A domain in every field is not a page link at all.
    assert meta_page_url(
        {"profile_url": "janet.lk", "handle": "janet.lk"}, "facebook"
    ) == ""


def test_a_facebook_row_without_a_link_is_skipped_with_a_clear_status():
    from competitors.ad_capture import capture_ads_for_row

    calls = []

    def fetch(*args, **kwargs):
        calls.append((args, kwargs))
        return []

    status = capture_ads_for_row(
        db=object(),
        competitor={
            "id": "c-1", "name": "Janet", "platform": "facebook",
            "handle": "janet.lk", "profile_url": "janet.lk", "facebook_page_id": None,
        },
        capture_id="capture-1",
        fetch=fetch,
    )
    assert status.status == "skipped"
    assert "no Facebook link" in (status.message or "")
    assert calls == []  # the Meta actor was never called

