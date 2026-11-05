"""P5 STEP 3 — TikTok competitor ads: matching, storage, Adyntel 204/credit cap, status text."""

from competitors import adyntel_tiktok as ady
from competitors import search_keywords as sk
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
    """Records ad upserts keyed by (platform, ad_archive_id), like the real unique index.

    ``scraper_runs`` is served too, so the incremental window (180 first, 30 later) and the
    run-log insert can be asserted without a database.
    """

    def __init__(self, competitors=None, runs=None):
        self.ads = {}
        self.snapshots = 0
        self.inserts = []
        self.runs = list(runs or [])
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
        if self._table == "scraper_runs":
            return type("R", (), {"data": list(self.runs)})()
        return type("R", (), {"data": list(self.ads.values())})()

    def upsert(self, rows, **_kwargs):
        record = rows[0] if isinstance(rows, list) else rows
        key = (record.get("platform"), record.get("ad_archive_id"))
        existing = self.ads.get(key)
        self.ads[key] = {**record, "id": existing["id"] if existing else f"id-{len(self.ads) + 1}"}
        return self

    def insert(self, row):
        self.inserts.append((self._table, row))
        if self._table == "scraper_runs":
            self.runs.append(row)
        else:
            self.snapshots += 1
        return self

    def eq(self, *_a, **_k):
        return self

    def order(self, *_a, **_k):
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
    assert tt.status_line(status) == "TikTok brand search: skipped (TIKTOK_ADS_ENABLED is not 1)"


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
    assert tt.status_line(status) == "TikTok brand search: skipped (TIKTOK_ADS_ENABLED is not 1)"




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


# --- P5.2: the automatic brand search ------------------------------------------------------

JANET = {"name": "Janet", "tiktok_handle": "https://www.tiktok.com/@janetsrilanka",
         "website_domain": "janet.lk", "alternate_domains": []}
GLOW = {"name": "Glow Skin", "tiktok_handle": "https://www.tiktok.com/@glowskin06",
        "website_domain": "glowskinlk.com", "alternate_domains": []}
REAL = {"name": "Real Cosmetics",
        "tiktok_handle": "https://www.tiktok.com/@realcosmeticsofficialsl",
        "website_domain": "realcosmetics.lk", "alternate_domains": []}


def test_janet_is_found_by_domain_handle_and_mention():
    """The three true positives from the manual search (P5.2 STEP 0)."""
    by_domain = ad(id="7599993214196383761", landingPageUrl="https://janet.lk/products/kit",
                   landingDomain="janet.lk", brandName=None)
    competitor, method = tt.match_ad(by_domain, [JANET, GLOW])
    assert competitor["name"] == "Janet"
    assert method == "landing domain janet.lk"

    by_handle = ad(id="2", landingPageUrl="https://www.tiktok.com/@janetsrilanka",
                   landingDomain="tiktok.com", brandName="janetsrilanka")
    competitor, method = tt.match_ad(by_handle, [JANET, GLOW])
    assert competitor["name"] == "Janet"
    assert method == "TikTok handle @janetsrilanka"

    by_mention = ad(id="3", landingPageUrl=None, landingDomain=None, brandName=None,
                    adTitle="glow booster facial kit @janetsrilanka")
    competitor, method = tt.match_ad(by_mention, [JANET, GLOW])
    assert competitor["name"] == "Janet"
    assert method == "@mention @janetsrilanka"


def test_the_brand_name_rule_matches_only_when_the_ad_ran_in_lk():
    named = ad(id="4", landingPageUrl="https://example.com/x", landingDomain="example.com",
               brandName="Janet.lk", countryCode="LK", countries=["LK"])
    competitor, method = tt.match_ad(named, [JANET, GLOW])
    assert competitor["name"] == "Janet"
    assert method == "brand name Janet.lk (LK)"

    abroad = ad(id="5", landingPageUrl="https://example.com/x", landingDomain="example.com",
                brandName="Janet.lk", countryCode="US", countries=["US", "CA"])
    assert tt.match_ad(abroad, [JANET, GLOW]) is None

    # The legal tail is dropped on both sides: "Real Cosmetics (Pvt) Ltd" == "realcosmeticsofficialsl".
    legal = ad(id="6", landingPageUrl=None, landingDomain=None,
               brandName="Real Cosmetics (Pvt) Ltd", countryCode="LK", countries=["LK"])
    competitor, method = tt.match_ad(legal, [JANET, REAL])
    assert competitor["name"] == "Real Cosmetics"
    assert method.startswith("brand name Real Cosmetics")


def test_a_generic_one_word_name_needs_a_domain_handle_mention_or_lk():
    # A US ad whose brandName is the generic name is not ours.
    abroad = ad(id="7", landingPageUrl=None, landingDomain=None, brandName="Glow Skin",
                countryCode="US", countries=["US"])
    assert tt.match_ad(abroad, [JANET, GLOW]) is None

    home = ad(id="8", landingPageUrl=None, landingDomain=None, brandName="Glow Skin",
              countryCode="LK", countries=["LK"])
    competitor, _ = tt.match_ad(home, [JANET, GLOW])
    assert competitor["name"] == "Glow Skin"

    # A brand name inside a longer word never matches.
    longer = ad(id="9", landingPageUrl=None, landingDomain=None, brandName="Glow Skinny Lab",
                countryCode="LK", countries=["LK"])
    assert tt.match_ad(longer, [JANET, GLOW]) is None




def test_an_alternate_domain_matches():
    spa = {"name": "Spa Ceylon", "tiktok_handle": "https://www.tiktok.com/@spaceylonofficial",
           "website_domain": "lk.spaceylon.com", "alternate_domains": ["spaceylon.com"]}
    alt = ad(id="10", landingPageUrl="https://www.spaceylon.com/aromatherapy",
             landingDomain="spaceylon.com", brandName=None)
    competitor, method = tt.match_ad(alt, [spa])
    assert competitor["name"] == "Spa Ceylon"
    assert method == "landing domain spaceylon.com"


def test_search_keywords_come_from_the_competitors_table():
    """Name, TikTok handle and domain stem, deduplicated (P5.2 STEP 1a)."""
    assert tt.competitor_search_keywords(JANET) == ["Janet", "janetsrilanka"]
    # The live table holds a typo and a handle that differs from the domain.
    typo = {"name": "Nautral Cosmeitcs", "tiktok_handle": "https://www.tiktok.com/@naturalcosmeticslk",
            "website_domain": "naturalcosmeticslk.com", "alternate_domains": []}
    assert tt.competitor_search_keywords(typo) == ["Nautral Cosmeitcs", "naturalcosmeticslk"]
    watsan = {"name": "watsan.lk", "tiktok_handle": "https://www.tiktok.com/@watsans.com",
              "website_domain": "watsans.lk", "alternate_domains": ["watsans.com"]}
    assert tt.competitor_search_keywords(watsan) == ["watsan.lk", "watsanscom", "watsans"]
    # A domain with a second-level label keeps the brand label, not "com" (and it dedupes
    # against the brand name, which is the same word).
    assert sk.domain_stem("hibeauty.com.lk") == "hibeauty"
    assert tt.competitor_search_keywords(
        {"name": "Hibeauty", "website_domain": "hibeauty.com.lk"}) == ["Hibeauty"]
    # A keyword shorter than four characters is dropped.
    assert tt.competitor_search_keywords({"name": "Spa"}) == []


def test_custom_search_keywords_are_searched_in_addition():
    with_extras = dict(JANET, search_keywords=["Glow Booster Facial Kit", "janet skincare"])
    keywords = tt.competitor_search_keywords(with_extras)
    assert keywords == ["Janet", "janetsrilanka", "Glow Booster Facial Kit", "janet skincare"]
    # A duplicate of the name (different case/spacing) is not searched twice.
    duplicate = dict(JANET, search_keywords=["JANET", "janetsrilanka"])
    assert tt.competitor_search_keywords(duplicate) == ["Janet", "janetsrilanka"]


def test_the_search_input_is_the_manual_search():
    run_input = tt.search_input(["Janet", "janetsrilanka"], period="180", max_items=20)
    assert run_input["keywords"] == ["Janet", "janetsrilanka"]  # batched, one run
    assert run_input["country"] == "Sri Lanka"
    assert run_input["sortBy"] == "for_you"
    assert run_input["period"] == "180"
    assert run_input["maxItems"] == 20
    assert run_input["includeDetails"] is True
    # No industry and no objective filter: the manual search had none.
    assert "industries" not in run_input and "objective" not in run_input


def test_the_first_run_covers_180_days_and_later_runs_30():
    assert tt.window_for("Janet", set()) == "180"
    assert tt.window_for("Janet", {"Janet"}) == "30"
    # A previous successful run names who it covered.
    db = FakeDb(runs=[{"status": "success", "source": "Janet|Blushme", "finished_at": "2026-11-06"}])
    assert tt.already_searched(db) == {"Janet", "Blushme"}
    # A failed run does not advance anybody's window.
    failed = FakeDb(runs=[{"status": "error", "source": "Janet", "finished_at": "2026-11-06"}])
    assert tt.already_searched(failed) == set()



def test_the_brand_search_batches_one_run_per_competitor():
    """4 keywords would be 4 runs; one run per competitor carries them all."""
    calls = []

    def fetch(run_input):
        calls.append(run_input)
        if run_input["keywords"][0] == "Janet":
            return [ad(id="7599993214196383761", landingPageUrl="https://janet.lk/x",
                       landingDomain="janet.lk", brandName=None)], {"cost_usd": 0.025}
        return [ad(id="999", landingPageUrl="https://yesstyle.com/x",
                   landingDomain="yesstyle.com", brandName=None)], {"cost_usd": 0.025}

    db = FakeDb([{"name": "Janet", "platform": "tiktok", "handle": JANET["tiktok_handle"],
                  "profile_url": JANET["tiktok_handle"], "website_domain": "janet.lk",
                  "alternate_domains": [], "search_keywords": []},
                 {"name": "Glow Skin", "platform": "tiktok", "handle": GLOW["tiktok_handle"],
                  "profile_url": GLOW["tiktok_handle"], "website_domain": "glowskinlk.com",
                  "alternate_domains": [], "search_keywords": ["Glow Booster Facial Kit"]}])
    status = tt.search_sweep(db=db, max_items=20, fetch=fetch)
    assert len(calls) == 2  # one run per competitor, not one per keyword
    assert calls[0]["keywords"] == ["Janet", "janetsrilanka"]
    assert calls[1]["keywords"] == ["Glow Skin", "glowskin06", "glowskinlk", "Glow Booster Facial Kit"]
    assert calls[0]["period"] == "180"
    assert status["runs"] == 2
    assert status["keywords"] == 6
    assert status["matched"] == 1  # the unrelated ad is discarded
    assert status["stored"] == 1
    assert status["competitors_with_ads"] == 1
    assert status["per_competitor"]["Janet"]["ads"] == 1
    assert round(status["cost_usd"], 4) == 0.05
    # The run row records who was searched, so the next run can use the 30-day window.
    run_rows = [row for table, row in db.inserts if table == "scraper_runs"]
    assert run_rows and run_rows[0]["source"] == "Janet|Glow Skin"
    assert run_rows[0]["platform"] == tt.RUN_PLATFORM
    assert run_rows[0]["status"] == "success"


def test_the_brand_search_uses_30_days_for_a_competitor_a_run_already_covered():
    periods = {}

    def fetch(run_input):
        periods[run_input["keywords"][0]] = run_input["period"]
        return [], {"cost_usd": 0.005}

    db = FakeDb(
        [{"name": "Janet", "platform": "tiktok", "handle": JANET["tiktok_handle"],
          "profile_url": JANET["tiktok_handle"], "website_domain": "janet.lk",
          "alternate_domains": [], "search_keywords": []},
         {"name": "Glow Skin", "platform": "tiktok", "handle": GLOW["tiktok_handle"],
          "profile_url": GLOW["tiktok_handle"], "website_domain": "glowskinlk.com",
          "alternate_domains": [], "search_keywords": []}],
        runs=[{"status": "success", "source": "Janet", "finished_at": "2026-11-06"}],
    )
    status = tt.search_sweep(db=db, max_items=20, fetch=fetch)
    assert periods == {"Janet": "30", "Glow Skin": "180"}
    assert status["windows"] == {"Janet": "30", "Glow Skin": "180"}


def test_the_budget_cap_is_checked_before_each_run_and_names_who_was_skipped():
    calls = []

    def fetch(run_input):
        calls.append(run_input["keywords"][0])
        return [], {"cost_usd": 0.055}

    db = FakeDb([{"name": name, "platform": "tiktok",
                  "handle": f"https://www.tiktok.com/@{name.lower().replace(' ', '')}",
                  "profile_url": f"https://www.tiktok.com/@{name.lower().replace(' ', '')}",
                  "website_domain": f"{name.lower().replace(' ', '')}.lk",
                  "alternate_domains": [], "search_keywords": []}
                 for name in ("Janet", "Blushme", "Spa Ceylon")])
    # 20 ads cost $0.055 published, so a $0.10 ceiling allows exactly one run.
    status = tt.search_sweep(db=db, max_items=20, budget_usd=0.10, fetch=fetch)
    assert calls == ["Janet"]
    assert status["stopped_early"] is True
    assert status["not_searched"] == ["Blushme", "Spa Ceylon"]
    assert status["cost_usd"] <= 0.10


def test_the_status_line_names_keywords_competitors_and_spend():
    status = {
        "source": tt.SOURCE_LABEL,
        "mode": "brand_search",
        "keywords": 31,
        "competitors_with_ads": 3,
        "cost_usd": 0.42,
        "not_searched": [],
    }
    assert tt.status_line(status) == (
        "TikTok brand search: 31 keywords, 3 competitors with ads, $0.42 spent"
    )
    capped = dict(status, not_searched=["luxessebeauty.lk", "orion xo"])
    assert "2 not searched: luxessebeauty.lk, orion xo" in tt.status_line(capped)
    # The wide sweep keeps its own wording and can be appended.
    wide = dict(status, wide={"source": "SilentFlow", "mode": "wide", "runs": 3, "matched": 2})
    assert tt.status_line(wide).endswith("; SilentFlow: 3 runs, 2 matched")


def test_the_wide_sweep_is_off_by_default_and_runs_only_when_switched_on(monkeypatch):
    monkeypatch.delenv("TIKTOK_ADS_WIDE_SWEEP", raising=False)
    assert tt.wide_sweep_enabled() is False
    monkeypatch.setenv("TIKTOK_ADS_WIDE_SWEEP", "1")
    assert tt.wide_sweep_enabled() is True

    monkeypatch.setenv("TIKTOK_ADS_ENABLED", "1")
    calls = []

    def fetch(run_input):
        calls.append(run_input.get("sortBy"))
        return [], {"cost_usd": 0.0}

    status = tt.sweep_for_check(db=FakeDb(), max_items=20, fetch=fetch)
    assert "for_you" in calls  # the brand search ran
    assert {"reach", "likes", "ctr"} <= set(calls)  # and the wide sweep after it
    assert status["source"] == tt.SOURCE_LABEL
    assert "wide" in status
