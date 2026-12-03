from __future__ import annotations

import pymupdf

from export.competitor_report_pdf import (
    SINHALA_PLACEHOLDER,
    build_competitor_report_pdf,
)


def make_17_competitor_report(*, include_own: bool = True, ai_verdict: bool = True) -> dict:
    brands = [
        ("c1", "Spa Ceylon", 1, "up", 0.01, 2, 1, 42.0, True),
        ("c2", "Janet", 2, "new", 0.01, 1, 0, 15.0, False),
        ("c3", "hibeauty.lk", 3, "new", 0.05, 1, 0, 5.0, False),
        ("c4", "essential.lk", 3, "new", 0.01, 1, 0, 14.0, False),
        ("c5", "runrabbit", 3, "new", 0.01, 1, 0, 7.0, False),
        ("c6", "orion xo", 6, "same", 0.02, 1, 0, 4.0, False),
        ("c7", "watsan.lk", 7, "up", 1.26, 0, 0, None, False),
        ("c8", "Real Cosmetics", 8, "new", 0.04, 0, 0, None, False),
        ("c9", "luxessebeauty.lk", 8, "down", 0.0, 1, 0, 10.0, False),
        ("c10", "Glow Skin", 10, "up", None, 0, 0, None, False),
        ("c11", "Cosmetics.lk" if include_own else "Ceylon Care", 11, "up", 0.0, 0, 0, None, False),
        ("c12", "angel beauty", 11, "down", 0.0, 0, 0, None, False),
        ("c13", "Kiki beauty", 11, "new", 0.0, 0, 0, None, False),
        ("c14", "beautyharbour.lk", 11, "up", 0.0, 0, 0, None, False),
        ("c15", "Blushme", 11, "same", 0.0, 0, 0, None, False),
        ("c16", "libertystore.lk", 11, "new", 0.0, 0, 0, None, False),
        ("c17", "Natural Cosmetics", 11, "same", 0.0, 0, 0, None, False),
    ]

    competitors = []
    ranking_rows = []
    per_comp_verdict = []

    for idx, (cid, name, rank, move, growth, active_ads, new_ads, avg_days, has_sinhala) in enumerate(brands):
        is_own = include_own and name == "Cosmetics.lk"
        ranking_rows.append({
            "competitor_id": cid,
            "name": name,
            "is_own": is_own,
            "rank": rank,
            "movement_label": move,
            "values": {
                "followers_growth_pct": growth,
                "active_ads": active_ads,
                "new_ads": new_ads,
                "avg_days_running_active": avg_days,
            },
        })

        # Vary history shapes: multi-day, same-day only, single capture, missing platform.
        if name == "watsan.lk":
            followers = {
                "tiktok": {
                    "latest": 163,
                    "previous": 161,
                    "change_previous": {"absolute": 2, "percent": 1.26},
                    "history": [
                        {"captured_at": "2026-11-19T06:00:00Z", "followers": 159},
                        {"captured_at": "2026-11-26T06:00:00Z", "followers": 161},
                        {"captured_at": "2026-12-03T06:00:00Z", "followers": 163},
                    ],
                },
                "facebook": {
                    "latest": 12400,
                    "previous": 12400,
                    "change_previous": {"absolute": 0, "percent": 0.0},
                    "history": [{"captured_at": "2026-12-03T06:00:00Z", "followers": 12400}],
                },
            }
        elif is_own:
            followers = {
                "tiktok": {
                    "latest": 21500,
                    "previous": 21500,
                    "change_previous": {"absolute": 0, "percent": 0.0},
                    "history": [
                        {"captured_at": "2026-12-03T04:00:00Z", "followers": 21500},
                        {"captured_at": "2026-12-03T08:00:00Z", "followers": 21500},
                        {"captured_at": "2026-12-03T11:00:00Z", "followers": 21500},
                    ],
                },
                "facebook": {
                    "latest": 48852,
                    "previous": 48853,
                    "change_previous": {"absolute": -1, "percent": 0.0},
                    "history": [
                        {"captured_at": "2026-11-19T06:00:00Z", "followers": 48860},
                        {"captured_at": "2026-11-26T06:00:00Z", "followers": 48853},
                        {"captured_at": "2026-12-03T06:00:00Z", "followers": 48852},
                    ],
                },
                "instagram": {
                    "latest": None,
                    "previous": None,
                    "change_previous": {"absolute": None, "percent": None},
                    "history": [],
                },
            }
        elif name == "Glow Skin":
            # Missing TikTok follower value and no Instagram key at all.
            followers = {
                "tiktok": {"latest": None, "previous": None, "change_previous": None, "history": []},
                "facebook": {"latest": 8400, "previous": 8400, "change_previous": {"absolute": 0, "percent": 0.0}, "history": []},
            }
        else:
            base = 10000 + idx * 2500
            delta = 45 if idx == 0 else (-12 if name == "angel beauty" else 0)
            followers = {
                "tiktok": {
                    "latest": base + delta,
                    "previous": base,
                    "change_previous": {"absolute": delta, "percent": round((delta / base) * 100, 2)},
                    "history": [
                        {"captured_at": "2026-11-20T06:00:00Z", "followers": base - 20},
                        {"captured_at": "2026-12-03T06:00:00Z", "followers": base + delta},
                    ],
                },
                "facebook": {
                    "latest": base * 2,
                    "previous": base * 2,
                    "change_previous": {"absolute": 0, "percent": 0.0},
                    "history": [{"captured_at": "2026-12-03T06:00:00Z", "followers": base * 2}],
                },
                "instagram": {
                    "latest": base + 1200,
                    "previous": base + 1200,
                    "change_previous": {"absolute": 0, "percent": 0.0},
                    "history": [{"captured_at": "2026-12-03T06:00:00Z", "followers": base + 1200}],
                },
            }

        detail = []
        if active_ads > 0:
            detail.append({
                "ad_id": f"ad-{cid}-1",
                "start_date": "2026-10-22",
                "days_running": int(avg_days or 10),
                "is_active": True,
                "platforms": ["facebook", "instagram", "audience_network", "whatsapp", "messenger", "threads"],
                "text_excerpt": (
                    "Festive luxury skincare collection now available island-wide with complimentary gift wrapping, "
                    "same-day Colombo delivery and exclusive bundle pricing for loyal customers."
                ),
            })
            if has_sinhala:
                detail.append({
                    "ad_id": f"ad-{cid}-2",
                    "start_date": "2026-11-30",
                    "days_running": 3,
                    "is_active": True,
                    "platforms": ["facebook", "instagram"],
                    "text_excerpt": "අලුත් තුර්මරික් ග්ලෝ සීරම් දැන් ලංකාව පුරා ලබා ගත හැක.",
                })

        competitors.append({
            "competitor_id": cid,
            "name": name,
            "is_own": is_own,
            "capture_count": 20 if idx < 6 else 1,
            "history_state": "comparable" if idx < 6 else "baseline",
            "followers": followers,
            "ads": {
                "active": active_ads,
                "kept": active_ads,
                "new": [f"new-{cid}"] if new_ads else [],
                "rotated_out": [],
                "stopped": [],
                "longest_running": {"days_running": int(avg_days)} if avg_days else {},
                "platforms": ["meta"] if active_ads else [],
                "variants": active_ads * 2,
                "detail": detail,
            },
        })

        per_comp_verdict.append({
            "competitor_id": cid,
            "verdict": f"{name}: {active_ads} active ads, facebook followers -1 to 48852",
            "strengths": ["Consistent Meta creative presence"] if active_ads else [],
            "risks": ["No active ads captured"] if not active_ads else ["Concentrated on Meta"],
        })

    verdict_json = (
        {
            "source": "ai",
            "overall_summary": "Spa Ceylon leads ad longevity at 42 days while watsan.lk recorded the fastest relative TikTok follower gain.",
            "recommended_actions": [
                "Launch a fresh Meta creative series for Cosmetics.lk to close the active-ad gap.",
                "Audit Spa Ceylon's 42-day festive bundle angle and test a comparable offer.",
            ],
            "per_competitor": per_comp_verdict,
        }
        if ai_verdict
        else {
            "source": "rules",
            "overall_summary": "Generated by rules, AI summary unavailable. Spa Ceylon ranks first in the facts.",
            "recommended_actions": ["Run the next check to compare against this capture."],
            "per_competitor": per_comp_verdict,
        }
    )

    return {
        "id": "rep-17-fixture",
        "created_at": "2026-12-03T11:39:00Z",
        "model": "gpt-4o-mini" if ai_verdict else None,
        "status": "ready" if ai_verdict else "ai_unavailable",
        "facts_json": {
            "first_captured_at": "2026-11-04T00:00:00Z",
            "latest_captured_at": "2026-12-03T11:39:00Z",
            "capture_count": 20,
            "history_state": "comparable",
            "ranking": {"rows": ranking_rows, "unranked": []},
            "competitors": competitors,
        },
        "verdict_json": verdict_json,
    }


def test_17_competitor_pdf_meets_page_budget_text_quality_sinhala_margins_and_own_highlight(tmp_path):
    report = make_17_competitor_report(include_own=True, ai_verdict=True)
    out = tmp_path / "report-17.pdf"
    written = build_competitor_report_pdf(report, out)
    raw = written.read_bytes()
    assert raw.startswith(b"%PDF")

    doc = pymupdf.open(str(written))
    try:
        assert 7 <= doc.page_count <= 10, f"expected 7..10 pages for 17 competitors, got {doc.page_count}"

        full_text = []
        for page_index in range(doc.page_count):
            page = doc[page_index]
            text = page.get_text("text")
            full_text.append(text)

            # No legacy wording bugs or clipped fragments on any page.
            assert "Tiktok" not in text
            assert "availabl " not in text.lower()
            assert "not available followers" not in text.lower()
            assert "not available days" not in text.lower()
            assert "facebook followers -1 to 48852" not in text.lower()

            # No text drawn outside the page margins (16mm ~= 45.35pt; allow 3pt tolerance).
            min_x = 13.0 * 72 / 25.4
            max_x = page.rect.width - 13.0 * 72 / 25.4
            for word in page.get_text("words"):
                x0, _y0, x1, _y1 = word[:4]
                assert x0 >= min_x, f"page {page_index + 1} word overflows left margin: {word[4]}"
                assert x1 <= max_x, f"page {page_index + 1} word overflows right margin: {word[4]}"

            # Printable vertical coverage >= 35% on every page except the last.
            if page_index < doc.page_count - 1:
                blocks = page.get_text("blocks")
                body_bottoms = [b[3] for b in blocks if b[3] < page.rect.height - 45]
                assert body_bottoms, f"page {page_index + 1} has no body content"
                used_ratio = max(body_bottoms) / (page.rect.height - 45)
                assert used_ratio >= 0.35, f"page {page_index + 1} is too sparse ({used_ratio:.2%})"

        joined = "\n".join(full_text)
        assert "AI Summary" in joined
        assert "Automatic Summary (rules)" not in joined
        assert "T-11" in joined
        assert "Cosmetics.lk ranks #T-11" not in joined
        assert "Cosmetics.lk ranks T-11 of 17" in joined
        assert "Audience Network" in joined
        assert "Messenger" in joined
        assert "Threads" in joined
        assert "Not enough history yet" in joined
        assert SINHALA_PLACEHOLDER not in joined
        # Real Sinhala Unicode codepoints rendered in the Ads Library.
        assert any("\u0d80" <= ch <= "\u0dff" for ch in joined)

        # Own brand ranking row has bronze_light (#F2E6DA) highlight fill.
        ranking_page = doc[2]
        pix = ranking_page.get_pixmap(dpi=72)
        samples = pix.samples
        bronze_tint_pixels = 0
        for i in range(0, len(samples), pix.n):
            r, g, b = samples[i], samples[i + 1], samples[i + 2]
            if 235 <= r <= 248 and 222 <= g <= 238 and 210 <= b <= 226:
                bronze_tint_pixels += 1
        assert bronze_tint_pixels > 500, "expected bronze highlight on own brand ranking row"
    finally:
        doc.close()


def test_rules_verdict_and_absent_own_brand_render_honestly(tmp_path):
    report = make_17_competitor_report(include_own=False, ai_verdict=False)
    out = tmp_path / "report-rules.pdf"
    build_competitor_report_pdf(report, out)

    doc = pymupdf.open(str(out))
    try:
        joined = "\n".join(doc[i].get_text("text") for i in range(doc.page_count))
        assert "Automatic Summary (rules)" in joined
        assert "AI Summary" not in joined
        assert "Written by AI" not in joined
        assert "Cosmetics.lk ranks" not in joined
    finally:
        doc.close()
