"""P8 — Google Ads Transparency matching, idempotency, budget and status."""

from unittest.mock import patch

from competitors import google_ads as g


class _R:
    def __init__(self, data=None):
        self.data = data or []


class _FakeDb:
    def __init__(self, existing=None):
        self.existing = existing or []
        self.upserts = []
        self.updates = []
        self.inserts = []
        self._mode = None
        self._payload = None
        self._values = []
        self._table = ""

    def table(self, name):
        self._table = name
        return self

    def select(self, *_args, **_kwargs):
        self._mode = "select"
        return self

    def eq(self, *_args, **_kwargs):
        return self

    def in_(self, _column, values):
        self._values = values
        return self

    def order(self, *_args, **_kwargs):
        return self

    def limit(self, *_args, **_kwargs):
        return self

    def insert(self, row):
        self._mode = "insert"
        self._payload = row
        return self

    def update(self, row):
        self._mode = "update"
        self._payload = row
        return self

    def upsert(self, rows, **_kwargs):
        self._mode = "upsert"
        self._payload = rows
        return self

    def execute(self):
        if self._mode == "select":
            if self._table == "competitor_ads":
                return _R([{"ad_archive_id": value} for value in self.existing if value in self._values])
            return _R([])
        if self._mode == "insert":
            self.inserts.append(self._payload)
            return _R([{"id": "run-1"}])
        if self._mode == "update":
            self.updates.append(self._payload)
            return _R([])
        if self._mode == "upsert":
            self.upserts.append(self._payload)
            for row in self._payload:
                creative = row.get("ad_archive_id")
                if creative and creative not in self.existing:
                    self.existing.append(creative)
            return _R([])
        return _R([])


TARGETS = [{"name": "Janet", "primary": "janet.lk", "domains": ["janet.lk"]}]
SPA = [{"name": "Spa Ceylon", "primary": "lk.spaceylon.com", "domains": ["lk.spaceylon.com", "spaceylon.com"]}]


def _item(**overrides):
    item = {
        "creativeId": "CR123",
        "advertiserId": "AR123",
        "advertiserName": "Janet",
        "adFormat": "Video",
        "firstShown": "2026-01-01",
        "lastShown": "2026-02-01",
        "daysShown": 31,
        "landingDomain": "janet.lk",
        "adUrl": "https://adstransparency.google.com/advertiser/AR123/creative/CR123?region=LK",
        "headline": "Hello",
        "body": "World",
        "callToAction": "Shop now",
        "shownCountries": ["LK"],
        "platform": "YOUTUBE",
        "imageUrl": None,
        "mediaUrls": [],
        "previewUrl": "https://displayads-formats.googleusercontent.com/preview.js",
        "isVerified": True,
    }
    item.update(overrides)
    return item


def test_domain_and_alternate_domain_match():
    name, method = g._match(_item(advertiserName="Some Legal Entity", landingDomain="janet.lk"), TARGETS)
    assert name == "Janet"
    assert method == "landing_domain=janet.lk"

    name, method = g._match(_item(advertiserName="Spa Ceylon Ayurveda (PVT) Ltd", landingDomain="spaceylon.com"), SPA)
    assert name == "Spa Ceylon"
    assert method == "landing_domain=spaceylon.com"


def test_name_plus_landing_rule():
    name, method = g._match(_item(advertiserName="Janet", landingDomain="janet.lk"), TARGETS)
    assert name == "Janet"
    assert method == "name+landing=janet.lk"


def test_a_different_competitor_using_this_domain_is_discarded():
    name, method = g._match(
        _item(advertiserName="Spa Ceylon Ayurveda (PVT) Ltd", landingDomain="janet.lk"),
        TARGETS,
        TARGETS + SPA,
    )
    assert name is None
    assert method == "reseller_conflict=Spa Ceylon"


def test_payload_stores_every_google_field_and_no_spend_or_impressions():
    payload = g._payload(
        _item(),
        "Janet",
        "name+landing=janet.lk",
        {"videoUrl": "https://www.youtube.com/watch?v=abcdefghijk", "videoDuration": "0:13", "variationsCount": 4},
    )
    assert payload["platform"] == "google"
    assert payload["source"] == "google_ads_transparency"
    assert payload["ad_archive_id"] == "CR123"
    assert payload["ad_format"] == "video"
    assert payload["surface"] == "youtube"
    assert payload["publisher_platforms"] == ["google"]
    assert payload["headline"] == "Hello"
    assert payload["description"] == "World"
    assert payload["landing_url"] == "https://janet.lk"
    assert payload["youtube_video_id"] == "abcdefghijk"
    assert payload["youtube_duration_seconds"] == 13
    assert payload["variations_count"] == 4
    assert payload["regions"] == ["LK"]
    assert payload["first_shown"] == "2026-01-01"
    assert payload["last_shown"] == "2026-02-01"
    assert payload["match_method"] == "name+landing=janet.lk"
    assert payload["reach_estimate"] is None
    assert payload["spend_range"] is None
    assert "https://i.ytimg.com/vi/abcdefghijk/hqdefault.jpg" in payload["image_urls"]


def test_status_line():
    line = g.status_line({"competitors_searched": 3, "with_ads": 2, "spend_usd": 0.0123})
    assert line == "Google ads: 3 competitors searched, 2 with ads, spend $0.0123"


def test_budget_cap_never_starts_the_actor(monkeypatch):
    monkeypatch.setenv("GOOGLE_ADS_BUDGET_USD", "0.0001")
    monkeypatch.setenv("GOOGLE_ADS_ENABLED", "1")
    db = _FakeDb()
    with patch.object(g, "_targets", return_value=TARGETS), \
         patch.object(g, "_token", return_value="token"), \
         patch.object(g, "_client", return_value=object()), \
         patch.object(g, "_call_actor") as actor, \
         patch.object(g, "_video_map", return_value=({}, 0.0, False)), \
         patch.object(g, "cache_post_thumbnail", return_value={}):
        result = g.sweep(db, force=True)
    actor.assert_not_called()
    assert result["spend_usd"] == 0.0
    assert result["competitors_searched"] == 0
    assert "Janet" in result["skipped_competitors"]


def test_repeated_runs_upsert_the_same_creative_id(monkeypatch):
    monkeypatch.setenv("GOOGLE_ADS_BUDGET_USD", "0.50")
    monkeypatch.setenv("GOOGLE_ADS_ENABLED", "1")
    db = _FakeDb()
    with patch.object(g, "_targets", return_value=TARGETS), \
         patch.object(g, "_token", return_value="token"), \
         patch.object(g, "_client", return_value=object()), \
         patch.object(g, "_call_actor", return_value=([_item()], 0.01)), \
         patch.object(g, "_video_map", return_value=({}, 0.0, False)), \
         patch.object(g, "cache_post_thumbnail", return_value={}):
        first = g.sweep(db, force=True)
        second = g.sweep(db, force=True)
    assert first["ads_added"] == 1
    assert second["ads_added"] == 0
    assert second["ads_updated"] == 1
    assert len(db.upserts) == 2
    assert db.upserts[0][0]["ad_archive_id"] == db.upserts[1][0]["ad_archive_id"] == "CR123"
    assert db.upserts[0][0]["platform"] == "google"


def test_empty_results_are_a_clean_status(monkeypatch):
    monkeypatch.setenv("GOOGLE_ADS_BUDGET_USD", "0.50")
    monkeypatch.setenv("GOOGLE_ADS_ENABLED", "1")
    db = _FakeDb()
    with patch.object(g, "_targets", return_value=TARGETS), \
         patch.object(g, "_token", return_value="token"), \
         patch.object(g, "_client", return_value=object()), \
         patch.object(g, "_call_actor", return_value=([], 0.0)), \
         patch.object(g, "_video_map", return_value=({}, 0.0, False)), \
         patch.object(g, "cache_post_thumbnail", return_value={}):
        result = g.sweep(db, force=True)
    assert result["with_ads"] == 0
    assert result["ads_added"] == 0
    assert result["spend_usd"] == 0.0
    assert result["lines"][0].startswith("Google ads: 1 competitors searched, 0 with ads")


def test_disabled_without_force(monkeypatch):
    # The local .env may enable Google ads; this test is about the disabled branch.
    monkeypatch.setattr(g, "enabled", lambda: False)
    result = g.sweep(_FakeDb(), force=False)
    assert result["skipped"] == "GOOGLE_ADS_ENABLED is not 1"
    assert result["lines"] == ["Google ads: disabled"]
