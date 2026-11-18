"""P4.2 STEP 2c — the poster cache: what it picks, what it refuses, and that it never raises."""

from __future__ import annotations

from competitors.preview_cache import (
    MAX_PREVIEW_BYTES,
    cache_preview_image,
    is_video_url,
    preview_image_url,
    preview_key,
)

MP4 = "https://video.xx.fbcdn.net/v/t42.1790-2/clip_n.mp4?efg=eyJ2IjoxfQ"
POSTER = "https://scontent.xx.fbcdn.net/v/t39/poster.jpg"
IMAGE = "https://scontent.xx.fbcdn.net/v/t39/image.jpg"


def _ad(**overrides):
    ad = {"ad_archive_id": "12345", "creative_urls": [MP4], "raw_json": {"snapshot": {}}}
    ad.update(overrides)
    return ad


class _Recorder:
    """A download + store pair that records what it was asked to do."""

    def __init__(self, payload=b"jpeg-bytes", content_type="image/jpeg", store_result="default"):
        self.payload = payload
        self.content_type = content_type
        self.store_result = {"preview_cache_key": "k"} if store_result == "default" else store_result
        self.downloaded = []
        self.stored = []

    def download(self, url):
        self.downloaded.append(url)
        if isinstance(self.payload, Exception):
            raise self.payload
        if self.payload is None:
            return None
        return self.payload, self.content_type

    def store(self, data, key, content_type):
        self.stored.append((key, content_type, len(data)))
        return self.store_result


def test_the_video_cover_image_is_the_poster():
    ad = _ad(raw_json={"snapshot": {"videos": [{"videoHdUrl": MP4, "videoPreviewImageUrl": POSTER}]}})
    assert preview_image_url(ad) == POSTER


def test_the_first_real_image_is_used_when_a_video_has_no_cover():
    ad = _ad(raw_json={"snapshot": {"images": [{"originalImageUrl": IMAGE}]}})
    assert preview_image_url(ad) == IMAGE


def test_a_video_url_is_never_a_poster():
    ad = _ad(raw_json={"snapshot": {}}, creative_urls=[MP4])
    assert preview_image_url(ad) is None
    assert is_video_url(MP4) is True
    assert is_video_url(IMAGE) is False


def test_the_resized_image_on_the_item_is_used_last():
    ad = _ad(raw_json={"resizedImageUrl": IMAGE}, creative_urls=[MP4])
    assert preview_image_url(ad) == IMAGE


def test_a_meta_item_nested_one_level_down_is_read():
    # 163 legacy Meta rows stored the normalized row in raw_json and the provider item
    # in raw_json.raw_json; the snapshot image there was previously invisible.
    ad = _ad(raw_json={"raw_json": {"snapshot": {"images": [{"originalImageUrl": IMAGE}]}}})
    assert preview_image_url(ad) == IMAGE
    assert preview_image_url(_ad(raw_json={"raw_json": {"snapshot": {"cards": [{"resizedImageUrl": IMAGE}]}}})) == IMAGE


def test_a_spark_thumbnail_url_is_a_poster():
    ad = _ad(raw_json={"aweme_id": "7703", "thumbnail_url": IMAGE}, creative_urls=[])
    assert preview_image_url(ad) == IMAGE


def test_google_image_url_and_media_urls_are_read():
    ad = _ad(raw_json={"imageUrl": IMAGE}, creative_urls=[])
    assert preview_image_url(ad) == IMAGE
    ad = _ad(raw_json={"mediaUrls": [MP4, IMAGE]}, creative_urls=[])
    assert preview_image_url(ad) == IMAGE


def test_meta_extra_images_and_videos_are_read():
    assert preview_image_url(_ad(
        raw_json={"snapshot": {"extraImages": [{"originalImageUrl": IMAGE}]}},
    )) == IMAGE
    assert preview_image_url(_ad(
        raw_json={"snapshot": {"extraVideos": [{"thumbnail_url": POSTER}]}},
    )) == POSTER


def test_a_successful_cache_stores_the_bytes_under_a_stable_key():
    ad = _ad(raw_json={"snapshot": {"videos": [{"videoPreviewImageUrl": POSTER}]}})
    recorder = _Recorder(store_result={"preview_cache_key": "competitor-ads/previews/x.jpg"})
    result = cache_preview_image(ad, download=recorder.download, store=recorder.store)
    assert recorder.downloaded == [POSTER]
    assert recorder.stored[0][0] == preview_key(ad, POSTER)
    assert recorder.stored[0][1] == "image/jpeg"
    assert result["preview_cache_key"] == "competitor-ads/previews/x.jpg"
    assert result["preview_source_url"] == POSTER


def test_the_key_is_stable_and_namespaced():
    ad = _ad()
    first = preview_key(ad, POSTER)
    assert first == preview_key(ad, POSTER)
    assert first.startswith("competitor-ads/previews/")
    assert first.endswith(".jpg")
    assert preview_key(ad, "https://x/y.png").endswith(".png")


def test_an_expired_link_caches_nothing():
    ad = _ad(raw_json={"snapshot": {"videos": [{"videoPreviewImageUrl": POSTER}]}})
    recorder = _Recorder(payload=None)
    assert cache_preview_image(ad, download=recorder.download, store=recorder.store) == {}
    assert recorder.stored == []


def test_an_oversized_image_is_refused():
    ad = _ad(raw_json={"snapshot": {"videos": [{"videoPreviewImageUrl": POSTER}]}})
    recorder = _Recorder(payload=b"x" * (MAX_PREVIEW_BYTES + 1))
    assert cache_preview_image(ad, download=recorder.download, store=recorder.store) == {}
    assert recorder.stored == []


def test_a_download_error_never_raises_into_the_capture():
    ad = _ad(raw_json={"snapshot": {"videos": [{"videoPreviewImageUrl": POSTER}]}})
    recorder = _Recorder(payload=RuntimeError("network down"))
    assert cache_preview_image(ad, download=recorder.download, store=recorder.store) == {}


def test_a_storage_failure_returns_no_metrics():
    ad = _ad(raw_json={"snapshot": {"videos": [{"videoPreviewImageUrl": POSTER}]}})
    recorder = _Recorder(store_result=None)
    assert cache_preview_image(ad, download=recorder.download, store=recorder.store) == {}


def test_without_storage_configured_nothing_is_downloaded(monkeypatch):
    from storage import s3

    monkeypatch.setattr(s3, "is_configured", lambda: False)
    ad = _ad(raw_json={"snapshot": {"videos": [{"videoPreviewImageUrl": POSTER}]}})
    calls = []
    monkeypatch.setattr("competitors.preview_cache._default_download", lambda url: calls.append(url))
    assert cache_preview_image(ad) == {}
    assert calls == []
