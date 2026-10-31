"""
agents/platform_rules.py  — Phase 5

Per-platform QC thresholds used by visual, audio, and brand agents
when platform parameter is passed.
"""

PLATFORM_RULES: dict[str, dict] = {
    "tiktok": {
        "max_duration_sec": 60,
        "product_intro_warn_after_sec": 5,
        "missing_cta_severity": "recommended",
        "logo_required": True,
        "frame_interval_sec": 3,
    },
    "instagram": {
        "max_duration_sec": 90,
        "product_intro_warn_after_sec": 5,
        "missing_cta_severity": "recommended",
        "logo_required": True,
        "frame_interval_sec": 3,
    },
    "youtube": {
        "max_duration_sec": 1800,       # 30 minutes
        "product_intro_warn_after_sec": 30,
        "missing_cta_severity": "strategic",   # softer on YouTube
        "logo_required": False,          # thumbnails handled separately
        "frame_interval_sec": 30,        # long-form: one frame per 30s
    },
    "facebook": {
        "max_duration_sec": 60,
        "product_intro_warn_after_sec": 5,
        "missing_cta_severity": "recommended",
        "logo_required": True,
        "frame_interval_sec": 3,
    },
}


def get_rules(platform: str) -> dict:
    key = platform.lower()
    base = dict(PLATFORM_RULES.get(key, PLATFORM_RULES["tiktok"]))
    try:
        from agents.rules_lookup import load_rules
        custom_rules = load_rules()
        custom = custom_rules.get("platform_thresholds", {}).get(key)
        if isinstance(custom, dict):
            base.update(custom)
    except Exception:
        pass
    return base
