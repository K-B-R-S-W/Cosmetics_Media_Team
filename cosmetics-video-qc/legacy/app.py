"""
app.py — Cosmetic Reel Vault
Streamlit entrypoint — ALL 6 phases wired.

Phase 1: Upload & Analyze (QC pipeline)
Phase 2: Scraper Status (own-account trend data)
Phase 3: Trend/Hashtag/Sound agents surfaced in report
Phase 4: Prediction + Track Actual Performance
Phase 5: Multi-platform selector wired through pipeline
Phase 6: Competitors page + competitor benchmark in report
"""

import os
import uuid
import sqlite3
import json
from datetime import datetime, timezone

import streamlit as st
from dotenv import load_dotenv

load_dotenv()

from design_tokens.tokens import COLORS, FONTS, SPACE, RADIUS, SHADOW, SWATCH, TEXT
from preprocessor.transcribe import transcribe, GroqExhaustedError
from agents.base import GeminiExhaustedError
from agents.judge import build_report
from agents.rules_lookup import load_rules
from context.lookup import get_competitor_context
from export.export_pdf import export_pdf
from export.export_json import export_json
from export.export_csv import export_csv
from db.init_db import init_db
from preprocessor.extract_frames import extract_keyframes
from preprocessor.scene_detect import detect_scenes
from preprocessor.audio_loudness import analyze_loudness
from agents.classifier import classify
from agents.visual import review_visual
from agents.audio import review_audio
from agents.brand import review_brand
from agents.platform_rules import get_rules as get_platform_rules

# Phase 3
from agents.trend import analyze_trends
from agents.hashtag import get_hashtag_recommendations
from agents.sound import get_sound_recommendations

# Phase 4 & 6
from prediction.scorer import predict, save_prediction, predict_for_video
from prediction.feedback import record_actuals, compare as compare_prediction
from prediction.timing import get_timing_fit

PIPELINE_READY = True

# ── Env config ────────────────────────────────────────────────────────────────
RULES_JSON_PATH      = os.getenv("RULES_JSON_PATH",   "rules.json")
DATABASE_PATH        = os.getenv("DATABASE_PATH",      "db/cosmetics_qc.db")
UPLOAD_DIR           = os.getenv("UPLOAD_DIR",         "data/uploads")
EXPORT_DIR           = os.getenv("EXPORT_DIR",         "data/exports")
FRAMES_DIR           = os.getenv("FRAMES_DIR",         "data/frames")
CLASSIFIER_THRESHOLD = float(os.getenv("CLASSIFIER_CONFIDENCE_THRESHOLD", "0.70"))

for d in (UPLOAD_DIR, EXPORT_DIR, FRAMES_DIR):
    os.makedirs(d, exist_ok=True)

init_db(DATABASE_PATH)

# ── Page config ───────────────────────────────────────────────────────────────
st.set_page_config(
    page_title="Cosmetic Reel Vault",
    page_icon="assets/Favicon.png" if os.path.exists("assets/Favicon.png") else "🧴",
    layout="wide",
    initial_sidebar_state="expanded",
)

# ── Google Fonts ──────────────────────────────────────────────────────────────
st.markdown(
    """
    <link rel="preconnect" href="https://fonts.googleapis.com">
    <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
    <link href="https://fonts.googleapis.com/css2?family=Fraunces:ital,opsz,wght@0,9..144,300;0,9..144,600;1,9..144,300&family=IBM+Plex+Mono:wght@400;500&family=Inter:wght@400;500;600&display=swap" rel="stylesheet">
    """,
    unsafe_allow_html=True,
)

# ── Global CSS ────────────────────────────────────────────────────────────────
# Intent: a quality-control bench for cosmetics media — a lab technician
# reviewing footage against a spec sheet, not a marketing dashboard. Feel:
# warm paper + ink, calm and exacting, like a printed inspection report.
# Depth: subtle layered shadows only (no harsh borders). Surfaces: bench
# background -> white card -> sunken input, each a whisper apart. Type:
# Fraunces for report language (headings, the verdict), Inter for UI,
# IBM Plex Mono for anything measured (timestamps, ids, confidence %).
# Spacing: 4px base grid (see design_tokens.SPACE). One accent (burgundy);
# severity is read through swatch chips, not more hues.
st.markdown(
    f"""
    <style>
    :root {{
        --bg: {COLORS['background']};
        --surface: {COLORS['surface']};
        --surface-sunken: {COLORS['surface_sunken']};
        --divider: {COLORS['divider']};
        --ink: {COLORS['ink']};
        --secondary-text: {TEXT['secondary']};
        --tertiary-text: {TEXT['tertiary']};
        --muted-text: {TEXT['muted']};
        --primary: {COLORS['primary']};
        --primary-hover: {COLORS['primary_hover']};
        --bronze: {COLORS['bronze']};
        --radius-control: {RADIUS['control']}px;
        --radius-card: {RADIUS['card']}px;
        --radius-chip: {RADIUS['chip']}px;
        --shadow-card: {SHADOW['card']};
        --shadow-raised: {SHADOW['raised']};
        --shadow-ring: {SHADOW['ring']};
    }}

    html, body, [class*="css"] {{
        font-family: 'Inter', sans-serif;
        background-color: var(--bg);
        color: var(--ink);
        font-size: 15px;
        -webkit-font-smoothing: antialiased;
    }}

    [data-testid="stAppViewContainer"],
    [data-testid="stMain"],
    .stApp {{
        background-color: var(--bg);
    }}
    [data-testid="stHeader"] {{ background-color: transparent; }}

    /* Constrain and center the working column — a report is read, not
       stretched edge-to-edge; the sidebar carries navigation + status. */
    [data-testid="stMain"] .block-container {{
        max-width: 900px;
        padding-top: 2.5rem;
        padding-bottom: 4rem;
    }}

    h1, h2, h3 {{
        font-family: 'Fraunces', serif;
        color: var(--ink);
        letter-spacing: -0.02em;
        text-wrap: balance;
    }}
    p {{ text-wrap: pretty; }}

    /* tabular figures for anything measured, so digits don't jitter */
    .mono, .tabnum {{
        font-family: 'IBM Plex Mono', monospace;
        font-variant-numeric: tabular-nums;
    }}

    /* ── Sidebar — same hue as the bench, not a separate "world" ──────── */
    [data-testid="stSidebar"] {{
        background-color: var(--bg);
        border-right: 1px solid var(--divider);
    }}
    [data-testid="stSidebar"] > div:first-child {{ padding-top: 8px; }}

    .sidebar-logo {{
        display: flex;
        justify-content: center;
        margin-bottom: 4px;
    }}
    .sidebar-logo img {{
        width: 52px;
        height: auto;
    }}
    .sidebar-mark {{
        text-align: center;
        margin-bottom: {SPACE['lg']}px;
    }}
    .sidebar-mark .name {{
        font-family: 'Fraunces', serif;
        font-size: 1.15em;
        font-weight: 600;
        color: var(--ink);
        line-height: 1.15;
        display: block;
    }}
    .sidebar-mark .tag {{
        font-family: 'IBM Plex Mono', monospace;
        font-size: 0.68em;
        letter-spacing: 0.06em;
        text-transform: uppercase;
        color: var(--muted-text);
    }}

    /* Nav — a quiet list, not a form control. Hide the radio circle,
       read selection through a left accent bar + weight, not a bullet. */
    [data-testid="stSidebar"] [data-testid="stWidgetLabel"] {{ display: none; }}
    [data-testid="stSidebar"] .stRadio [role="radiogroup"] {{
        gap: 2px;
    }}
    [data-testid="stSidebar"] .stRadio label {{
        border-radius: var(--radius-control);
        padding: 7px 10px 7px 12px;
        margin: 0;
        border-left: 2px solid transparent;
        transition: background-color 120ms ease-out, border-color 120ms ease-out;
    }}
    [data-testid="stSidebar"] .stRadio label:hover {{
        background-color: var(--surface-sunken);
    }}
    [data-testid="stSidebar"] .stRadio label[data-checked="true"],
    [data-testid="stSidebar"] .stRadio label:has(input:checked) {{
        background-color: var(--surface-sunken);
        border-left-color: var(--primary);
    }}
    [data-testid="stSidebar"] .stRadio label > div:first-child {{
        transform: scale(0.8);
        opacity: 0.35;
    }}
    [data-testid="stSidebar"] .stRadio label p {{
        font-family: 'Inter', sans-serif;
        font-size: 0.9em;
        font-weight: 500;
        color: var(--ink);
    }}

    /* Sidebar stat strip — a spec sheet, not five stacked st.metric boxes */
    .spec-sheet {{
        display: flex;
        flex-direction: column;
        gap: 1px;
        background: var(--divider);
        border-radius: var(--radius-control);
        overflow: hidden;
        border: 1px solid var(--divider);
    }}
    .spec-row {{
        display: flex;
        justify-content: space-between;
        align-items: baseline;
        background: var(--surface);
        padding: 8px 12px;
    }}
    .spec-row .k {{
        font-size: 0.78em;
        color: var(--secondary-text);
        font-weight: 500;
    }}
    .spec-row .v {{
        font-family: 'IBM Plex Mono', monospace;
        font-variant-numeric: tabular-nums;
        font-size: 0.92em;
        font-weight: 600;
        color: var(--ink);
    }}

    /* ── Buttons — one accent, pressed feedback, no drama ─────────────── */
    .stButton > button {{
        background-color: var(--primary);
        color: white;
        border: none;
        border-radius: var(--radius-control);
        font-family: 'Inter', sans-serif;
        font-weight: 600;
        font-size: 0.92em;
        padding: 0.5rem 1.4rem;
        box-shadow: var(--shadow-card);
        transition: background-color 140ms ease-out, transform 100ms ease-out, box-shadow 140ms ease-out;
    }}
    .stButton > button:hover {{
        background-color: var(--primary-hover);
        box-shadow: var(--shadow-raised);
    }}
    .stButton > button:active {{ transform: scale(0.97); }}
    .stButton > button[kind="secondary"] {{
        background-color: var(--surface);
        color: var(--ink);
        border: 1px solid var(--divider);
        box-shadow: none;
    }}
    .stButton > button[kind="secondary"]:hover {{ background-color: var(--surface-sunken); }}

    /* ── File uploader — the intake tray ───────────────────────────────── */
    [data-testid="stFileUploader"] {{
        background: var(--surface);
        border: 1.5px dashed var(--divider);
        border-radius: var(--radius-card);
        padding: {SPACE['lg']}px;
        transition: border-color 140ms ease-out;
    }}
    [data-testid="stFileUploader"]:hover {{ border-color: var(--bronze); }}
    [data-testid="stFileUploader"] section {{ background: transparent; }}
    [data-testid="stFileUploader"] button {{
        border-radius: var(--radius-control) !important;
    }}

    /* Inputs — sunken, not lighter than the page */
    .stTextInput input, .stNumberInput input, .stTextArea textarea,
    div[data-baseweb="select"] > div {{
        background-color: var(--surface-sunken) !important;
        border: 1px solid var(--divider) !important;
        border-radius: var(--radius-control) !important;
    }}

    /* ── Status banner — the one focal point of a report ───────────────── */
    .status-banner {{
        background: var(--surface);
        border-radius: var(--radius-card);
        padding: {SPACE['lg']}px {SPACE['xl']}px;
        margin-bottom: {SPACE['lg']}px;
        box-shadow: var(--shadow-card);
    }}
    .status-banner .verdict {{
        font-family: 'Fraunces', serif;
        font-size: 1.7em;
        font-weight: 600;
        letter-spacing: -0.01em;
        margin: 0;
    }}
    .status-banner .verdict-label {{
        font-family: 'IBM Plex Mono', monospace;
        font-size: 0.62em;
        letter-spacing: 0.08em;
        text-transform: uppercase;
        color: var(--secondary-text);
        font-weight: 500;
        display: block;
        margin-bottom: 2px;
    }}
    .status-banner .tally {{
        display: flex;
        gap: {SPACE['sm']}px;
        margin-top: {SPACE['md']}px;
        flex-wrap: wrap;
    }}

    /* ── Swatch chips — the signature: a pigment-vial tag, not an emoji ── */
    .swatch {{
        display: inline-flex;
        align-items: center;
        gap: 6px;
        border-radius: var(--radius-chip);
        padding: 3px 9px 3px 7px;
        font-size: 0.78em;
        font-weight: 600;
        line-height: 1.5;
        white-space: nowrap;
    }}
    .swatch .dab {{
        width: 7px;
        height: 7px;
        border-radius: 2px;
        display: inline-block;
    }}
    .swatch .count {{
        font-family: 'IBM Plex Mono', monospace;
        font-variant-numeric: tabular-nums;
        font-weight: 600;
        margin-right: 1px;
    }}

    /* ── Finding cards — a spec-sheet row, hierarchy through weight ─────── */
    .finding-card {{
        border-radius: var(--radius-card);
        padding: 14px {SPACE['lg']}px;
        margin-bottom: 10px;
        background: var(--surface);
        box-shadow: var(--shadow-ring);
        border-left: 3px solid;
        transition: box-shadow 140ms ease-out;
    }}
    .finding-card:hover {{ box-shadow: var(--shadow-ring), var(--shadow-card); }}
    .finding-card.must_fix    {{ border-left-color: {COLORS['severity_must_fix']}; }}
    .finding-card.recommended {{ border-left-color: {COLORS['severity_recommended']}; }}
    .finding-card.strategic   {{ border-left-color: {COLORS['severity_strategic']}; }}

    .finding-title {{
        font-weight: 600;
        font-size: 0.95em;
        color: var(--ink);
        display: flex;
        justify-content: space-between;
        align-items: baseline;
        gap: 10px;
    }}
    .finding-desc {{
        color: var(--secondary-text);
        font-size: 0.87em;
        line-height: 1.5;
        margin-top: 4px;
    }}
    .finding-meta {{
        display: flex;
        align-items: center;
        gap: 8px;
        flex-shrink: 0;
    }}

    /* Quiet specimen-label tag for agent/phase provenance — mono, small,
       never competing with the finding title for attention */
    .lot-tag {{
        display: inline-block;
        font-family: 'IBM Plex Mono', monospace;
        font-size: 0.64em;
        letter-spacing: 0.04em;
        padding: 2px 7px;
        border-radius: var(--radius-chip);
        background: var(--surface-sunken);
        color: var(--tertiary-text);
        text-transform: uppercase;
    }}

    /* Section labels above finding groups */
    .section-label {{
        font-family: 'IBM Plex Mono', monospace;
        font-size: 0.72em;
        letter-spacing: 0.07em;
        text-transform: uppercase;
        font-weight: 500;
        margin: {SPACE['lg']}px 0 {SPACE['xs']}px;
        display: flex;
        align-items: center;
        gap: 8px;
    }}

    /* Filmstrip */
    .filmstrip-wrap {{
        background: var(--surface);
        border-radius: var(--radius-card);
        padding: {SPACE['sm']}px;
        margin-bottom: {SPACE['lg']}px;
        box-shadow: var(--shadow-ring);
    }}
    .filmstrip-img-row {{ display: flex; gap: 6px; overflow-x: auto; }}
    .filmstrip-img-row img {{
        height: 76px;
        width: auto;
        border-radius: 6px;
        outline: 1px solid rgba(36,30,26,0.08);
        outline-offset: -1px;
        flex-shrink: 0;
    }}

    /* Page eyebrow — replaces emoji-prefixed <h1> headers on inner pages */
    .page-eyebrow {{
        font-family: 'IBM Plex Mono', monospace;
        font-size: 0.72em;
        letter-spacing: 0.08em;
        text-transform: uppercase;
        color: var(--secondary-text);
        margin-bottom: 2px;
    }}

    hr {{ border-color: var(--divider) !important; }}
    </style>
    """,
    unsafe_allow_html=True,
)

# ─────────────────────────────────────────────────────────────────────────────
# DB helpers
# ─────────────────────────────────────────────────────────────────────────────

def _save_report_to_db(video_path: str, filename: str, report: dict, platform: str = "tiktok"):
    conn = sqlite3.connect(DATABASE_PATH)
    try:
        vid_id = report["video_id"]
        conn.execute(
            """INSERT OR IGNORE INTO videos
               (id, filename, file_path, duration_sec, platform_target, status)
               VALUES (?,?,?,?,?,?)""",
            (vid_id, filename, video_path, report.get("duration_sec", 0), platform, "complete"),
        )
        cls = report["classification"]
        conn.execute(
            """INSERT OR IGNORE INTO classifications
               (id, video_id, content_type, confidence, needs_manual_review, raw_model_output)
               VALUES (?,?,?,?,?,?)""",
            (str(uuid.uuid4()), vid_id, cls["content_type"],
             cls["confidence"], int(cls.get("needs_manual_review", False)),
             json.dumps(cls)),
        )
        for f in report["findings"]:
            conn.execute(
                """INSERT OR IGNORE INTO findings
                   (id, video_id, agent, severity, timestamp_start_sec,
                    timestamp_end_sec, title, description)
                   VALUES (?,?,?,?,?,?,?,?)""",
                (f.get("id", str(uuid.uuid4())), vid_id, f.get("agent", "visual"),
                 f["severity"], f.get("timestamp_start_sec"), f.get("timestamp_end_sec"),
                 f["title"], f["description"]),
            )
        counts = report["counts"]
        conn.execute(
            """INSERT OR IGNORE INTO reports
               (id, video_id, overall_status,
                finding_count_must_fix, finding_count_recommended, finding_count_strategic,
                context_summary, rules_json_sha)
               VALUES (?,?,?,?,?,?,?,?)""",
            (str(uuid.uuid4()), vid_id, report["overall_status"],
             counts["must_fix"], counts["recommended"], counts["strategic"],
             None, report.get("rules_json_sha")),
        )
        conn.commit()
    finally:
        conn.close()


# ─────────────────────────────────────────────────────────────────────────────
# Pipeline (all phases)
# ─────────────────────────────────────────────────────────────────────────────

def run_pipeline(video_path: str, filename: str, platform: str = "tiktok") -> dict:
    video_id = str(uuid.uuid4())
    platform_rules = get_platform_rules(platform)

    with st.status("Analyzing video…", expanded=True) as status:

        # ── Phase 1: Preprocessor ────────────────────────────────────────────
        st.write("Extracting keyframes…")
        keyframes = extract_keyframes(video_path)
        scenes    = detect_scenes(video_path)

        st.write("Transcribing audio…")
        transcript_result = transcribe(video_path)

        st.write("Measuring audio loudness…")
        loudness = analyze_loudness(video_path)

        st.write("Classifying content…")
        classification = classify(keyframes, transcript_result["text"])
        content_type   = classification["content_type"]

        # ── Phase 1: Core QC agents ──────────────────────────────────────────
        st.write("Running QC agents — visual, audio, brand…")
        rules    = load_rules(RULES_JSON_PATH)
        findings: list[dict] = []
        findings += review_visual(keyframes, content_type)["findings"]
        findings += review_audio(transcript_result, loudness, content_type)["findings"]
        findings += review_brand(keyframes, transcript_result["text"], rules)["findings"]

        # ── Phase 3: Trend / Hashtag / Sound agents ──────────────────────────
        st.write("Running trend & hashtag agents…")
        findings += analyze_trends(DATABASE_PATH, content_type, platform)["findings"]
        findings += get_hashtag_recommendations(DATABASE_PATH, platform, content_type)["findings"]
        if platform == "tiktok":
            findings += get_sound_recommendations(DATABASE_PATH, content_type, platform)["findings"]

        # ── Phase 6: Competitor context ──────────────────────────────────────
        competitor_ctx = get_competitor_context(DATABASE_PATH, content_type, platform)
        if competitor_ctx.get("pool_size", 0) > 0:
            findings.append({
                "agent": "context",
                "title": "Competitor benchmark",
                "description": competitor_ctx["summary"],
                "severity": "strategic",
                "timestamp_start_sec": None,
                "timestamp_end_sec": None,
            })

        # ── Phase 6: Multi-platform Prediction Engine (spec §7) ───────────────
        st.write("Running multi-platform prediction engine…")
        predictions = predict_for_video(
            content_type=content_type,
            platforms=["instagram", "tiktok", "youtube"],
            posting_time=None,
            db_path=DATABASE_PATH,
            judge_findings=findings,
        )
        for p_name, p_res in predictions.items():
            if p_res.get("own", {}).get("sufficient"):
                findings.append({
                    "agent": "prediction",
                    "title": f"Engagement prediction ({p_name.title()})",
                    "description": p_res["own"]["summary"],
                    "severity": "strategic",
                    "timestamp_start_sec": None,
                    "timestamp_end_sec": None,
                    "raw_model_output": json.dumps(p_res),
                })

        # ── Judge ────────────────────────────────────────────────────────────
        st.write("Building report…")
        report = build_report(
            video={"id": video_id, "filename": filename,
                   "duration_sec": transcript_result.get("duration_sec", 0)},
            classification=classification,
            all_findings=findings,
            rules_json_path=RULES_JSON_PATH,
        )

        report["_keyframes"]   = keyframes
        report["_video_path"]  = video_path
        report["_platform"]    = platform
        report["_predictions"] = predictions
        report["_prediction"]  = predictions.get(platform, {})

        status.update(label="✅ Analysis complete", state="complete")

    _save_report_to_db(video_path, filename, report, platform)

    # Phase 6: persist predictions per platform
    for p_name, p_res in predictions.items():
        save_prediction(DATABASE_PATH, video_id, p_res)

    return report


# ─────────────────────────────────────────────────────────────────────────────
# Page — Settings (v4 Phase 3)
# ─────────────────────────────────────────────────────────────────────────────

def render_settings_page():
    st.markdown(
        "<span class='page-eyebrow'>Configuration</span><h1 style='margin:0'>Settings</h1>",
        unsafe_allow_html=True,
    )

    import pandas as pd

    conn = sqlite3.connect(DATABASE_PATH)
    conn.row_factory = sqlite3.Row

    # ── Competitor list ────────────────────────────────────────────────
    st.markdown("<div class='section-label'>Competitor list</div>", unsafe_allow_html=True)
    st.caption(
        "Add, edit, or deactivate competitors here — this is the single source of "
        "truth for which accounts the scraper hits (Scraper Status / Competitors "
        "pages). A handle left blank simply gets skipped by that platform's scraper."
    )
    try:
        competitors = conn.execute(
            "SELECT id, name, instagram_handle, tiktok_handle, facebook_url, active "
            "FROM competitors ORDER BY name"
        ).fetchall()
    except Exception as e:
        competitors = []
        st.error(f"Could not load competitors: {e}")

    comp_df = pd.DataFrame(
        [dict(row) for row in competitors],
        columns=["id", "name", "instagram_handle", "tiktok_handle", "facebook_url", "active"],
    )
    comp_df["active"] = comp_df["active"].astype(bool)

    edited_df = st.data_editor(
        comp_df,
        column_config={
            "id": None,  # hidden — used internally to diff on save
            "name": st.column_config.TextColumn("Name", required=True),
            "instagram_handle": st.column_config.TextColumn("Instagram handle"),
            "tiktok_handle": st.column_config.TextColumn("TikTok handle"),
            "facebook_url": st.column_config.TextColumn("Facebook URL (manual only)"),
            "active": st.column_config.CheckboxColumn("Active"),
        },
        num_rows="dynamic",
        use_container_width=True,
        hide_index=True,
        key="competitors_editor",
    )

    if st.button("Save competitor list", type="primary"):
        try:
            existing_ids = {row["id"] for row in competitors}
            edited_ids = set(edited_df["id"].dropna())

            # Deletes — rows removed via the editor's built-in delete control
            for deleted_id in existing_ids - edited_ids:
                conn.execute("DELETE FROM competitors WHERE id = ?", (deleted_id,))

            # Updates + inserts — st.data_editor returns the full edited
            # frame, not a delta, so diff by id (blank id => new row).
            for _, row in edited_df.iterrows():
                if not str(row.get("name") or "").strip():
                    continue  # skip fully-blank new rows
                if row.get("id") and row["id"] in existing_ids:
                    conn.execute(
                        """UPDATE competitors
                           SET name=?, instagram_handle=?, tiktok_handle=?,
                               facebook_url=?, active=?
                           WHERE id=?""",
                        (row["name"], row.get("instagram_handle") or None,
                         row.get("tiktok_handle") or None, row.get("facebook_url") or None,
                         bool(row["active"]), row["id"]),
                    )
                else:
                    conn.execute(
                        """INSERT INTO competitors
                           (id, name, instagram_handle, tiktok_handle, facebook_url, active)
                           VALUES (?,?,?,?,?,?)""",
                        (str(uuid.uuid4()), row["name"], row.get("instagram_handle") or None,
                         row.get("tiktok_handle") or None, row.get("facebook_url") or None,
                         bool(row["active"])),
                    )
            conn.commit()
            st.success("Competitor list saved.")
            st.rerun()
        except Exception as e:
            st.error(f"Save failed: {e}")
            st.exception(e)

    st.divider()

    # ── Own account handles ────────────────────────────────────────────
    st.markdown("<div class='section-label'>Own account handles</div>", unsafe_allow_html=True)
    st.caption(
        "Editable here instead of buried in scrapers/config.py — the own-account "
        "scraper (Scraper Status page) reads these at run time."
    )
    try:
        own_rows = {
            r["platform"]: r["handle"]
            for r in conn.execute("SELECT platform, handle FROM own_account_config").fetchall()
        }
    except Exception:
        own_rows = {}

    col1, col2 = st.columns(2)
    ig_handle = col1.text_input("Instagram handle", value=own_rows.get("instagram") or "", key="own_ig_handle")
    tt_handle = col2.text_input("TikTok handle", value=own_rows.get("tiktok") or "", key="own_tt_handle")

    if st.button("Save own account handles"):
        try:
            for platform, handle in [("instagram", ig_handle.strip()), ("tiktok", tt_handle.strip())]:
                conn.execute(
                    """INSERT INTO own_account_config (id, platform, handle, updated_at)
                       VALUES (?, ?, ?, datetime('now'))
                       ON CONFLICT(platform) DO UPDATE SET
                           handle=excluded.handle, updated_at=excluded.updated_at""",
                    (str(uuid.uuid4()), platform, handle or None),
                )
            conn.commit()
            st.success("Own account handles saved.")
            st.rerun()
        except Exception as e:
            st.error(f"Save failed: {e}")
            st.exception(e)

    conn.close()


# ─────────────────────────────────────────────────────────────────────────────
# Sidebar
# ─────────────────────────────────────────────────────────────────────────────

# No emoji — the nav reads through weight, an accent bar, and plain words.
PAGES = [
    "Upload & Analyze",
    "Settings",
    "Scraper Status",
    "Competitors",
    "Predict / What-if",
]


def render_sidebar():
    with st.sidebar:
        # Display the logo in the sidebar — embedded as base64 (same pattern
        # as _img_b64 used for filmstrip keyframes), since Streamlit doesn't
        # serve local project files as static assets via a plain <img src=...>
        # path. Skips silently if assets/logo.png isn't present.
        logo_b64 = _img_b64("assets/logo.png")
        if logo_b64:
            st.markdown(
                f"<div class='sidebar-logo'>"
                f"<img src='data:image/png;base64,{logo_b64}' alt='' />"
                f"</div>",
                unsafe_allow_html=True,
            )
        st.markdown(
            "<div class='sidebar-mark'>"
            "<span class='name'>Cosmetic Reel Vault</span>"
            "<span class='tag'>Cosmetics.lk &middot; Media QC bench</span>"
            "</div>",
            unsafe_allow_html=True,
        )

        page = st.radio("Navigate", PAGES, label_visibility="collapsed")
        st.divider()

        try:
            conn = sqlite3.connect(DATABASE_PATH)
            n_videos    = conn.execute("SELECT COUNT(*) FROM videos").fetchone()[0]
            n_reports   = conn.execute("SELECT COUNT(*) FROM reports").fetchone()[0]
            n_scraped   = conn.execute("SELECT COUNT(*) FROM scraped_posts").fetchone()[0]
            n_comp      = conn.execute("SELECT COUNT(*) FROM competitor_posts").fetchone()[0]
            conn.close()
            rows = "".join(
                f"<div class='spec-row'><span class='k'>{k}</span>"
                f"<span class='v'>{v:,}</span></div>"
                for k, v in [
                    ("Videos analyzed", n_videos),
                    ("Reports generated", n_reports),
                    ("Scraped posts", n_scraped),
                    ("Competitor posts", n_comp),
                ]
            )
            st.markdown(f"<div class='spec-sheet'>{rows}</div>", unsafe_allow_html=True)
        except Exception:
            pass

    return page


# ─────────────────────────────────────────────────────────────────────────────
# Screen 1 — Upload & Analyze (Phase 1 + 5)
# ─────────────────────────────────────────────────────────────────────────────

def render_upload_screen():
    st.markdown(
        f"<span class='page-eyebrow'>Intake</span>"
        f"<h1 style='margin:0 0 4px'>Submit a video for QC</h1>"
        f"<p style='color:{TEXT['secondary']};margin:0;max-width:52ch'>"
        f"Upload a cut and get a spec-checked report — visual, audio and brand review, "
        f"plus trend and engagement context — before it goes out the door.</p>",
        unsafe_allow_html=True,
    )
    st.write("")

    # Phase 5: Platform selector
    platform = st.selectbox(
        "Platform",
        ["tiktok", "instagram", "youtube", "facebook"],
        format_func=lambda p: {"tiktok": "TikTok", "instagram": "Instagram",
                               "youtube": "YouTube", "facebook": "Facebook"}[p],
    )

    platform_rules = get_platform_rules(platform)
    max_sec = platform_rules["max_duration_sec"]
    accept_types = ["mp4", "mov"] if max_sec <= 90 else ["mp4", "mov", "avi", "mkv"]

    uploaded = st.file_uploader(
        f"Drag & drop your video ({', '.join('.' + t for t in accept_types)} — max {max_sec//60}m)",
        type=accept_types,
    )

    analyze_btn = st.button(
        "Analyze video",
        type="primary",
        disabled=(uploaded is None or not PIPELINE_READY),
    )

    if uploaded and analyze_btn:
        video_path = os.path.join(UPLOAD_DIR, uploaded.name)
        with open(video_path, "wb") as f:
            f.write(uploaded.getbuffer())
        try:
            report = run_pipeline(video_path, uploaded.name, platform)
            st.session_state["report"]  = report
            st.session_state["screen"] = "report"
            st.rerun()
        except GeminiExhaustedError as e:
            st.error(f"All Gemini accounts are rate-limited. Add another `GEMINI_API_KEY_n` to `.env`.\n\n`{e}`")
        except GroqExhaustedError as e:
            st.error(f"All Groq accounts are rate-limited. Add another `GROQ_API_KEY_n` to `.env`.\n\n`{e}`")
        except Exception as e:
            st.error(f"Pipeline error: `{e}`")
            st.exception(e)


# ─────────────────────────────────────────────────────────────────────────────
# Screen 2 — Report (Phases 1, 3, 4, 6)
# ─────────────────────────────────────────────────────────────────────────────

_SEVERITY_LABEL = {"must_fix": "Must fix", "recommended": "Recommended improvement", "strategic": "Strategic suggestion"}
_STATUS_COLOR   = {
    "must_fix":    COLORS["severity_must_fix"],
    "recommended": COLORS["severity_recommended"],
    "strategic":   COLORS["severity_strategic"],
    "pass":        COLORS["secondary"],
}


def _swatch(sev: str, count=None) -> str:
    """A pigment-swatch chip: filled tint + ink-dark label. Signature
    element replacing the old emoji-based severity indicators."""
    s = SWATCH.get(sev, {"fill": COLORS["surface_sunken"], "ink": COLORS["muted"], "label": sev.title()})
    count_html = f"<span class='count'>{count}</span>" if count is not None else ""
    return (
        f"<span class='swatch' style='background:{s['fill']};color:{s['ink']}'>"
        f"{count_html}<span class='dab' style='background:{s['ink']}'></span>{s['label']}</span>"
    )


def _fmt_ts(sec):
    if sec is None:
        return ""
    return f"{int(sec // 60)}:{int(sec % 60):02d}"


def _img_b64(path: str) -> str:
    import base64
    try:
        with open(path, "rb") as f:
            return base64.b64encode(f.read()).decode()
    except Exception:
        return ""


def render_filmstrip(keyframes, findings, duration_sec):
    if not keyframes:
        return

    def _kf_img_tag(kf):
        b64  = _img_b64(kf["path"])
        ts   = kf["timestamp_sec"]
        return f"<img src='data:image/jpeg;base64,{b64}' title='{ts:.1f}s'/>"

    st.markdown(
        "<div class='filmstrip-wrap'><div class='filmstrip-img-row'>"
        + "".join(_kf_img_tag(kf) for kf in keyframes)
        + "</div></div>",
        unsafe_allow_html=True,
    )

    timestamped = [f for f in findings if f.get("timestamp_start_sec") is not None]
    if timestamped and duration_sec > 0:
        dot_html = ""
        for f in timestamped:
            pct     = (f["timestamp_start_sec"] / duration_sec) * 100
            color   = _STATUS_COLOR.get(f["severity"], COLORS["muted"])
            title   = f["title"]
            ts_str  = _fmt_ts(f.get("timestamp_start_sec"))
            dot_html += (
                f"<span title='{title} @ {ts_str}' "
                f"style='position:absolute;left:{pct:.1f}%;top:0;width:7px;height:7px;"
                f"transform:translateX(-50%);border-radius:2px;background:{color};"
                f"box-shadow:0 0 0 2px {COLORS['surface']}'></span>"
            )
        muted = TEXT['muted']
        st.markdown(
            f"<div style='position:relative;height:16px;margin:10px 2px 2px'>{dot_html}</div>"
            f"<div class='mono' style='display:flex;justify-content:space-between;"
            f"font-size:0.72em;color:{muted}'><span>0:00</span><span>{_fmt_ts(duration_sec)}</span></div>",
            unsafe_allow_html=True,
        )



def render_report_screen():
    report   = st.session_state["report"]
    platform = report.get("_platform", "tiktok")

    col_h1, col_h2 = st.columns([5, 1])
    with col_h1:
        fname = report['filename']
        plat  = platform.upper()
        st.markdown(
            f"<span class='page-eyebrow'>Report</span>"
            f"<h1 style='font-size:1.5em;margin:0 0 2px'>{fname}</h1>"
            f"<span class='mono' style='color:{TEXT['tertiary']};font-size:0.78em;letter-spacing:0.04em'>{plat}</span>",
            unsafe_allow_html=True,
        )
    with col_h2:
        if st.button("New upload", type="secondary"):
            st.session_state["screen"] = "upload"
            st.rerun()

    cls = report["classification"]
    pct = f"{cls['confidence']:.0%}"
    ct  = cls['content_type'].title()
    st.markdown(
        f"<p style='color:{TEXT['secondary']};margin-top:6px'>"
        f"Content type <strong style='color:{COLORS['ink']}'>{ct}</strong> "
        f"<span class='mono' style='color:{TEXT['tertiary']}'>&middot; {pct} confidence</span></p>",
        unsafe_allow_html=True,
    )


    # Manual review override (Phase 1)
    if cls.get("needs_manual_review"):
        st.warning(f"Classifier confidence is low ({pct}). Confirm the content type below.")
        override = st.radio("Correct content type:", ["product", "trend", "educational", "testimonial", "other"], horizontal=True)
        if st.button("Confirm & re-run visual / audio"):
            keyframes = report.get("_keyframes", [])
            if keyframes:
                with st.spinner("Re-running agents with corrected content type…"):
                    new_findings  = review_visual(keyframes, override)["findings"]
                    new_findings += [f for f in report.get("findings", []) if f.get("agent") not in ("visual",)]
                    new_report = build_report(
                        video={"id": report["video_id"], "filename": report["filename"],
                               "duration_sec": report.get("duration_sec", 0)},
                        classification={**cls, "content_type": override, "needs_manual_review": False},
                        all_findings=new_findings,
                        rules_json_path=RULES_JSON_PATH,
                    )
                    new_report["_keyframes"] = keyframes
                    new_report["_video_path"] = report.get("_video_path")
                    new_report["_platform"]   = platform
                    new_report["_prediction"] = report.get("_prediction", {})
                    st.session_state["report"] = new_report
                    st.rerun()

    # Overall status banner — the one focal point of the screen. The verdict
    # leads through size + weight + the primary swatch color; the tally is
    # demoted to a lower tier of chips beneath it.
    overall      = report["overall_status"]
    counts       = report["counts"]
    verdict_swatch = SWATCH.get(overall, SWATCH["pass"])
    tally = "".join(
        _swatch(sev, counts[sev]) for sev in ("must_fix", "recommended", "strategic") if counts.get(sev)
    ) or _swatch("pass")
    st.markdown(
        f"<div class='status-banner'>"
        f"<span class='verdict-label'>Overall</span>"
        f"<h2 class='verdict' style='color:{verdict_swatch['ink']}'>{overall.replace('_', ' ').title()}</h2>"
        f"<div class='tally'>{tally}</div>"
        f"</div>",
        unsafe_allow_html=True,
    )
    st.markdown(
        f"<p class='mono' style='color:{TEXT['muted']};font-size:0.75em;margin-top:-12px'>"
        f"sha {report.get('rules_json_sha', 'n/a')} &middot; {report.get('analyzed_at', '')[:19]} &middot; {platform}</p>",
        unsafe_allow_html=True,
    )

    # Filmstrip
    keyframes = report.get("_keyframes", [])
    if keyframes:
        render_filmstrip(keyframes, report["findings"], report.get("duration_sec", 0))

    # Findings grouped by severity
    for sev in ("must_fix", "recommended", "strategic"):
        sev_findings = [f for f in report["findings"] if f.get("severity") == sev]
        if not sev_findings:
            continue
        s = SWATCH[sev]
        st.markdown(
            f"<div class='section-label' style='color:{s['ink']}'>"
            f"<span class='dab' style='display:inline-block;width:7px;height:7px;border-radius:2px;background:{s['ink']}'></span>"
            f"{_SEVERITY_LABEL[sev]} <span class='mono' style='color:{TEXT['muted']}'>&middot; {len(sev_findings)}</span></div>",
            unsafe_allow_html=True,
        )
        for f in sev_findings:
            agent_badge = f.get("agent", "")
            ts = _fmt_ts(f.get("timestamp_start_sec"))
            ts_html = f"<span class='mono' style='color:{TEXT['tertiary']};font-size:0.85em'>{ts}</span>" if f.get("timestamp_start_sec") is not None else ""
            st.markdown(
                f"<div class='finding-card {sev}'>"
                f"<div class='finding-title'><span>{f['title']}</span>"
                f"<span class='finding-meta'>{ts_html}<span class='lot-tag'>{agent_badge}</span></span></div>"
                f"<div class='finding-desc'>{f['description']}</div>"
                f"</div>",
                unsafe_allow_html=True,
            )

    st.divider()

    # ── Multi-platform Predictions (Phase 6) ──────────────────────────────────
    predictions = report.get("_predictions") or {}
    if not predictions and report.get("_prediction"):
        predictions = {platform: report["_prediction"]}

    if predictions:
        st.markdown("<div class='section-label'>Multi-platform engagement predictions</div>", unsafe_allow_html=True)
        for p_name, p_res in predictions.items():
            _render_prediction_block(p_name, p_res)
        st.divider()

    # Phase 4: Track Actual Performance
    with st.expander("Track actual performance", expanded=False):
        st.caption("After publishing, record real engagement here to improve future predictions.")
        col1, col2, col3, col4 = st.columns(4)
        actual_views    = col1.number_input("Views",    min_value=0, value=0, step=100)
        actual_shares   = col2.number_input("Shares",   min_value=0, value=0, step=1)
        actual_likes    = col3.number_input("Likes",    min_value=0, value=0, step=10)
        actual_comments = col4.number_input("Comments", min_value=0, value=0, step=1)
        if st.button("Save actuals"):
            record_actuals(DATABASE_PATH, report["video_id"],
                           views=actual_views, shares=actual_shares,
                           likes=actual_likes, comments=actual_comments)
            comp = compare_prediction(DATABASE_PATH, report["video_id"], platform=platform)
            if comp:
                st.success(f"{comp['verdict']} — Predicted {comp['predicted_p25']:,}–{comp['predicted_p75']:,} views · Actual {comp['actual_views']:,} views")
            else:
                st.success("Actuals saved. No prediction to compare against yet.")

    # Export row
    st.markdown("<div class='section-label'>Export</div>", unsafe_allow_html=True)
    col1, col2, col3 = st.columns(3)
    vid_id = report["video_id"]

    with col1:
        if st.button("Export PDF", use_container_width=True, type="secondary"):
            out_path = os.path.join(EXPORT_DIR, f"{vid_id}.pdf")
            path, mode = export_pdf(report, out_path)
            if mode == "plain":
                st.info("Styled PDF requires wkhtmltopdf — downloaded plain-text version instead.")
            with open(path, "rb") as fh:
                st.download_button("Download PDF", fh, file_name=os.path.basename(path), mime="application/pdf")

    with col2:
        if st.button("Export JSON", use_container_width=True, type="secondary"):
            out_path = os.path.join(EXPORT_DIR, f"{vid_id}.json")
            exportable = {k: v for k, v in report.items() if not k.startswith("_")}
            export_json(exportable, out_path)
            with open(out_path, "rb") as fh:
                st.download_button("Download JSON", fh, file_name=os.path.basename(path), mime="application/json")

    with col3:
        if st.button("Export CSV", use_container_width=True, type="secondary"):
            out_path = os.path.join(EXPORT_DIR, f"{vid_id}.csv")
            export_csv(report, out_path)
            with open(out_path, "rb") as fh:
                st.download_button("Download CSV", fh, file_name=os.path.basename(out_path), mime="text/csv")


# ─────────────────────────────────────────────────────────────────────────────
# Page — Scraper Status (Phase 2)
# ─────────────────────────────────────────────────────────────────────────────

def render_scraper_page():
    st.markdown(
        "<span class='page-eyebrow'>Own-account trend data</span><h1 style='margin:0'>Scraper status</h1>",
        unsafe_allow_html=True,
    )

    # Recent runs
    conn = sqlite3.connect(DATABASE_PATH)
    conn.row_factory = sqlite3.Row
    try:
        runs = conn.execute(
            """SELECT platform, run_type, source, posts_added, status, started_at, finished_at
               FROM scraper_runs ORDER BY started_at DESC LIMIT 20"""
        ).fetchall()
        counts_7d = conn.execute(
            """SELECT platform, COUNT(*) as n FROM scraped_posts
               WHERE scraped_at >= datetime('now','-7 days') GROUP BY platform"""
        ).fetchall()
    except Exception:
        runs, counts_7d = [], []
    finally:
        conn.close()

    st.markdown("<div class='section-label'>Posts scraped &middot; last 7 days</div>", unsafe_allow_html=True)
    if counts_7d:
        rows = "".join(
            f"<div class='spec-row'><span class='k'>{row['platform'].title()}</span>"
            f"<span class='v'>{row['n']:,}</span></div>"
            for row in counts_7d
        )
        st.markdown(f"<div class='spec-sheet'>{rows}</div>", unsafe_allow_html=True)
    else:
        st.info("No scraped posts yet. Run a scraper job to populate.")

    st.markdown("<div class='section-label' style='margin-top:24px'>Recent scraper runs</div>", unsafe_allow_html=True)
    if runs:
        for r in runs:
            s = SWATCH["pass"] if r["status"] == "success" else SWATCH["must_fix"]
            st.markdown(
                f"<div style='display:flex;align-items:center;gap:8px;padding:6px 0;font-size:0.88em'>"
                f"<span class='dab' style='display:inline-block;width:7px;height:7px;border-radius:2px;background:{s['ink']};flex-shrink:0'></span>"
                f"<strong>{r['platform']}</strong> / {r['run_type']} &middot; <span class='mono' style='color:{TEXT['tertiary']}'>{r['source']}</span> "
                f"&middot; {r['posts_added']} posts &middot; <span class='mono' style='color:{TEXT['muted']}'>{str(r['started_at'])[:16]}</span></div>",
                unsafe_allow_html=True,
            )
    else:
        st.info("No scraper runs recorded yet.")

    st.divider()
    st.markdown("<div class='section-label'>Run a scraper job now</div>", unsafe_allow_html=True)
    col1, col2, col3, col4 = st.columns(4)
    s_platform = col1.selectbox("Platform", ["tiktok", "instagram", "youtube"], key="s_platform")
    s_source   = col2.selectbox("Source",   ["hashtag", "account", "channel", "search"], key="s_source")
    s_query    = col3.text_input("Query",    placeholder="skincare / @handle / UCxxx", key="s_query")
    s_n        = col4.number_input("N posts", min_value=5, max_value=100, value=20, key="s_n")

    if st.button("Run now", type="primary") and s_query:
        with st.spinner(f"Scraping {s_platform}/{s_source}: {s_query!r}…"):
            try:
                from scrapers.run_scraper import run as run_scraper
                result = run_scraper(s_platform, s_source, s_query, s_n)
                st.success(f"{result['added']} posts added to DB")
            except Exception as e:
                st.error(f"Scraper error: {e}")
                st.exception(e)

    st.info(
        "**Automated daily scraping:** run `python -m scrapers.scheduler` in a separate terminal. "
        "It will execute the configured jobs at the scheduled hour (default 2 AM)."
    )

    st.divider()
    st.markdown("<div class='section-label'>Own account scrape (cosmetics.lk)</div>", unsafe_allow_html=True)

    conn = sqlite3.connect(DATABASE_PATH)
    conn.row_factory = sqlite3.Row
    try:
        own_handles = {
            r["platform"]: r["handle"]
            for r in conn.execute("SELECT platform, handle FROM own_account_config").fetchall()
        }
        own_snapshots = conn.execute(
            """SELECT platform, followers_count, following_count, post_count,
                      avg_engagement_rate, analyzed_at
               FROM own_account_snapshots ORDER BY analyzed_at DESC LIMIT 6"""
        ).fetchall()
    except Exception:
        own_handles, own_snapshots = {}, []
    finally:
        conn.close()

    if not own_handles.get("instagram") and not own_handles.get("tiktok"):
        st.info("No own-account handles configured yet — set them on the **Settings** page.")
    else:
        col1, col2, col3 = st.columns(3)
        o_platform = col1.selectbox(
            "Platform", ["instagram", "tiktok"], key="o_platform",
            help="Instagram defaults to instaloader; check the Apify checkbox to use the Apify path instead (spec §9 Q2, both kept running in parallel).",
        )
        o_n = col2.number_input("N posts", min_value=5, max_value=100, value=25, key="o_n")
        o_use_apify = col3.checkbox(
            "Use Apify for Instagram", value=False, key="o_use_apify",
            disabled=(o_platform != "instagram"),
        )
        handle = own_handles.get(o_platform)
        if not handle:
            st.warning(f"No {o_platform} handle configured — set it on the Settings page first.")
        elif st.button(f"Scrape own account (@{handle})", type="primary"):
            with st.spinner(f"Scraping own account @{handle} on {o_platform}…"):
                try:
                    from scrapers.own_account import run_own_account_scrape
                    result = run_own_account_scrape(
                        o_platform, n=o_n, use_apify_for_instagram=o_use_apify,
                    )
                    if result.get("error"):
                        st.error(result["error"])
                    else:
                        st.success(f"{result['added']} own-account posts added")
                        st.rerun()
                except Exception as e:
                    st.error(f"Own-account scraper error: {e}")
                    st.exception(e)

    if own_snapshots:
        st.markdown("<div class='section-label' style='margin-top:16px'>Recent own-account snapshots</div>", unsafe_allow_html=True)
        for s in own_snapshots:
            followers = f"{s['followers_count']:,}" if s["followers_count"] is not None else "—"
            eng = f"{s['avg_engagement_rate']:.2%}" if s["avg_engagement_rate"] is not None else "—"
            st.markdown(
                f"<div style='padding:6px 0;font-size:0.88em'>"
                f"<strong>{s['platform']}</strong> &middot; followers {followers} &middot; "
                f"engagement {eng} &middot; "
                f"<span class='mono' style='color:{TEXT['muted']}'>{str(s['analyzed_at'])[:16]}</span></div>",
                unsafe_allow_html=True,
            )


# ─────────────────────────────────────────────────────────────────────────────
# Page — Competitors (Phase 6 build, rebuilt v4 Phase 5)
# ─────────────────────────────────────────────────────────────────────────────

def _posts_dataframe(conn: sqlite3.Connection) -> "pd.DataFrame":
    """Own + competitor posts combined into one frame with the derived
    columns the Plotly chart set (spec §6.3) needs: engagement,
    caption_length, hashtag_count, post_hour, post_weekday."""
    import pandas as pd
    import json as _json

    own = pd.read_sql_query(
        """SELECT platform, source_query AS account, 'own' AS kind, post_type,
                  caption, hashtags, likes, comments, shares, views,
                  COALESCE(posted_at, post_date) AS ts
           FROM scraped_posts WHERE source_type = 'account'""",
        conn,
    )
    comp = pd.read_sql_query(
        """SELECT platform, competitor_name AS account, 'competitor' AS kind, post_type,
                  caption, hashtags, likes, comments, shares, views,
                  COALESCE(posted_at, post_date) AS ts
           FROM competitor_posts""",
        conn,
    )
    df = pd.concat([own, comp], ignore_index=True)
    if df.empty:
        return df

    for col in ("likes", "comments", "shares", "views"):
        df[col] = pd.to_numeric(df[col], errors="coerce").fillna(0)
    df["engagement"] = df["likes"] + df["comments"] + df["shares"]
    df["caption_length"] = df["caption"].fillna("").str.len()

    def _hashtag_count(raw):
        try:
            tags = _json.loads(raw) if raw else []
            return len(tags) if isinstance(tags, list) else 0
        except (ValueError, TypeError):
            return 0

    df["hashtag_count"] = df["hashtags"].apply(_hashtag_count)
    df["ts"] = pd.to_datetime(df["ts"], errors="coerce", utc=True)
    df["post_hour"] = df["ts"].dt.hour
    df["post_weekday"] = df["ts"].dt.day_name()
    df["post_week"] = df["ts"].dt.to_period("W").astype(str)
    return df


def _render_competitor_charts(df: "pd.DataFrame") -> None:
    import plotly.express as px

    weekday_order = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"]

    st.markdown("<div class='section-label'>Post frequency &middot; per week</div>", unsafe_allow_html=True)
    freq = df.dropna(subset=["post_week"]).groupby(["post_week", "kind"]).size().reset_index(name="posts")
    if not freq.empty:
        st.plotly_chart(px.bar(freq, x="post_week", y="posts", color="kind", barmode="group"), use_container_width=True)
    else:
        st.caption("Not enough dated posts yet.")

    col1, col2 = st.columns(2)
    with col1:
        st.markdown("<div class='section-label'>Engagement &middot; by post type</div>", unsafe_allow_html=True)
        by_type = df.dropna(subset=["post_type"]).groupby("post_type")["engagement"].mean().reset_index()
        if not by_type.empty:
            st.plotly_chart(px.bar(by_type, x="post_type", y="engagement"), use_container_width=True)
        else:
            st.caption("No post_type data yet.")

    with col2:
        st.markdown("<div class='section-label'>Engagement &middot; by hour of day</div>", unsafe_allow_html=True)
        by_hour = df.dropna(subset=["post_hour"]).groupby("post_hour")["engagement"].mean().reset_index()
        if not by_hour.empty:
            st.plotly_chart(px.bar(by_hour, x="post_hour", y="engagement"), use_container_width=True)
        else:
            st.caption("No timestamped posts yet.")

    col3, col4 = st.columns(2)
    with col3:
        st.markdown("<div class='section-label'>Caption length vs. likes</div>", unsafe_allow_html=True)
        if len(df) >= 3:
            st.plotly_chart(px.scatter(df, x="caption_length", y="likes", color="kind"), use_container_width=True)
        else:
            st.caption("Not enough posts yet.")

    with col4:
        st.markdown("<div class='section-label'>Hashtag count vs. likes</div>", unsafe_allow_html=True)
        if len(df) >= 3:
            st.plotly_chart(px.scatter(df, x="hashtag_count", y="likes", color="kind"), use_container_width=True)
        else:
            st.caption("Not enough posts yet.")

    st.markdown("<div class='section-label'>Engagement &middot; by day of week</div>", unsafe_allow_html=True)
    by_weekday = df.dropna(subset=["post_weekday"]).groupby("post_weekday")["engagement"].mean().reindex(weekday_order).dropna().reset_index()
    if not by_weekday.empty:
        st.plotly_chart(px.bar(by_weekday, x="post_weekday", y="engagement"), use_container_width=True)
    else:
        st.caption("No timestamped posts yet.")


def render_competitors_page():
    st.markdown(
        "<span class='page-eyebrow'>Benchmark</span><h1 style='margin:0'>Competitors</h1>",
        unsafe_allow_html=True,
    )

    conn = sqlite3.connect(DATABASE_PATH)
    conn.row_factory = sqlite3.Row
    try:
        latest_analysis = conn.execute(
            "SELECT executive_summary, full_analysis, generated_at FROM competitor_analyses "
            "ORDER BY generated_at DESC LIMIT 1"
        ).fetchone()
        top_posts = conn.execute(
            """SELECT platform, competitor_name, views, likes, shares, caption, post_date
               FROM competitor_posts ORDER BY views DESC NULLS LAST LIMIT 30"""
        ).fetchall()
        own_snaps = conn.execute(
            """SELECT platform, competitor_name, followers_count, avg_engagement_rate, analyzed_at
               FROM own_account_snapshots s
               WHERE analyzed_at = (SELECT MAX(analyzed_at) FROM own_account_snapshots
                                     WHERE platform = s.platform AND competitor_name = s.competitor_name)
               ORDER BY platform"""
        ).fetchall()
        comp_snaps = conn.execute(
            """SELECT platform, competitor_name, followers_count, avg_engagement_rate, analyzed_at
               FROM competitor_account_snapshots s
               WHERE analyzed_at = (SELECT MAX(analyzed_at) FROM competitor_account_snapshots
                                     WHERE platform = s.platform AND competitor_name = s.competitor_name)
               ORDER BY competitor_name"""
        ).fetchall()
    except Exception:
        latest_analysis, top_posts, own_snaps, comp_snaps = None, [], [], []
    finally:
        conn.close()

    # ── Gemini executive summary ───────────────────────────────────────
    st.markdown("<div class='section-label'>Executive summary</div>", unsafe_allow_html=True)
    if latest_analysis and latest_analysis["executive_summary"]:
        st.markdown(latest_analysis["executive_summary"])
        st.caption(f"Generated {str(latest_analysis['generated_at'])[:16]}")
        with st.expander("Full analysis"):
            st.markdown(latest_analysis["full_analysis"] or "_No detailed analysis available._")
    else:
        st.info("No analysis generated yet. Scrape all active competitors below, or generate one now.")

    if st.button("Generate analysis now"):
        with st.spinner("Reading current account state and asking Gemini for an analysis…"):
            try:
                conn = sqlite3.connect(DATABASE_PATH)
                run = conn.execute("SELECT id FROM scraper_runs ORDER BY started_at DESC LIMIT 1").fetchone()
                conn.close()
                if not run:
                    st.warning("No scraper runs recorded yet — scrape at least one account first.")
                else:
                    from agents.competitor import generate_competitor_analysis
                    generate_competitor_analysis(run[0], DATABASE_PATH)
                    st.success("Analysis generated.")
                    st.rerun()
            except Exception as e:
                st.error(f"Analysis generation failed: {e}")
                st.exception(e)

    st.divider()

    # ── Account snapshot stats ─────────────────────────────────────────
    st.markdown("<div class='section-label'>Account snapshots &middot; latest</div>", unsafe_allow_html=True)
    if own_snaps or comp_snaps:
        for label, rows in [("Our account", own_snaps), ("Competitors", comp_snaps)]:
            if not rows:
                continue
            st.caption(label)
            for r in rows:
                followers = f"{r['followers_count']:,}" if r["followers_count"] is not None else "—"
                eng = f"{r['avg_engagement_rate']:.2%}" if r["avg_engagement_rate"] is not None else "—"
                st.markdown(
                    f"<div style='padding:4px 0;font-size:0.88em'>"
                    f"<strong>{r['competitor_name']}</strong> &middot; {r['platform']} &middot; "
                    f"followers {followers} &middot; engagement {eng} &middot; "
                    f"<span class='mono' style='color:{TEXT['muted']}'>{str(r['analyzed_at'])[:16]}</span></div>",
                    unsafe_allow_html=True,
                )
    else:
        st.info("No snapshots yet — run a scrape below.")

    st.divider()

    # ── Top posts ───────────────────────────────────────────────────────
    st.markdown("<div class='section-label'>Top competitor posts &middot; by views</div>", unsafe_allow_html=True)
    if top_posts:
        for p in top_posts[:10]:
            caption_short = str(p['caption'] or '')[:120]
            st.markdown(
                f"<div style='padding:8px 0;border-bottom:1px solid {COLORS['divider']}'>"
                f"<strong>{p['competitor_name']}</strong> "
                f"<span class='lot-tag' style='margin-left:4px'>{p['platform']}</span><br>"
                f"<span class='mono' style='font-size:0.85em;color:{TEXT['secondary']}'>"
                f"{(p['views'] or 0):,} views &middot; {(p['likes'] or 0):,} likes &middot; {(p['shares'] or 0):,} shares</span><br>"
                f"<span style='color:{TEXT['tertiary']};font-size:0.85em'>{caption_short}</span></div>",
                unsafe_allow_html=True,
            )

    else:
        st.info("No competitor data yet. Ingest competitor accounts below.")

    st.divider()
    st.markdown("<div class='section-label'>Ingest a competitor account</div>", unsafe_allow_html=True)

    col1, col2, col3, col4 = st.columns(4)
    c_platform = col1.selectbox("Platform", ["instagram", "tiktok", "youtube", "facebook"], key="c_platform")
    c_account  = col2.text_input("Account / Channel ID", placeholder="spaceylon or UCxxx", key="c_account")
    c_n        = col3.number_input("N posts", min_value=5, max_value=50, value=25, key="c_n")
    c_force    = col4.checkbox(
        "Force re-scrape", key="c_force",
        help="Ignore today's already-scraped guard for this account.",
    )

    if c_platform == "facebook":
        st.info(
            "**Facebook isn't automated.** No tool reliably scrapes Facebook Reels "
            "(spec.md Phase 6). Enter data manually below."
        )
        with st.form("fb_manual"):
            fb_competitor = st.text_input("Competitor name")
            fb_views  = st.number_input("Views",    min_value=0)
            fb_likes  = st.number_input("Likes",    min_value=0)
            fb_shares = st.number_input("Shares",   min_value=0)
            fb_cap    = st.text_area("Caption excerpt")
            fb_date   = st.text_input("Post date (YYYY-MM-DD)")
            if st.form_submit_button("Save manual entry"):
                conn = sqlite3.connect(DATABASE_PATH)
                conn.execute(
                    """INSERT OR IGNORE INTO competitor_posts
                       (id, platform, competitor_name, post_date, views, likes, shares, caption)
                       VALUES (?,?,?,?,?,?,?,?)""",
                    (str(uuid.uuid4()), "facebook", fb_competitor, fb_date,
                     fb_views, fb_likes, fb_shares, fb_cap),
                )
                conn.commit()
                conn.close()
                st.success("Saved.")
    else:
        if st.button("Fetch competitor posts", type="primary") and c_account:
            with st.spinner(f"Fetching @{c_account} on {c_platform}…"):
                try:
                    from competitors.ingest_competitor import ingest_competitor
                    result = ingest_competitor(c_platform, c_account, c_n, force=c_force)
                    if result.get("skipped"):
                        st.info(f"Skipped — @{c_account} was already scraped today. Check **Force re-scrape** to override.")
                    else:
                        st.success(f"{result['added']} competitor posts added")
                        st.rerun()
                except Exception as e:
                    st.error(f"Error: {e}")
                    st.exception(e)

    st.divider()
    st.markdown("<div class='section-label'>Scrape all active competitors</div>", unsafe_allow_html=True)
    st.caption("Loops every active competitor's Instagram/TikTok handle from Settings, then regenerates the executive summary once at the end.")
    all_force = st.checkbox("Force re-scrape all", key="all_force")
    if st.button("Scrape all active competitors"):
        with st.spinner("Scraping every active competitor…"):
            try:
                from competitors.ingest_competitor import ingest_all_active_competitors
                result = ingest_all_active_competitors(force=all_force)
                st.success(
                    f"{result['posts_added']} posts across {result['accounts']} accounts "
                    f"({result['skipped']} skipped, {len(result['errors'])} errors)"
                )
                for err in result["errors"]:
                    st.warning(err)
                if result.get("analysis_error"):
                    st.warning(f"Analysis generation failed: {result['analysis_error']}")
                st.rerun()
            except Exception as e:
                st.error(f"Error: {e}")
                st.exception(e)

    st.divider()

    # ── Charts ───────────────────────────────────────────────────────────
    st.markdown("<div class='section-label'>Analytics</div>", unsafe_allow_html=True)
    try:
        conn = sqlite3.connect(DATABASE_PATH)
        df = _posts_dataframe(conn)
        conn.close()
        if df.empty:
            st.info("No posts to chart yet.")
        else:
            _render_competitor_charts(df)
    except Exception as e:
        st.warning(f"Could not render charts: {e}")

    st.divider()
    st.info(
        "**Automated weekly scraping:** run `python -m competitors.scheduler` in a separate terminal. "
        "It scrapes every active competitor's Instagram/TikTok handle from the **Settings** page "
        "(same list this page's \"scrape all\" button uses) — no env-var account list needed."
    )


# ─────────────────────────────────────────────────────────────────────────────
# Page — Predict / What-if (Phase 6)
# ─────────────────────────────────────────────────────────────────────────────

def _render_prediction_block(platform: str, result: dict) -> None:
    """Renders one platform's two-pool prediction (own/competitor/timing/
    narrative) — shared by render_report_screen() and render_predict_page()
    so the two call sites don't duplicate rendering (v4 Phase 6)."""
    own = result.get("own", {})
    comp = result.get("competitor", {})
    timing = result.get("timing_fit", {})
    narrative = result.get("narrative", "")

    with st.expander(f"📊 {platform.title()}", expanded=True):
        col1, col2 = st.columns(2)
        with col1:
            st.markdown("**Own account**")
            if own.get("sufficient"):
                st.markdown(
                    f"{own.get('predicted_views_p25', 0):,}–{own.get('predicted_views_p75', 0):,} views "
                    f"(median {own.get('predicted_views_p50', 0):,}, n={own.get('pool_size', 0)})"
                )
                if own.get("predicted_shares_p50"):
                    st.caption(f"~{own['predicted_shares_p50']:,} shares (median)")
            else:
                st.caption(own.get("summary", "Insufficient own-account data."))

        with col2:
            st.markdown("**Competitors**")
            if comp.get("sufficient"):
                st.markdown(
                    f"{comp.get('predicted_views_p25', 0):,}–{comp.get('predicted_views_p75', 0):,} views "
                    f"(median {comp.get('predicted_views_p50', 0):,}, n={comp.get('pool_size', 0)})"
                )
                if comp.get("top_post_views"):
                    st.caption(f"Category top post: {comp['top_post_views']:,} views")
            else:
                st.caption(comp.get("summary", "Insufficient competitor data."))

        if timing.get("note"):
            st.markdown(f"**Timing fit** — {timing['note']}")

        if narrative:
            st.markdown("---")
            st.markdown(narrative)


def render_predict_page():
    st.markdown(
        "<span class='page-eyebrow'>Standalone What-if Tool</span><h1 style='margin:0 0 4px'>Performance Predictor</h1>"
        "<p style='color:var(--secondary-text);margin:0 0 16px;max-width:56ch'>"
        "Explore data-backed view ranges, competitor benchmarks, and timing recommendations before producing a video.</p>",
        unsafe_allow_html=True,
    )

    col1, col2, col3, col4 = st.columns([2, 2, 2, 2])
    content_type = col1.selectbox(
        "Content Type",
        ["product", "trend", "educational", "testimonial", "other"],
        format_func=lambda x: x.title(),
        key="whatif_content_type",
    )
    platform_choice = col2.selectbox(
        "Platform",
        ["all", "instagram", "tiktok", "youtube"],
        format_func=lambda x: "All Platforms" if x == "all" else x.title(),
        key="whatif_platform",
    )
    post_date = col3.date_input("Target Date", key="whatif_date")
    post_time = col4.time_input("Target Time", key="whatif_time")

    if st.button("Generate Prediction", type="primary"):
        from datetime import datetime, timezone
        target_dt = datetime.combine(post_date, post_time).replace(tzinfo=timezone.utc)
        platforms_to_run = ["instagram", "tiktok", "youtube"] if platform_choice == "all" else [platform_choice]

        with st.spinner("Analyzing historical pools and timing windows…"):
            for p in platforms_to_run:
                res = predict(content_type, p, posting_time=target_dt, db_path=DATABASE_PATH)
                _render_prediction_block(p, res)


# ─────────────────────────────────────────────────────────────────────────────
# Main router
# ─────────────────────────────────────────────────────────────────────────────

def main():
    page = render_sidebar()

    if "screen" not in st.session_state:
        st.session_state["screen"] = "upload"

    if page == "Upload & Analyze":
        if st.session_state.get("screen") == "report" and "report" in st.session_state:
            render_report_screen()
        else:
            render_upload_screen()
    elif page == "Settings":
        st.session_state["screen"] = "upload"
        render_settings_page()
    elif page == "Scraper Status":
        st.session_state["screen"] = "upload"
        render_scraper_page()
    elif page == "Competitors":
        st.session_state["screen"] = "upload"
        render_competitors_page()
    elif page == "Predict / What-if":
        st.session_state["screen"] = "upload"
        render_predict_page()


if __name__ == "__main__":
    main()