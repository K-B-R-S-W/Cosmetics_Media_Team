"""
scrapers/tiktok/hashtag.py

Wraps bellingcat/tiktok-hashtag-analysis to pull trending hashtag post lists.
Install: pip install tiktok-hashtag-analysis

Usage as a Python library - the CLI is also available:
  tiktok-hashtag-analysis --hashtag skincare --number 30

This module calls it programmatically to collect post URLs for a hashtag,
then passes them to downloader.fetch_post() for metadata enrichment.
"""

import json
import os
import subprocess
import tempfile

from scrapers.tiktok.downloader import fetch_post
from worker.subprocess_flags import no_window_creationflags


def fetch_hashtag_via_bellingcat(hashtag: str, n: int = 20) -> list[dict]:
    """
    Uses bellingcat/tiktok-hashtag-analysis to collect post metadata
    for a given hashtag.

    Falls back gracefully if the package is not installed.
    Returns list of normalized scraped_posts dicts.
    """
    try:
        import importlib.util
        if importlib.util.find_spec("tiktok_hashtag_analysis") is None:
            print("  [Bellingcat] tiktok_hashtag_analysis not installed - "
                  "run: pip install tiktok-hashtag-analysis")
            return []
    except ImportError:
        return []

    results = []
    with tempfile.TemporaryDirectory() as tmp_dir:
        output_file = os.path.join(tmp_dir, "output.json")
        cmd = [
            "tiktok-hashtag-analysis",
            "--hashtag", hashtag,
            "--number", str(n),
            "--output", output_file,
            "--json",
        ]
        try:
            subprocess.run(
                cmd, capture_output=True, timeout=120, check=True,
                creationflags=no_window_creationflags(),
            )
            with open(output_file, "r", encoding="utf-8") as f:
                raw_posts = json.load(f)
            for post in raw_posts[:n]:
                url = post.get("webVideoUrl") or post.get("video", {}).get("downloadAddr")
                if url:
                    norm = fetch_post(url)
                    if norm:
                        results.append(norm)
        except subprocess.CalledProcessError as e:
            print(f"  [Bellingcat] hashtag analysis failed for #{hashtag}: {e}")
        except FileNotFoundError:
            # Output file not created - no results
            pass

    return results
