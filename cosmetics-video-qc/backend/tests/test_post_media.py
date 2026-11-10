"""P7 STEP 1 — real-shaped post media normalisers and the fill-empty merge."""

from unittest.mock import patch

from competitors import ingest_competitor as ingest
from competitors.apify_client import (
    _normalize_facebook,
    _normalize_instagram,
    _normalize_tiktok,
    _normalize_youtube,
)


def test_tiktok_slideshow_is_a_carousel_with_ordered_images():
    post = _normalize_tiktok({
        "id": "7292710082096221458",
        "text": "CeraVe Acne Control Cleanser #cerave #pimple",
        "createTimeISO": "2023-10-22T09:19:46.000Z",
        "isSlideshow": True,
        "slideshowImageLinks": [
            {"tiktokLink": "https://p16.tiktokcdn.com/slide-1.jpeg", "downloadLink": "https://p16.tiktokcdn.com/slide-1.jpeg"},
            {"tiktokLink": "https://p16.tiktokcdn.com/slide-2.jpeg", "downloadLink": "https://p16.tiktokcdn.com/slide-2.jpeg"},
        ],
        "videoMeta": {"duration": 0, "coverUrl": "https://p16.tiktokcdn.com/slide-1.jpeg"},
        "playCount": 3500000,
        "diggCount": 89200,
        "commentCount": 303,
        "shareCount": 1401,
        "collectCount": 30113,
        "hashtags": [{"name": "cerave"}, {"name": "pimple"}],
        "webVideoUrl": "https://www.tiktok.com/@realcosmeticsofficialsl/video/7292710082096221458",
    }, "Real Cosmetics")
    assert post["media_type"] == "carousel"
    assert post["thumbnail_url"] == "https://p16.tiktokcdn.com/slide-1.jpeg"
    assert post["media_urls"] == [
        "https://p16.tiktokcdn.com/slide-1.jpeg",
        "https://p16.tiktokcdn.com/slide-2.jpeg",
    ]
    assert post["duration_seconds"] is None
    assert post["views"] == 3500000
    assert post["likes"] == 89200
    assert post["saves"] == 30113
    assert post["caption"].startswith("CeraVe")
    assert "cerave" in post["hashtags"]
    assert post["content_type"] is None


def test_tiktok_one_slide_is_a_photo_and_a_video_is_a_reel():
    photo = _normalize_tiktok({
        "text": "single photo",
        "isSlideshow": True,
        "slideshowImageLinks": [{"downloadLink": "https://p16.tiktokcdn.com/one.jpeg"}],
        "videoMeta": {"coverUrl": "https://p16.tiktokcdn.com/one.jpeg"},
        "webVideoUrl": "https://www.tiktok.com/@x/video/1",
    }, "X")
    assert photo["media_type"] == "photo"
    assert photo["media_urls"] == ["https://p16.tiktokcdn.com/one.jpeg"]

    video = _normalize_tiktok({
        "text": "video",
        "isSlideshow": False,
        "videoMeta": {"duration": 29, "coverUrl": "https://p16.tiktokcdn.com/cover.jpeg"},
        "playCount": 912,
        "diggCount": 11,
        "commentCount": 1,
        "shareCount": 0,
        "collectCount": 8,
        "webVideoUrl": "https://www.tiktok.com/@x/video/2",
    }, "X")
    assert video["media_type"] == "reel"
    assert video["duration_seconds"] == 29
    assert video["media_urls"] == []
    assert video["thumbnail_url"] == "https://p16.tiktokcdn.com/cover.jpeg"
    assert video["comments"] == 1
    assert video["shares"] == 0


def test_facebook_posts_reel_has_caption_likes_views_and_thumbnail():
    post = _normalize_facebook({
        "text": "Happy Deepavali!!!\nදීපවාලි වලට මම ready වුනේ මේ විදිහට",
        "url": "https://www.facebook.com/reel/2304733813716711/",
        "time": "2026-11-08T05:00:23.000Z",
        "isVideo": True,
        "likes": 48,
        "reactionLikeCount": 44,
        "shares": 0,
        "comments": 0,
        "videoPostViewCount": 1795,
        "viewsCount": 4098,
        "video": {"playable_duration_in_ms": 7509, "first_frame_thumbnail": "https://scontent.fbcdn.net/frame.jpg"},
        "media": [{"__typename": "Video", "thumbnail": "https://scontent.fbcdn.net/thumb.jpg"}],
    }, "Janet")
    assert post["media_type"] == "reel"
    assert post["caption"].startswith("Happy Deepavali")
    assert post["likes"] == 48
    assert post["views"] == 4098
    assert post["shares"] == 0
    assert post["comments"] == 0
    assert post["thumbnail_url"] == "https://scontent.fbcdn.net/thumb.jpg"
    assert post["duration_seconds"] == 8
    assert post["media_urls"] == []


def test_facebook_reels_fallback_still_keeps_views_thumbnail_and_duration():
    post = _normalize_facebook({
        "topLevelReelUrl": "https://facebook.com/reel/1553630049907952/",
        "shareable_url": "https://www.facebook.com/reel/1553630049907952",
        "text": "",
        "time": "2026-11-09T04:00:32.000Z",
        "playCountRounded": 624,
        "video": {
            "first_frame_thumbnail": "https://scontent.fbcdn.net/frame.jpg",
            "playable_duration_in_ms": 7509,
        },
        "attachments": [{"media": {"__typename": "Video"}}],
    }, "Janet")
    assert post["media_type"] == "reel"
    assert post["caption"] == ""
    assert post["views"] == 624
    assert post["likes"] is None
    assert post["thumbnail_url"] == "https://scontent.fbcdn.net/frame.jpg"
    assert post["duration_seconds"] == 8


def test_facebook_photo_post_keeps_its_image():
    post = _normalize_facebook({
        "text": "Offer post",
        "url": "https://www.facebook.com/JanetSriLanka/posts/1",
        "time": "2026-11-08T09:00:25.000Z",
        "likes": 5,
        "comments": 1,
        "shares": 0,
        "media": [{"__typename": "Photo", "thumbnail": "https://scontent.fbcdn.net/photo.jpg"}],
    }, "Janet")
    assert post["media_type"] == "photo"
    assert post["thumbnail_url"] == "https://scontent.fbcdn.net/photo.jpg"
    assert post["media_urls"] == ["https://scontent.fbcdn.net/photo.jpg"]
    assert post["duration_seconds"] is None


def test_instagram_carousel_uses_the_ordered_images_and_hidden_likes_are_null():
    post = _normalize_instagram({
        "id": "4025823842912185532",
        "shortCode": "DfemXSVFCy8",
        "url": "https://www.instagram.com/p/DfemXSVFCy8/",
        "type": "Sidecar",
        "productType": "carousel_container",
        "caption": "Donate now #MakeTheirJourneyLighter #SpaCeylon",
        "timestamp": "2026-11-08T11:00:02.000Z",
        "displayUrl": "https://cdninstagram.com/one.jpg",
        "images": ["https://cdninstagram.com/one.jpg", "https://cdninstagram.com/two.jpg"],
        "childPosts": [{"displayUrl": "https://cdninstagram.com/one.jpg"}, {"displayUrl": "https://cdninstagram.com/two.jpg"}],
        "likesCount": 1082,
        "commentsCount": 1,
        "videoViewCount": None,
        "hashtags": ["MakeTheirJourneyLighter", "SpaCeylon"],
    }, "Spa Ceylon")
    assert post["media_type"] == "carousel"
    assert post["media_urls"] == ["https://cdninstagram.com/one.jpg", "https://cdninstagram.com/two.jpg"]
    assert post["thumbnail_url"] == "https://cdninstagram.com/one.jpg"
    assert post["duration_seconds"] is None
    assert post["likes"] == 1082
    assert post["comments"] == 1
    assert post["views"] is None


def test_instagram_reel_and_photo():
    reel = _normalize_instagram({
        "id": "3999528039644615253",
        "shortCode": "DeBLY_IO1JV",
        "url": "https://www.instagram.com/p/DeBLY_IO1JV/",
        "type": "Video",
        "productType": "clips",
        "caption": "Kojic Acid #skincare",
        "timestamp": "2026-10-03T04:15:06.000Z",
        "displayUrl": "https://cdninstagram.com/reel.jpg",
        "videoUrl": "https://cdninstagram.com/reel.mp4",
        "videoDuration": 109.8,
        "videoViewCount": None,
        "likesCount": -1,
        "commentsCount": 0,
    }, "hibeauty.lk")
    assert reel["media_type"] == "reel"
    assert reel["duration_seconds"] == 109
    assert reel["likes"] is None
    assert reel["comments"] == 0
    assert reel["views"] is None
    assert reel["thumbnail_url"] == "https://cdninstagram.com/reel.jpg"

    photo = _normalize_instagram({
        "type": "Image",
        "displayUrl": "https://cdninstagram.com/photo.jpg",
        "caption": "photo",
        "url": "https://www.instagram.com/p/photo/",
        "timestamp": "2026-10-01T00:00:00.000Z",
        "likesCount": 0,
    }, "X")
    assert photo["media_type"] == "photo"
    assert photo["media_urls"] == ["https://cdninstagram.com/photo.jpg"]
    assert photo["likes"] == 0


def test_youtube_video_short_and_stream():
    video = _normalize_youtube({
        "id": "abc",
        "url": "https://www.youtube.com/watch?v=abc",
        "title": "Video title",
        "description": "Description #beauty",
        "publishedAt": "2026-10-01T00:00:00Z",
        "duration": "10:15",
        "viewCount": 12000,
        "likesCount": 940,
        "commentsCount": 41,
        "thumbnailUrl": "https://i.ytimg.com/vi/abc/hqdefault.jpg",
        "tags": ["beauty"],
    }, "Spa Ceylon")
    assert video["media_type"] == "video"
    assert video["thumbnail_url"] == "https://i.ytimg.com/vi/abc/hqdefault.jpg"
    assert video["duration_seconds"] == 615
    assert video["views"] == 12000
    assert video["likes"] == 940
    assert video["comments"] == 41

    short = _normalize_youtube({"url": "https://www.youtube.com/shorts/abc", "isShort": True}, "X")
    assert short["media_type"] == "short"
    stream = _normalize_youtube({"url": "https://www.youtube.com/watch?v=abc", "isLive": True}, "X")
    assert stream["media_type"] == "stream"


class _FakeDb:
    def __init__(self, existing=None):
        self.existing = existing or []
        self.updates = []
        self.upserts = []
        self._mode = None
        self._payload = None
        self._values = []

    def table(self, _name):
        return self

    def select(self, *_args, **_kwargs):
        self._mode = "select"
        return self

    def in_(self, _column, values):
        self._values = values
        return self

    def update(self, payload):
        self._mode = "update"
        self._payload = payload
        return self

    def upsert(self, row, **_kwargs):
        self._mode = "upsert"
        self._payload = row
        return self

    def eq(self, *_args, **_kwargs):
        return self

    def execute(self):
        if self._mode == "select":
            return type("R", (), {"data": [r for r in self.existing if r.get("post_url") in self._values]})()
        if self._mode == "update":
            self.updates.append(self._payload)
        if self._mode == "upsert":
            self.upserts.append(self._payload)
        return type("R", (), {"data": []})()


def _existing_row(**overrides):
    row = {
        "id": "old-id",
        "post_url": "https://www.facebook.com/reel/1/",
        "thumbnail_url": None,
        "media_urls": [],
        "media_type": None,
        "preview_cache_key": None,
        "preview_cache_url": None,
        "caption": "",
        "likes": 0,
        "comments": 0,
        "shares": 0,
        "views": 0,
        "saves": 0,
        "duration_seconds": None,
        "content_type": None,
        "product_category": None,
        "hashtags": [],
    }
    row.update(overrides)
    return row


def test_existing_post_gets_only_empty_media_and_counts_filled():
    db = _FakeDb([_existing_row()])
    post = {
        "id": "new-id",
        "platform": "facebook",
        "competitor_name": "Janet",
        "post_url": "https://www.facebook.com/reel/1/",
        "caption": "Happy Deepavali!!!",
        "likes": 48,
        "comments": 0,
        "shares": 0,
        "views": 4098,
        "saves": None,
        "duration_seconds": 8,
        "thumbnail_url": "https://scontent.fbcdn.net/thumb.jpg",
        "media_type": "reel",
        "media_urls": [],
        "hashtags": '["Deepavali"]',
    }
    with patch.object(ingest, "get_db", return_value=db), \
         patch.object(ingest, "cache_post_thumbnail", return_value={
             "preview_cache_key": "competitor-posts/previews/x.jpg",
             "preview_cache_url": "https://storage/x.jpg",
         }):
        added = ingest._insert_posts([post])
    assert added == 0
    assert len(db.updates) == 1
    patch_row = db.updates[0]
    assert patch_row["caption"] == "Happy Deepavali!!!"
    assert patch_row["likes"] == 48
    assert patch_row["views"] == 4098
    assert patch_row["thumbnail_url"] == "https://scontent.fbcdn.net/thumb.jpg"
    assert patch_row["media_type"] == "reel"
    assert patch_row["preview_cache_key"] == "competitor-posts/previews/x.jpg"


def test_existing_post_never_overwrites_a_non_counter_value():
    db = _FakeDb([_existing_row(caption="old caption", likes=5, thumbnail_url="https://old/thumb.jpg")])
    post = {
        "id": "new-id",
        "platform": "facebook",
        "competitor_name": "Janet",
        "post_url": "https://www.facebook.com/reel/1/",
        "caption": "new caption",
        "likes": 48,
        "thumbnail_url": "https://new/thumb.jpg",
        "media_type": "reel",
    }
    with patch.object(ingest, "get_db", return_value=db), \
         patch.object(ingest, "cache_post_thumbnail", return_value={}):
        added = ingest._insert_posts([post])
    assert added == 0
    assert len(db.updates) == 1
    patch_row = db.updates[0]
    # Text and media stay "fill only if empty".
    assert "caption" not in patch_row
    assert "thumbnail_url" not in patch_row
    assert patch_row.get("media_type") == "reel"
    # Growth tracking (P13): the COUNT follows the newest reported value, so 5 -> 48.
    assert patch_row["likes"] == 48


def test_new_post_stores_media_and_cached_thumbnail():
    db = _FakeDb([])
    post = {
        "id": "new-id",
        "platform": "tiktok",
        "competitor_name": "Real Cosmetics",
        "post_url": "https://www.tiktok.com/@x/video/1",
        "caption": "CeraVe",
        "likes": 10,
        "views": 100,
        "thumbnail_url": "https://p16.tiktokcdn.com/slide.jpeg",
        "media_type": "photo",
        "media_urls": ["https://p16.tiktokcdn.com/slide.jpeg"],
        "hashtags": '["cerave"]',
    }
    with patch.object(ingest, "get_db", return_value=db), \
         patch.object(ingest, "cache_post_thumbnail", return_value={
             "preview_cache_key": "competitor-posts/previews/y.jpg",
             "preview_cache_url": "https://storage/y.jpg",
         }):
        added = ingest._insert_posts([post])
    assert added == 1
    row = db.upserts[0]
    assert row["media_type"] == "photo"
    assert row["thumbnail_url"] == "https://p16.tiktokcdn.com/slide.jpeg"
    assert row["media_urls"] == ["https://p16.tiktokcdn.com/slide.jpeg"]
    assert row["preview_cache_key"] == "competitor-posts/previews/y.jpg"
