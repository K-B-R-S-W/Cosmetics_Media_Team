"""P5 STEP 2 — the TikTok organic capture: brand attribution, caption, one row per brand.

The live evidence (T1/P5 STEP 0): the only TikTok organic runs in ``scraper_runs`` were for
the two legacy rows that hold a bare handle (``janetsl``, ``spaceylon``), the 16 correct
rows were created later and never scraped, and every stored caption was empty because the
normaliser read ``desc`` while the actor returns ``text``.
"""

from unittest.mock import patch

from competitors import ingest_competitor as ingest
from competitors.apify_client import _normalize_tiktok, fetch_competitor_posts


class FakeDb:
    """Just enough of the Supabase client for the target query."""

    def __init__(self, rows):
        self.rows = rows

    def table(self, _name):
        return self

    def select(self, *_args, **_kwargs):
        return self

    def eq(self, *_args, **_kwargs):
        return self

    def execute(self):
        return type("R", (), {"data": list(self.rows)})()


def test_the_caption_comes_from_text_not_desc():
    item = {
        "id": "7702032852698926343",
        "text": "Blackheads, be gone! Meet your Medicube routine #skincare #blushme",
        "webVideoUrl": "https://www.tiktok.com/@blushme.lk/video/7702032852698926343",
        "createTimeISO": "2026-10-29T10:21:13.000Z",
        "stats": {"playCount": 733211, "diggCount": 11307, "commentCount": 19, "shareCount": 654},
        "hashtags": [{"hashtagName": "skincare"}, {"hashtagName": "blushme"}],
    }
    post = _normalize_tiktok(item, "Blushme")
    assert post["caption"].startswith("Blackheads, be gone!")
    assert post["competitor_name"] == "Blushme"
    assert post["post_url"].endswith("/7702032852698926343")
    assert post["posted_at"] == "2026-10-29T10:21:13.000Z"
    assert post["views"] == 733211
    assert post["hashtags"] == '["skincare", "blushme"]'


def test_the_caption_falls_back_to_desc_and_a_missing_caption_stays_empty():
    assert _normalize_tiktok({"desc": "legacy field"}, "Blushme")["caption"] == "legacy field"
    assert _normalize_tiktok({}, "Blushme")["caption"] == ""


def test_fetch_competitor_posts_labels_the_brand_not_the_account():
    captured = {}

    def fake_call(workload, actor_id, run_input, run_meta=None):
        captured["input"] = run_input
        return [{
            "id": "1",
            "text": "hello",
            "webVideoUrl": "https://www.tiktok.com/@blushme.lk/video/1",
        }]

    with patch("competitors.apify_client._call_actor_with_failover", side_effect=fake_call):
        posts = fetch_competitor_posts(
            "tiktok", "https://www.tiktok.com/@blushme.lk", 5, competitor_name="Blushme",
        )

    assert captured["input"]["profiles"] == ["@blushme.lk"]
    assert posts[0]["competitor_name"] == "Blushme"


def test_one_target_per_brand_and_platform_and_the_real_link_wins():
    rows = [
        # The stale legacy rows that produced the empty 2026-11-03 runs.
        {"name": "Janet", "platform": "tiktok", "handle": "janetsl", "profile_url": None, "is_active": True},
        {"name": "Spa Ceylon", "platform": "tiktok", "handle": "spaceylon", "profile_url": None, "is_active": True},
        # The correct rows, created later.
        {"name": "Janet", "platform": "tiktok", "handle": "https://www.tiktok.com/@janetsrilanka",
         "profile_url": "https://www.tiktok.com/@janetsrilanka", "is_active": True},
        {"name": "Spa Ceylon", "platform": "tiktok", "handle": "https://www.tiktok.com/@spaceylonofficial",
         "profile_url": "https://www.tiktok.com/@spaceylonofficial", "is_active": True},
        {"name": "Blushme", "platform": "instagram", "handle": "https://www.instagram.com/blushme.lk",
         "profile_url": "https://www.instagram.com/blushme.lk", "is_active": True},
    ]
    with patch.object(ingest, "get_db", return_value=FakeDb(rows)), \
         patch.object(ingest, "_without_own_accounts", side_effect=lambda targets: targets):
        targets = ingest._active_targets()

    by_platform = {(t["name"], t["platform"]): t["handle"] for t in targets}
    assert by_platform == {
        ("Janet", "tiktok"): "https://www.tiktok.com/@janetsrilanka",
        ("Spa Ceylon", "tiktok"): "https://www.tiktok.com/@spaceylonofficial",
        ("Blushme", "instagram"): "https://www.instagram.com/blushme.lk",
    }
    assert len(targets) == 3


def test_ingest_competitor_stores_the_brand_name_on_every_post():
    inserted = []

    class WriteDb:
        def table(self, _name):
            return self

        def upsert(self, rows, **_kwargs):
            inserted.append(rows)
            return self

        def execute(self):
            return type("R", (), {"data": []})()

    with patch.object(ingest, "_is_own_target", return_value=False), \
         patch.object(ingest, "_already_snapshotted_today", return_value=False), \
         patch("competitors.apify_client.fetch_competitor_posts",
               return_value=[{
                   "id": "post-1", "platform": "tiktok", "competitor_name": "Blushme",
                   "post_url": "https://www.tiktok.com/@blushme.lk/video/1",
                   "caption": "hello", "posted_at": "2026-10-29T10:21:13.000Z",
               }]), \
         patch.object(ingest, "get_db", return_value=WriteDb()), \
         patch.object(ingest, "_classify_posts"), \
         patch.object(ingest, "_log_run", return_value="run-1"), \
         patch.object(ingest, "_write_account_snapshot"):
        result = ingest.ingest_competitor(
            "tiktok", "https://www.tiktok.com/@blushme.lk", 5, force=True, competitor_name="Blushme",
        )

    assert result["added"] == 1
    assert inserted[0]["competitor_name"] == "Blushme"
    assert inserted[0]["platform"] == "tiktok"
