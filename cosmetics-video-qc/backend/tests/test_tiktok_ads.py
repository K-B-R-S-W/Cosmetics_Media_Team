"""P5 STEP 3 — TikTok competitor ads: matching, storage, Adyntel 204/credit cap, status text."""

from competitors import adyntel_tiktok as ady
from competitors import tiktok_ads as tt

COMPETITORS = [
    {"name": "Spa Ceylon", "tiktok_handle": "https://www.tiktok.com/@spaceylonofficial",
     "website_domain": "lk.spaceylon.com", "alternate_domains": ["spaceylon.com"]},
    {"name": "Glow Skin", "tiktok_handle": "https://www.tiktok.com/@glowskin06",
     "website_domain": "glowskinlk.com", "alternate_domains": []},
    {"name": "Blushme", "tiktok_handle": "https://www.tiktok.com/@blushme.lk",
     "website_domain": "blushme.lk", "alternate_domains": []},
]


def ad(**overrides):
    base = {
        "id": "7535774552503943184",
        "adTitle": "under eye serum",
        "brandName": None,
        "landingPageUrl": "https://lk.spaceylon.com/s/whitericeundereyetreatment",
        "landingDomain": "lk.spaceylon.com",
        "likes": 8767, "comments": 12, "shares": 3,
        "ctrRank": 83, "ctrTopPercent": 91, "budgetLevel": "Medium",
        "coverUrl": "https://p16-sign.tiktokcdn.com/cover.jpg",
        "videoUrl720p": "https://v16m-default.tiktokcdn.com/clip.mp4",
        "url": "https://ads.tiktok.com/business/creativecenter/topads/7535774552503943184/pc/en",
        "countryCode": "LK",
        "scrapedAt": "2026-11-05T08:21:39Z",
    }
    base.update(overrides)
    return base


def test_a_landing_domain_matches_including_an_alternate():
    competitor, method = tt.match_ad(ad(), COMPETITORS)
    assert competitor["name"] == "Spa Ceylon"
    assert method == "landing domain lk.spaceylon.com"

    alternate = ad(id="2", landingPageUrl="https://www.spaceylon.com/x", landingDomain="spaceylon.com")
    competitor, method = tt.match_ad(alternate, COMPETITORS)
    assert competitor["name"] == "Spa Ceylon"
    assert method == "landing domain spaceylon.com"


def test_a_tiktok_handle_matches_and_an_at_mention_matches():
    by_handle = ad(id="3", landingPageUrl="https://tiktok.com/@blushme.lk", brandName="blushme.lk")
    competitor, method = tt.match_ad(by_handle, COMPETITORS)
    assert competitor["name"] == "Blushme"
    assert method == "TikTok handle @blushme.lk"

    mention = ad(id="4", landingPageUrl="", landingDomain=None,
                 adTitle="obsessed with @spaceylonofficial right now")
    competitor, method = tt.match_ad(mention, COMPETITORS)
    assert competitor["name"] == "Spa Ceylon"
    assert method == "@mention @spaceylonofficial"


def test_a_hashtag_or_a_bare_name_never_matches():
    # The real false positive from T1: a Mixsoon ad whose caption carries #glowskin.
    mixsoon = ad(
        id="7573872007851294721",
        adTitle="The 3 wrinkles I refuse to let win @mixsoon_official #glowskin",
        brandName=None,
        landingPageUrl=None,
        landingDomain=None,
    )
    assert tt.match_ad(mixsoon, COMPETITORS) is None
    named = ad(id="5", adTitle="better than Spa Ceylon", brandName="someone else",
               landingPageUrl="https://example.com", landingDomain="example.com")
    assert tt.match_ad(named, COMPETITORS) is None


def test_normalize_ad_invents_no_spend_reach_or_impressions():
    row = tt.normalize_ad(ad(), "Spa Ceylon", "landing domain lk.spaceylon.com")
    assert row["source"] == "tiktok_creative_center"
    assert row["ad_archive_id"] == "7535774552503943184"
    assert row["reach_estimate"] is None
    assert row["spend_range"] is None
    assert row["metrics"]["match_method"] == "landing domain lk.spaceylon.com"
    assert row["metrics"]["ctr_rank"] == 83
    assert row["metrics"]["budget_level"] == "Medium"
    # The cover is handed to the existing preview cache under a key it already reads.
    assert row["raw_json"]["image_url"].startswith("https://p16-sign")
    assert row["ad_detail_url"].startswith("https://ads.tiktok.com/")


def test_keep_matches_drops_everything_that_is_not_a_competitor():
    items = [
        ad(),
        ad(id="999", landingPageUrl="https://yesstyle.com/x", landingDomain="yesstyle.com"),
        ad(id="7535774552503943184"),  # duplicate id
    ]
    kept = tt.keep_matches(items, COMPETITORS)
    assert [row["ad_archive_id"] for row in kept] == ["7535774552503943184"]
    assert kept[0]["competitor_name"] == "Spa Ceylon"


class FakeDb:
    """Records ad upserts keyed by (platform, ad_archive_id), like the real unique index."""

    def __init__(self, competitors=None):
        self.ads = {}
        self.snapshots = 0
        self.competitors = competitors if competitors is not None else [
            {"name": c["name"], "platform": "tiktok", "handle": c["tiktok_handle"],
             "profile_url": c["tiktok_handle"], "website_domain": c["website_domain"],
             "alternate_domains": c["alternate_domains"]}
            for c in COMPETITORS
        ]

    def table(self, name):
        self._table = name
        return self

    def select(self, *_a, **_k):
        return self

    def execute(self):
        if self._table == "competitors":
            return type("R", (), {"data": list(self.competitors)})()
        return type("R", (), {"data": list(self.ads.values())})()

    def upsert(self, rows, **_kwargs):
        record = rows[0] if isinstance(rows, list) else rows
        key = (record.get("platform"), record.get("ad_archive_id"))
        existing = self.ads.get(key)
        self.ads[key] = {**record, "id": existing["id"] if existing else f"id-{len(self.ads) + 1}"}
        return self

    def insert(self, _row):
        self.snapshots += 1
        return self

    def eq(self, *_a, **_k):
        return self

    def limit(self, *_a, **_k):
        return self


def test_storage_is_idempotent_and_keeps_the_same_ad_id():
    db = FakeDb()
    kept = tt.keep_matches([ad()], COMPETITORS)
    first = tt.store_ads(db, kept, capture_id="capture-1", now="2026-11-05T00:00:00+00:00")
    second = tt.store_ads(db, kept, capture_id="capture-2", now="2026-11-05T01:00:00+00:00")
    assert first == second == 1
    assert len(db.ads) == 1  # the same (platform, ad_archive_id) row, not a duplicate
    assert db.snapshots == 2  # one snapshot per capture


def test_sweep_runs_three_lists_keeps_only_matches_and_respects_the_budget():
    calls = []

    def fetch(run_input):
        calls.append(run_input["sortBy"])
        return [ad(id=f"{run_input['sortBy']}-1")], {"cost_usd": 0.09}

    db = FakeDb()
    status = tt.sweep(db=db, fetch=fetch, budget_usd=1.00)
    assert calls == ["reach", "likes", "ctr"]
    assert status["runs"] == 3
    assert status["matched"] == 3
    assert status["stored"] == 3
    assert round(status["cost_usd"], 4) == 0.27
    assert status["per_competitor"]["Spa Ceylon"]["ads"] == 3

    # The cap is checked against the PUBLISHED price of the next run (0.255 for 100 ads):
    # with a 0.40 cap two 0.09 runs fit (0.18) and the third does not.
    calls.clear()
    tight = tt.sweep(db=FakeDb(), fetch=fetch, budget_usd=0.40)
    assert calls == ["reach", "likes"]
    assert tight["stopped_early"] is True
    assert tight["cost_usd"] <= 0.40


def test_sweep_for_check_is_off_unless_the_flag_is_one(monkeypatch):
    monkeypatch.delenv("TIKTOK_ADS_ENABLED", raising=False)
    status = tt.sweep_for_check(db=FakeDb())
    assert status["skipped"] == "TIKTOK_ADS_ENABLED is not 1"
    assert tt.status_line(status) == "SilentFlow: skipped (TIKTOK_ADS_ENABLED is not 1)"


def test_adyntel_is_off_without_the_flag_or_a_credential(monkeypatch):
    monkeypatch.setenv("ADYNTEL_API_KEY", "x")
    monkeypatch.setenv("ADYNTEL_EMAIL", "y")
    monkeypatch.delenv("ADYNTEL_ENABLED", raising=False)
    assert ady.enabled() is False
    monkeypatch.setenv("ADYNTEL_ENABLED", "1")
    assert ady.enabled() is True
    monkeypatch.setenv("ADYNTEL_API_KEY", "")
    assert ady.enabled() is False


def test_adyntel_records_a_204_as_not_resolved_and_never_as_no_ads(monkeypatch):
    monkeypatch.setenv("ADYNTEL_ENABLED", "1")
    monkeypatch.setenv("ADYNTEL_API_KEY", "x")
    monkeypatch.setenv("ADYNTEL_EMAIL", "y")

    db = FakeDb([{"name": "Blushme", "platform": "tiktok",
                  "handle": "https://www.tiktok.com/@blushme.lk",
                  "profile_url": "https://www.tiktok.com/@blushme.lk",
                  "website_domain": "blushme.lk", "alternate_domains": []}])
    status = ady.run(db=db, fetch=lambda domain, post=None: (204, None), budget=5)
    assert status["credits"] == 1
    assert status["resolved"] == 0
    assert status["not_resolved"] == 1
    assert status["matched"] == 0
    assert ady.status_line(status) == "Adyntel: 0 resolved, 1 not resolved or no ads, 1 credits"


def test_adyntel_keeps_only_is_ad_videos_and_stops_at_the_credit_cap(monkeypatch):
    monkeypatch.setenv("ADYNTEL_ENABLED", "1")
    monkeypatch.setenv("ADYNTEL_API_KEY", "x")
    monkeypatch.setenv("ADYNTEL_EMAIL", "y")

    payload = {
        "handle": "blushme.lk",
        "brand_ads": [
            {"aweme_id": "7702032852698926343", "is_ad": True, "desc": "Blackheads, be gone!",
             "posted_at": 1793173410, "region": "LK",
             "url": "https://www.tiktok.com/@blushme.lk/video/7702032852698926343",
             "stats": {"play_count": 733211, "digg_count": 11307, "comment_count": 19,
                       "share_count": 654, "collect_count": 4095, "download_count": 73},
             "music": {"title": "original sound - blushme.lk"}},
            {"aweme_id": "1", "is_ad": False, "desc": "an organic post"},
        ],
    }
    db = FakeDb([{"name": "Blushme", "platform": "tiktok",
                  "handle": "https://www.tiktok.com/@blushme.lk",
                  "profile_url": "https://www.tiktok.com/@blushme.lk",
                  "website_domain": "blushme.lk", "alternate_domains": []}])
    status = ady.run(db=db, fetch=lambda domain, post=None: (200, payload), budget=2)
    assert status["resolved"] == 1
    assert status["matched"] == 1  # the organic post is not an ad
    assert status["credits"] == 1
    stored = list(db.ads.values())[0]
    assert stored["source"] == "tiktok_spark"
    assert stored["ad_archive_id"] == "7702032852698926343"
    assert stored["metrics"]["views"] == 733211
    assert stored["start_date"] == "2026-10-28"

    calls = []
    capped = ady.run(db=db, fetch=lambda domain, post=None: calls.append(domain) or (200, payload), budget=0)
    assert capped["stopped_early"] is True
    assert capped["credits"] == 0
    assert calls == []

    monkeypatch.delenv("TIKTOK_ADS_ENABLED", raising=False)
    status = tt.sweep_for_check(db=FakeDb())
    assert status["skipped"] == "TIKTOK_ADS_ENABLED is not 1"
    assert tt.status_line(status) == "SilentFlow: skipped (TIKTOK_ADS_ENABLED is not 1)"




def test_the_report_facts_include_tiktok_ads_without_inventing_numbers():
    """P5 STEP 3f: a report builds with TikTok ads and labels their platform."""
    from competitors.progress import build_facts

    competitor = {"competitor_id": "c1", "name": "Blushme", "platform_rows": []}
    ad_row = {
        "id": "ad-tt",
        "ad_archive_id": "7702032852698926343",
        "start_date": "2026-10-29",
        "end_date": None,
        "is_active": True,
        "publisher_platforms": ["tiktok"],
        "ad_format": "video",
        "cta_text": None,
        "ad_text": "Blackheads, be gone!",
        "metrics": {"likes": 17, "views": 956, "match_method": "Adyntel resolved blushme.lk"},
    }
    snapshot = {"ad_id": "ad-tt", "capture_id": "cap1", "captured_at": "2026-11-05",
                "is_active": True, "metrics": ad_row["metrics"]}
    profile = {"competitor_id": "c1", "platform": "tiktok", "capture_id": "cap1",
               "captured_at": "2026-11-05T10:00:00+00:00", "followers": 1000,
               "following": 10, "posts_count": 5, "likes_total": None}
    facts = build_facts([competitor], [profile], [snapshot], {"ad-tt": ad_row})
    ads = facts["competitors"][0]["ads"]
    assert "tiktok" in ads["platforms"]
    detail = ads["detail"][0]
    assert detail["ad_id"] == "ad-tt"
    # No spend/reach/impression figure is invented for a TikTok ad.
    assert "spend" not in detail and "reach" not in detail and "impressions" not in detail
    limits = facts["data_limits"]["tiktok_ads"].lower()
    assert "no full ad list" in limits or "partial" in limits
