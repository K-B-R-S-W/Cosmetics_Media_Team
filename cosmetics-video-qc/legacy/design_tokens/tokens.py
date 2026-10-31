"""
design_tokens/tokens.py

Single source of truth for the "Pigment Lab" palette — a QC bench for
cosmetics media: specimen labels, pigment swatches, lab-report ink on
warm paper. Imported by app.py (on-screen) and export/export_pdf.py
(styled export) so the two never drift out of sync.

Existing keys in COLORS/FONTS are kept stable for export_pdf.py.
New tokens (SPACE, RADIUS, SHADOW, SWATCH, TEXT) are additive.
"""

COLORS = {
    "background": "#FBF8F6",      # slightly warmer white background — the bench
    "surface": "#FFFFFF",
    "surface_sunken": "#F5F0EB",  # inset fill for inputs — receives content
    "divider": "#EDE6E0",
    "ink": "#241E1A",
    "muted": "#8B7F79",
    "faint": "#B3A9A2",           # fourth text tier — disabled / placeholder
    "primary": "#8E2A46",         # deep cosmetic burgundy — the one accent
    "primary_hover": "#7A2039",
    "secondary": "#4C6B5C",       # muted sage green
    "bronze": "#C49A6C",          # matches the logo's gold/bronze
    "bronze_light": "#F2E6DA",    # very subtle golden overlay
    "severity_must_fix": "#B23A2E",
    "severity_recommended": "#B4842F",
    "severity_strategic": "#3A5E82",
}

# Swatch chips — pigment-vial pairing of a light fill with its ink-dark
# label color, one pair per severity/status. Mirrors the "text on tint"
# rule: label color is the darkest step of the same hue as the fill.
SWATCH = {
    "must_fix":    {"fill": "#F5DFDB", "ink": "#8A2A20", "label": "Must fix"},
    "recommended": {"fill": "#F4E7D2", "ink": "#8A611F", "label": "Recommended"},
    "strategic":   {"fill": "#DDE6EE", "ink": "#2B4A66", "label": "Strategic"},
    "pass":        {"fill": "#DEE7E1", "ink": "#33513F", "label": "Pass"},
}

# 4px base unit. Micro = within a control, component = within a card,
# section = between related groups, major = between page areas.
SPACE = {"micro": 4, "xs": 8, "sm": 12, "md": 16, "lg": 24, "xl": 32, "xxl": 48}

# Small radius on small controls, larger on cards — concentric, never mixed.
RADIUS = {"control": 8, "card": 14, "chip": 6}

# One depth strategy: whisper-quiet layered shadows, borders stay near-invisible.
SHADOW = {
    "card": "0 1px 2px rgba(36,30,26,0.04), 0 6px 16px rgba(36,30,26,0.05)",
    "raised": "0 2px 6px rgba(36,30,26,0.06), 0 10px 24px rgba(36,30,26,0.07)",
    "ring": "0 0 0 1px rgba(36,30,26,0.06)",
}

# Four-tier text hierarchy (primary/secondary/tertiary/muted).
TEXT = {
    "primary": COLORS["ink"],
    "secondary": COLORS["muted"],
    "tertiary": "#A79C94",
    "muted": COLORS["faint"],
}

FONTS = {
    "display": "Fraunces",
    "body": "Inter",
    "mono": "IBM Plex Mono",
}