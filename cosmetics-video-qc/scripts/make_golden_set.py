"""P32 STEP 1 - build the 60-caption golden set (labels left blank for the user).

Writes:
  backend/tests/fixtures/golden_captions.json
  backend/tests/fixtures/golden_captions.csv   (id, platform, caption, content_type, product_category)

Requirements enforced by the sampler:
  * 15 captions per platform (facebook, instagram, tiktok, youtube)
  * at least 20 Sinhala or mixed Sinhala-English captions
  * each stored content_type bucket appears at least 5 times (NULL is its own bucket)

Usage:
    python scripts/make_golden_set.py
"""
from __future__ import annotations

import csv
import json
import re
import sys
from collections import Counter
from pathlib import Path

BACKEND = Path(__file__).resolve().parents[1] / "backend"
sys.path.insert(0, str(BACKEND))

from dotenv import load_dotenv  # noqa: E402

load_dotenv(BACKEND / ".env")

from db.client import get_db  # noqa: E402

PLATFORMS = ("facebook", "instagram", "tiktok", "youtube")
PER_PLATFORM = 15
LABEL_BUCKETS = (None, "other", "product", "trend", "educational", "testimonial")
PER_LABEL = 5
SINHALA_TARGET = 20
PAGE = 1000


def page_rows() -> list[dict]:
    rows: list[dict] = []
    start = 0
    while True:
        batch = (
            get_db()
            .table("competitor_posts")
            .select("id,platform,caption,content_type,product_category")
            .order("id")
            .range(start, start + PAGE - 1)
            .execute()
            .data
            or []
        )
        rows.extend(batch)
        if len(batch) < PAGE:
            return rows
        start += PAGE


def is_sinhala(text: str) -> bool:
    return bool(re.search(r"[\u0D80-\u0DFF]", text or ""))


def bucket(value):
    value = (value or "").strip().lower()
    return None if not value else value


def main() -> int:
    rows = [r for r in page_rows() if len(str(r.get("caption") or "").strip()) >= 10]
    by_platform = {p: [r for r in rows if str(r.get("platform") or "").lower() == p] for p in PLATFORMS}

    def label_of(row):
        return bucket(row.get("content_type"))

    def label_counts(items):
        return Counter(label_of(r) for r in items)

    def platform_of(row):
        return str(row.get("platform") or "").lower()

    # 1) exactly 15 per platform, Sinhala first so the 20-caption target is easy.
    selected = []
    chosen = set()
    for platform in PLATFORMS:
        pool = sorted(by_platform[platform], key=lambda r: (not is_sinhala(r.get("caption")), r["id"]))
        for row in pool[:PER_PLATFORM]:
            selected.append(row)
            chosen.add(row["id"])

    def swap(out_row, in_row):
        selected.remove(out_row)
        chosen.discard(out_row["id"])
        selected.append(in_row)
        chosen.add(in_row["id"])

    # 2) repair the per-label quota (>=5 each) without changing platform counts.
    for label in LABEL_BUCKETS:
        while label_counts(selected)[label] < PER_LABEL:
            candidates = [r for r in rows if r["id"] not in chosen and label_of(r) == label]
            swapped = False
            for in_row in candidates:
                platform = platform_of(in_row)
                counts = label_counts(selected)
                outs = [
                    r for r in selected
                    if platform_of(r) == platform and label_of(r) != label and counts[label_of(r)] > PER_LABEL
                ]
                if outs:
                    swap(outs[0], in_row)
                    swapped = True
                    break
            if not swapped:
                break

    # 3) repair the Sinhala/mixed target the same way (label and platform counts preserved).
    while sum(1 for r in selected if is_sinhala(r.get("caption"))) < SINHALA_TARGET:
        candidates = [r for r in rows if r["id"] not in chosen and is_sinhala(r.get("caption"))]
        swapped = False
        for in_row in candidates:
            platform = platform_of(in_row)
            counts = label_counts(selected)
            outs = [
                r for r in selected
                if platform_of(r) == platform and not is_sinhala(r.get("caption"))
                and counts[label_of(r)] > PER_LABEL
            ]
            if outs:
                swap(outs[0], in_row)
                swapped = True
                break
        if not swapped:
            break

    # 4) exactly 60 (platform quotas are already exact; trim any excess defensively).
    while len(selected) > 60:
        selected.pop()
    selected.sort(key=lambda r: (str(r.get("platform")), str(r.get("id"))))
    output = [
        {
            "id": str(row["id"]),
            "platform": str(row.get("platform") or ""),
            "caption": str(row.get("caption") or ""),
            "content_type": "",
            "product_category": "",
        }
        for row in selected
    ]

    fixtures = BACKEND / "tests" / "fixtures"
    fixtures.mkdir(parents=True, exist_ok=True)
    json_path = fixtures / "golden_captions.json"
    csv_path = fixtures / "golden_captions.csv"
    json_path.write_text(json.dumps(output, ensure_ascii=False, indent=1), encoding="utf-8")
    with csv_path.open("w", newline="", encoding="utf-8-sig") as handle:
        writer = csv.DictWriter(handle, fieldnames=["id", "platform", "caption", "content_type", "product_category"])
        writer.writeheader()
        writer.writerows(output)

    print("json", json_path)
    print("csv", csv_path)
    print("count", len(output))
    print("platform", dict(Counter(row["platform"] for row in output)))
    print("sinhala_mixed", sum(1 for row in output if is_sinhala(row["caption"])))
    print("stored_label_buckets", dict(Counter(bucket(row.get("content_type")) for row in selected)))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
