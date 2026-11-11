"""
agents/competitor_classifier.py — v4 Phase 4

Lightweight Gemini caption classifier for scraped posts (own + competitor).
Returns one of: product | trend | educational | testimonial | other

Same taxonomy as agents/classifier.py (video QC classifier), so the
prediction engine's content_type filter is a real like-for-like comparison
across both pools (spec §6.3).
"""

import os

from agents.base import call_gemini

VALID_TYPES = {"product", "trend", "educational", "testimonial", "other"}
VALID_CATEGORIES = {"skincare", "haircare", "makeup", "fragrance", "bodycare", "tools", "general"}

# P18: caption classification is a tiny, latency-sensitive call. 20 posts per account with
# a 60 s ceiling could eat the whole scan, so this stage gets its own (shorter) ceiling.
# P18 STEP 5b: gemini-3.7-flash took up to 17.6 s on the 20-caption sample, so the ceiling
# is 20 s (modestly above the observed maximum) instead of 12 s.
CLASSIFIER_TIMEOUT_MS = int(os.getenv("GEMINI_CLASSIFIER_TIMEOUT_MS", "20000"))

_PROMPT = """You are a social media classifier for Cosmetics.lk.
Classify this post caption into both:
1. content_type (exactly one of: product, trend, educational, testimonial, other)
   - product: showcasing, reviewing, swatching, or selling a specific product
   - trend: riding a viral trend, meme, trending sound, or challenge
   - educational: skincare/makeup tutorials, tips, how-to guides, routine advice, ingredient explanations
   - testimonial: customer reviews, before & after transformations, user stories
   - other: generic lifestyle, announcements, unboxing without detail, or anything not matching above

2. product_category (exactly one of: skincare, haircare, makeup, fragrance, bodycare, tools, general)
   - skincare: cleansers, toners, serums, moisturizers, sunscreens, eye creams, masks, acne treatments
   - haircare: shampoos, conditioners, oils, hair masks, styling products, hair color
   - makeup: foundation, concealer, blush, bronzer, eyeshadow, eyeliner, mascara, lipstick, lip gloss, setting spray
   - fragrance: perfumes, body mists, colognes, scented sprays
   - bodycare: body wash, body lotion, scrubs, hand cream, deodorants
   - tools: makeup brushes, beauty blenders, sponges, curlers, facial rollers, gua sha, hair styling tools
   - general: multiple categories, brand-wide promotions, or general beauty advice not specific to one category

Caption:
\"\"\"{caption}\"\"\"

Return a JSON object with this exact structure:
{{
  "content_type": "product",
  "product_category": "skincare"
}}
"""


def classify_post_caption_full(caption: str | None, usage_out: dict | None = None) -> dict[str, str]:
    default_res = {"content_type": "other", "product_category": "general"}
    if not caption or not str(caption).strip():
        return default_res

    cleaned_caption = str(caption).strip()[:500]

    try:
        prompt = _PROMPT.format(caption=cleaned_caption)
        result = call_gemini(
            prompt, stage="classify", timeout_ms=CLASSIFIER_TIMEOUT_MS, usage_out=usage_out,
        )

        if isinstance(result, dict):
            ctype = str(result.get("content_type") or result.get("category") or "").strip().lower()
            pcat = str(result.get("product_category") or "").strip().lower()

            final_type = ctype if ctype in VALID_TYPES else "other"
            final_cat = pcat if pcat in VALID_CATEGORIES else "general"
            return {"content_type": final_type, "product_category": final_cat}

        return default_res
    except Exception as e:
        print(f"  [competitor_classifier] Classification failed: {e}")
        return default_res


def classify_post_caption(caption: str | None) -> str:
    res = classify_post_caption_full(caption)
    return res.get("content_type", "other")
