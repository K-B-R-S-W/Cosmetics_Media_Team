"""Read topapi's readme text around the questions that decide the pilot's safety.

The keyword scan in verify_topapi.py flagged "documented" too loosely: a line containing
"duplicates" does not prove the actor de-duplicates ?variant= URLs, and no line proved it
stays on the start domain. This prints the surrounding text verbatim so the report can
quote it instead of paraphrasing a guess.
"""

from __future__ import annotations

import json
import os
import re
import urllib.request
from pathlib import Path

BACKEND = Path(__file__).resolve().parents[4] / "cosmetics-video-qc" / "backend"
API = "https://api.apify.com/v2"
SLUG = "topapi~ecommerce-product-scraper"


def main() -> int:
    from dotenv import load_dotenv

    load_dotenv(BACKEND / ".env")
    secret = (os.getenv("APIFY_API_TOKEN_PRODUCT_INTEL_1") or "").strip()
    request = urllib.request.Request(
        f"{API}/acts/{SLUG}/builds/default",
        headers={"Authorization": f"Bearer {secret}", "Accept": "application/json"},
    )
    with urllib.request.urlopen(request, timeout=40) as response:
        build = json.loads(response.read().decode("utf-8", "replace"))["data"]

    readme = str((build.get("actorDefinition") or {}).get("readme") or "")
    print(f"readme length: {len(readme)} chars")
    print()

    for topic, pattern in (
        ("PRICING / CHARGING", r"pay-per-result|per 1,000|charged|not charged|billing"),
        ("DUPLICATES / VARIANTS", r"duplicat|variant=|distinct"),
        ("DOMAIN / SCOPE", r"domain|same site|off-site|external|stay"),
        ("MAX ITEMS / CAP", r"maxProductResults|maxResultsPerUrl|maximum cost|maxTotalCharge"),
        ("AVAILABILITY / STOCK", r"availability|inStock|stock"),
        ("GTIN / BARCODE / SKU", r"gtin|barcode|sku|mpn"),
    ):
        print("=" * 74)
        print(topic)
        print("=" * 74)
        lines = readme.splitlines()
        shown = 0
        for index, line in enumerate(lines):
            if re.search(pattern, line, re.I):
                start = max(0, index - 1)
                end = min(len(lines), index + 2)
                for context in lines[start:end]:
                    text = context.strip()
                    if text:
                        print(f"  {text[:200]}")
                print("  ---")
                shown += 1
                if shown >= 6:
                    break
        if not shown:
            print("  (no matching line - this cannot be established from the readme)")
        print()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
