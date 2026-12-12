"""YouTube Data API v3 subscriber reading: fully mocked, no network, no key printed."""

from __future__ import annotations

from competitors import apify_client as ac
from competitors import youtube_channel_api as yt


class _Resp:
    def __init__(self, status=200, body=None):
        self.status_code = status
        self._body = body or {}

    def json(self):
        return self._body


class _Session:
    def __init__(self, resp):
        self.resp = resp
        self.calls = []

    def get(self, url, params=None, timeout=None):
        self.calls.append({"url": url, "params": dict(params or {})})
        return self.resp


def _ok(stats):
    return _Resp(200, {"items": [{"statistics": stats}]})


def test_handle_link_uses_forhandle_and_returns_subscribers():
    session = _Session(_ok({"subscriberCount": "13100000", "videoCount": "409", "hiddenSubscriberCount": False}))
    out = yt.fetch_channel_stats_api("https://www.youtube.com/@LofiGirl", key="k", session=session)
    assert out["followers_count"] == 13100000
    assert out["post_count"] == 409
    assert session.calls[0]["params"]["forHandle"] == "@LofiGirl"
    assert session.calls[0]["params"]["part"] == "statistics"


def test_channel_id_link_uses_id():
    session = _Session(_ok({"subscriberCount": "5", "videoCount": "1"}))
    cid = "UCSJ4gkVC6NrvII8umztf0Ow"
    yt.fetch_channel_stats_api(f"https://www.youtube.com/channel/{cid}", key="k", session=session)
    assert session.calls[0]["params"]["id"] == cid


def test_hidden_count_is_null_with_reason_not_zero():
    session = _Session(_ok({"hiddenSubscriberCount": True, "videoCount": "12"}))
    out = yt.fetch_channel_stats_api("@x", key="k", session=session)
    assert out["followers_count"] is None
    assert out["post_count"] == 12
    assert "hides" in out["reason"]


def test_no_key_or_http_error_or_empty_returns_none_for_fallback():
    assert yt.fetch_channel_stats_api("@x", key="", session=_Session(_ok({}))) is None
    assert yt.fetch_channel_stats_api("@x", key="k", session=_Session(_Resp(403))) is None
    assert yt.fetch_channel_stats_api("@x", key="k", session=_Session(_Resp(200, {"items": []}))) is None
    assert yt.fetch_channel_stats_api("https://youtube.com/a/b/c", key="k", session=_Session(_ok({}))) is None


def test_check_key_statuses_never_echo_the_key():
    secret = "AIza-secret-value"
    assert yt.check_key(secret, session=_Session(_Resp(200, {})))["status"] == "ok"
    quota = _Resp(403, {"error": {"errors": [{"reason": "quotaExceeded"}]}})
    assert yt.check_key(secret, session=_Session(quota))["status"] == "quota"
    assert yt.check_key(secret, session=_Session(_Resp(400, {})))["status"] == "invalid"
    assert yt.check_key("")["status"] == "missing"
    for resp in (_Resp(200), quota, _Resp(400)):
        assert secret not in str(yt.check_key(secret, session=_Session(resp)))


def test_actor_fetch_prefers_the_api_and_skips_apify(monkeypatch):
    monkeypatch.setattr(
        yt, "fetch_channel_stats_api",
        lambda url, **kw: {"followers_count": 42, "post_count": 3, "source": "youtube_data_api"},
    )

    def boom(*a, **k):
        raise AssertionError("Apify must not be called when the API answers")

    monkeypatch.setattr(ac, "_call_actor_with_failover", boom)
    assert ac.fetch_youtube_channel_stats("@x")["followers_count"] == 42


def test_actor_fetch_falls_back_to_apify_when_api_returns_none(monkeypatch):
    monkeypatch.setattr(yt, "fetch_channel_stats_api", lambda url, **kw: None)
    monkeypatch.setattr(
        ac, "_call_actor_with_failover",
        lambda *a, **k: [{"numberOfSubscribers": 7, "channelTotalVideos": 2}],
    )
    assert ac.fetch_youtube_channel_stats("@x")["followers_count"] == 7


def test_custom_url_without_at_sign_resolves_as_a_handle():
    session = _Session(_ok({"subscriberCount": "9", "videoCount": "1"}))
    yt.fetch_channel_stats_api("https://www.youtube.com/CosmeticsBeautyMantra", key="k", session=session)
    assert session.calls[0]["params"]["forHandle"] == "@CosmeticsBeautyMantra"
