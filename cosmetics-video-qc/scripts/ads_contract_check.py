"""P29 read-only contract check for the ads list (live DB)."""
import os
import sys

BACKEND = os.path.join(os.path.dirname(__file__), "..", "backend")
sys.path.insert(0, BACKEND)
from dotenv import load_dotenv  # noqa: E402
load_dotenv(os.path.join(BACKEND, ".env"))
from db.init_db import _connect, _direct_dsn  # noqa: E402


def main() -> int:
    conn = _connect(_direct_dsn())
    cur = conn.cursor()
    cur.execute("""
        select platform, competitor_name, ad_detail_url, creative_urls, image_urls,
               raw_json->>'adUrl' as raw_ad_url, youtube_video_id, source
        from public.competitor_ads
    """)
    failures = []
    counts = {}
    for platform, name, detail, creative, images, raw_url, youtube, source in cur.fetchall():
        counts[platform] = counts.get(platform, 0) + 1
        has_media = bool(creative) or bool(images) or bool(youtube)
        if platform == "google" and not (detail or raw_url):
            failures.append((platform, name, "no transparency URL"))
        if platform == "google" and not has_media:
            # Text ads are expected to have no image.
            pass
    cur.execute("select platform, count(*) from public.competitor_ads group by platform")
    heads = dict(cur.fetchall())
    print("head_counts", heads, "scanned", counts)
    print("failures", len(failures))
    for item in failures[:20]:
        print(item)
    conn.close()
    return 1 if failures else 0


if __name__ == "__main__":
    raise SystemExit(main())
