"""TEST-ONLY rows for the Social Report tests. Never imported by production code."""

from __future__ import annotations

import random
from datetime import datetime, timedelta, timezone

MONTH = "2026-11"

OWN = [
    {"id": "c-fb", "name": "Cosmetics.lk", "platform": "facebook", "is_own": True},
    {"id": "c-ig", "name": "Cosmetics.lk", "platform": "instagram", "is_own": True},
    {"id": "c-yt", "name": "Cosmetics.lk", "platform": "youtube", "is_own": True},
    {"id": "c-tt", "name": "Cosmetics.lk", "platform": "tiktok", "is_own": True},
    {"id": "c-rival", "name": "Rival", "platform": "instagram", "is_own": False},
]

CAPTIONS = [
    "Glow routine for dry skin 3 easy steps",
    "New arrivals this week - matte lipsticks under Rs. 2,500",
    "How to pick a foundation shade that actually matches your undertone, a long caption that keeps going",
    "Skin care Sale weekend only",
    "ඔබේ සමට ගැලපෙන සුවඳ විලවුන් තෝරාගන්න",
    "Behind the scenes at our Colombo store",
    "Top 5 serums reviewed honestly",
    "Customer favourite: vitamin C brightening serum",
]


def _utc(day: int, hour: int = 10, month: int = 11, year: int = 2026) -> str:
    # Sri Lanka local time hour -> UTC
    local = datetime(year, month, day, hour, 0, tzinfo=timezone(timedelta(hours=5, minutes=30)))
    return local.astimezone(timezone.utc).isoformat()


def snapshots(*, platforms=("facebook", "instagram", "youtube", "tiktok")) -> list[dict]:
    base = {"facebook": 48_200, "instagram": 61_900, "youtube": 12_400, "tiktok": 90_300}
    step = {"facebook": 21, "instagram": 48, "youtube": -2, "tiktok": 133}
    ids = {"facebook": "c-fb", "instagram": "c-ig", "youtube": "c-yt", "tiktok": "c-tt"}
    rows = []
    rng = random.Random(7)
    for platform in platforms:
        # one reading on 28 Oct (the "before the month" reading)
        value = base[platform]
        rows.append({"competitor_id": ids[platform], "platform": platform,
                     "captured_at": _utc(28, 9, month=10), "followers": value})
        for day in range(1, 31):
            if platform == "youtube" and day in (9, 10, 11):
                continue  # a gap: no reading on these days
            value = base[platform] + step[platform] * day + rng.randint(-15, 40)
            rows.append({"competitor_id": ids[platform], "platform": platform,
                         "captured_at": _utc(day, 9), "followers": value})
    return rows


def posts() -> list[dict]:
    rng = random.Random(11)
    out = []
    spec = {
        "facebook": [("reel", 12), ("photo", 4), ("post", 2)],
        "instagram": [("reel", 10), ("carousel", 6), ("photo", 4)],
        "youtube": [("video", 5), ("reel", 4)],
        "tiktok": [("reel", 20)],
    }
    counter = 0
    for platform, formats in spec.items():
        for media, count in formats:
            for i in range(count):
                counter += 1
                day = 1 + (counter * 3 + i) % 30
                non_video = media in ("photo", "carousel", "post")
                views = 0 if non_video else rng.randint(900, 220_000)
                likes = rng.randint(20, 9000)
                out.append({
                    "id": f"{platform}-{counter}",
                    "competitor_name": "Cosmetics.lk",
                    "platform": platform,
                    "post_url": f"https://example.invalid/{platform}/{counter}",
                    "caption": CAPTIONS[counter % len(CAPTIONS)],
                    "hashtags": ["skincare"],
                    "posted_at": _utc(day, rng.choice([8, 13, 19, 22])),
                    "post_date": f"2026-11-{day:02d}",
                    "media_type": media,
                    "views": views,
                    "likes": likes,
                    "comments": rng.randint(0, 400),
                    "shares": rng.randint(0, 300) if platform != "youtube" else 0,
                    "saves": rng.randint(0, 250) if platform == "instagram" else 0,
                    "thumbnail_url": None,
                    "preview_cache_url": None,
                })
    # a couple of last-month posts for the comparison
    for i in range(6):
        out.append({
            "id": f"prev-{i}", "competitor_name": "Cosmetics.lk", "platform": "instagram",
            "post_url": "https://example.invalid/p", "caption": "old", "hashtags": [],
            "posted_at": _utc(5 + i, 12, month=10), "post_date": f"2026-10-{5 + i:02d}",
            "media_type": "reel", "views": 10_000 + i * 500, "likes": 400, "comments": 20,
            "shares": 10, "saves": 5, "thumbnail_url": None, "preview_cache_url": None,
        })
    # someone else's post that must be ignored
    out.append({
        "id": "rival-1", "competitor_name": "Rival", "platform": "instagram",
        "post_url": "https://example.invalid/r", "caption": "rival", "hashtags": [],
        "posted_at": _utc(3, 12), "post_date": "2026-11-03", "media_type": "reel",
        "views": 9_999_999, "likes": 1, "comments": 1, "shares": 1, "saves": 1,
        "thumbnail_url": None, "preview_cache_url": None,
    })
    return out


def inputs(**overrides) -> dict:
    base = {
        "competitors": OWN,
        "snapshots": snapshots(),
        "posts": posts(),
        "targets": [{"account": "Cosmetics.lk", "platform": "instagram", "metric": "followers",
                     "month": "2026-11-01", "target": 65_000}],
        "manual_metrics": [{"platform": "instagram", "account": "Cosmetics.lk", "metric": "reach",
                            "period_start": "2026-11-01", "value": 410_000}],
    }
    base.update(overrides)
    return base


FAKE_NARRATIVE = {
    "headline": "Audience grew on three of four platforms in November 2026.",
    "wins": ["Instagram led growth this month.", "TikTok reels earned the most views."],
    "concerns": ["YouTube lost subscribers during the month."],
    "platform_summaries": [
        {"platform": "instagram", "summary": "Instagram kept growing steadily. Reels again beat other formats."},
    ],
    "post_notes": [],
    "themes": ["Skin care tutorials appear in several top posts."],
    "recommendations": [
        {"action": "Post more reels on Instagram", "reason": "Reels scored highest on average this month."},
        {"action": "Review YouTube upload cadence", "reason": "YouTube subscribers fell this month."},
        {"action": "Test evening slots", "reason": "Evening posts scored above the average."},
    ],
}
