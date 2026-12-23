"""V2 against V1: four results, "fixed" only with proof, and never a changed verdict."""

from __future__ import annotations

import copy
import re
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import pytest
from PIL import Image

from config import company_profile
from db.migrate import destructive_reasons, discover, non_idempotent_reasons
from export import export_pdf
from intelligence.similarity import SimilarityEngine
from preprocessor import caption_recheck, recheck_compare
from tests import test_stage_failure_honesty as pipeline
from worker.orchestrator import AnalysisOrchestrator, _is_degrading_warning

BOX = [0.40, 0.10, 0.45, 0.90]
TEXT_IDS = sorted(recheck_compare.TEXT_CHECKS)
TYPO, GOOD = "ඔයාටත් පුලුවන්", "ඔයාටත් පුළුවන්"


def issue(check_id, start=5.0, end=None, severity="MUST_FIX", **values):
    if check_id in recheck_compare.TEXT_CHECKS:
        values = {"box_2d": BOX, "view_ts": start, **values}
    return {
        "source": "qc_check", "check_id": check_id, "title": check_id, "severity": severity,
        "category": "text", "description": f"{check_id} problem.", "timestamp_start": start,
        "timestamp_end": end, "evidence": {"status": "measured", "values": values or {"n": 1}},
    }


SITE = issue("contact_mismatch", kind="website", value="wrong-site.lk", raw_text="Order at www.wrong-site.lk")
SPELL = issue("sinhala_spelling", severity="RECOMMENDED", line=TYPO, raw_text=TYPO, suspected_word="පුලුවන්")
BRAND = issue("spelling_catalog", catalogue="brand", matched_entry="Garnier", window="garnnier", raw_text="Garnnier serum")
MARK = issue("watermark", watermark_name="capcut", raw_text="CapCut")
CUT = issue("text_cutoff", severity="RECOMMENDED", raw_text="slandwide delivery")
APART = issue("sinhala_unjoined", severity="RECOMMENDED", words=["ප්රශ්න"], captions=["ප්රශ්න තියෙනවද"])


def text(raw, ts=5.0, **extra):
    return {"raw_text": raw, "box_2d": BOX, "timestamp_sec": ts, "edge_contact": False, **extra}


def artifacts(items=(), texts=(), *, duration=30.0, ocr="measured", proofread="measured", unjoined=None, checks=None, metrics=()):
    states = {name: "measured" for name in (
        *TEXT_IDS, *recheck_compare.TIME_CHECKS, *recheck_compare.QUALITY_METRICS,
        "hard_clipping", "loudness_range", "aspect_ratio", "stream_length_mismatch",
    )}
    return {
        "preprocessor": {"duration_sec": duration}, "findings": {"items": list(items)},
        "checks": {**states, **(checks or {})}, "quality": {"metrics": list(metrics)},
        "ocr": {"status": ocr, "texts": list(texts), "watermarks": []},
        "sinhala_proofread": {"status": proofread, "items": [], **({"unjoined": unjoined} if unjoined else {})},
    }


def base(*issues, duration=30.0):
    return {
        "family_ids": ["v1"], "base_job_id": "job-1", "base_version": 1, "version": 2,
        "duration_sec": duration, "error": None,
        "issues": [{"issue": row, "job_id": "job-1"} for row in issues],
    }


@pytest.fixture(autouse=True)
def vision(monkeypatch):
    """No video, no paid call: ``answer`` is what the zoomed picture shows."""
    state = {"answer": ("", "none"), "calls": [], "frames": []}

    def grab(_video, ts):
        state["frames"].append(ts)
        return state.get("frame", Image.new("RGB", (1080, 1920)))

    def fake(prompt, images=None, **kwargs):
        state["calls"].append({"prompt": prompt, "crops": len(images), **kwargs})
        if isinstance(state["answer"], Exception):
            raise state["answer"]
        shown, letters = state["answer"]
        return {"crops": [{"crop": n, "text": shown, "letters": letters} for n in range(1, len(images) + 1)]}

    # Both read the database otherwise.
    monkeypatch.setattr(company_profile, "get_profile", lambda: None)
    monkeypatch.setattr(recheck_compare, "resolve_model", lambda _role: "test-model")
    monkeypatch.setattr(recheck_compare, "grab_frame", grab)
    monkeypatch.setattr(caption_recheck, "call_gemini", fake)
    return state


def compare(old, now, **kwargs):
    return recheck_compare.compare_versions(old, now, "v2.mp4", **kwargs)


def only(old_issue, now, **kwargs):
    items = compare(base(old_issue), now, **kwargs)["items"]
    assert len(items) == 1, items
    return items[0]


# --- still there and new ------------------------------------------------------
@pytest.mark.parametrize("old", [
    SITE, SPELL, BRAND, MARK, CUT, APART, issue("silence", 10.0, 12.0), issue("black_frames", 3.0, 4.5),
    issue("freeze_frames", 8.0, 13.0), issue("hard_clipping", channel="left channel"),
    issue("loudness_range"), issue("aspect_ratio"), issue("sustained_soft"), issue("bitrate_low"),
], ids=lambda row: row["check_id"])
def test_the_same_problem_again_is_still_there(old, vision):
    again = {**copy.deepcopy(old), "timestamp_start": old["timestamp_start"] + 1.0}
    result = compare(base(old), artifacts([again]))
    assert [item["result"] for item in result["items"]] == ["still_there"]
    assert result["items"][0]["after"] == again
    assert vision["calls"] == [], "no paid look is needed"


def test_another_wrong_website_is_new_and_the_old_one_is_fixed(vision):
    other = issue("contact_mismatch", kind="website", value="other.lk", raw_text="Order at www.other.lk")
    vision["answer"] = ("Order at www.other.lk", "none")
    result = compare(base(SITE), artifacts([other], [text("Order at www.other.lk")]))
    assert [item["result"] for item in result["items"]] == ["new", "fixed"]
    assert result["items"][0]["before"] is None


def test_a_name_misspelled_differently_is_still_there():
    again = issue("spelling_catalog", catalogue="brand", matched_entry="Garnier", window="garnierr")
    assert only(BRAND, artifacts([again]))["result"] == "still_there"


def test_pairs_are_one_to_one_and_the_closest_moment_wins():
    old = [issue("silence", 10.0, 12.0), issue("silence", 13.0, 15.0)]
    assert recheck_compare.match_issues(old, [issue("silence", 13.2, 15.0)]) == {1: 0}


# --- measured checks ----------------------------------------------------------
def test_a_measured_check_that_finds_nothing_is_fixed_without_a_paid_look(vision):
    for check_id in ("silence", "black_frames", "loudness_range", "aspect_ratio", "hard_clipping"):
        assert only(issue(check_id), artifacts())["result"] == "fixed", check_id
    assert vision["calls"] == []


@pytest.mark.parametrize("state", ["unavailable", "disabled"])
def test_a_check_that_did_not_run_proves_nothing(state):
    for check_id in ("black_frames", "contact_mismatch", "sinhala_spelling"):
        item = only({**SITE, "check_id": check_id}, artifacts(checks={check_id: state}))
        assert (item["result"], item["note"]) == ("please_check", recheck_compare.NOTE_NOT_RUN)


@pytest.mark.parametrize("check_id, metric", sorted(recheck_compare.QUALITY_METRICS.items()))
def test_a_missing_quality_measurement_is_not_called_fixed(check_id, metric):
    row = {"id": metric, "value": 0.1, "rating": "good"}
    assert only(issue(check_id), artifacts())["result"] == "please_check"
    assert only(issue(check_id), artifacts(metrics=[{**row, "rating": "not rated"}]))["result"] == "please_check"
    assert only(issue(check_id), artifacts(metrics=[{**row, "value": None}]))["result"] == "please_check"
    assert only(issue(check_id), artifacts(metrics=[row]))["result"] == "fixed"


def test_a_removed_sound_track_is_not_a_fixed_length_mismatch():
    now = artifacts(checks={"silence": "unavailable"})
    assert only(issue("stream_length_mismatch"), now)["result"] == "please_check"


def test_a_moved_silence_is_not_called_fixed_when_the_length_changed():
    old, moved = issue("silence", 10.0, 12.0), issue("silence", 20.0, 22.0)
    results = [i["result"] for i in compare(base(old), artifacts([moved], duration=27.0))["items"]]
    assert results == ["new", "please_check"]
    results = [i["result"] for i in compare(base(old), artifacts([moved]))["items"]]
    assert results == ["new", "fixed"]


# --- on-screen text -----------------------------------------------------------
FIXED_TEXT = [
    (SITE, "Order at www.cosmetics.lk"), (SPELL, GOOD), (BRAND, "Garnier serum"),
]


@pytest.mark.parametrize("old, corrected", FIXED_TEXT, ids=lambda v: v["check_id"] if isinstance(v, dict) else "")
def test_text_is_fixed_only_when_the_picture_agrees(old, corrected, vision):
    now = artifacts(texts=[text(corrected, 6.0)])
    vision["answer"] = (corrected, "none")
    item = only(old, now)
    assert item["result"] == "fixed" and corrected in item["note"]
    assert vision["frames"] == [6.0], "it looks where the caption is NOW"
    vision["answer"] = (str(recheck_compare._values(old)["raw_text"]), "none")
    item = only(old, now)
    assert (item["result"], item["note"]) == ("please_check", recheck_compare.NOTE_MAYBE)
    assert item["after"] is None, "a second look never creates an issue"


@pytest.mark.parametrize("old", [SITE, SPELL, BRAND, MARK], ids=lambda row: row["check_id"])
def test_a_removed_text_is_looked_for_at_its_old_place(old, vision):
    assert only(old, artifacts())["result"] == "fixed"
    assert vision["frames"] == [5.0]


@pytest.mark.parametrize("old", [SITE, SPELL, BRAND, MARK], ids=lambda row: row["check_id"])
def test_one_short_reading_of_the_old_text_is_enough_to_ask(old, vision):
    now = artifacts(texts=[text(recheck_compare._values(old)["raw_text"])])
    assert only(old, now)["result"] == "please_check"
    assert vision["calls"] == []


def test_the_look_is_blind_and_a_single_call(vision):
    vision["answer"] = ("something else", "none")
    compare(base(SITE, SPELL, BRAND), artifacts())
    assert [call["crops"] for call in vision["calls"]] == [3]
    assert vision["calls"][0]["thinking_level"] == "medium"
    for secret in ("wrong-site", "පුලුවන්", "garnnier", "Garnnier"):
        assert secret not in vision["calls"][0]["prompt"]


@pytest.mark.parametrize("now, note", [
    (artifacts(ocr="degraded"), recheck_compare.NOTE_OCR_PARTIAL),
    (artifacts(ocr="unavailable"), recheck_compare.NOTE_OCR_PARTIAL),
    (artifacts(proofread="failed"), recheck_compare.NOTE_PROOFREAD),
    (artifacts(proofread="disabled"), recheck_compare.NOTE_PROOFREAD),
])
def test_incomplete_reading_or_a_missing_proofread_is_never_fixed(now, note):
    item = only(SPELL, now)
    assert (item["result"], item["note"]) == ("please_check", note)


def test_every_problem_with_the_second_look_ends_in_please_check(vision):
    now = artifacts(texts=[text(GOOD)])
    assert only(SPELL, now, remaining_sec=100)["result"] == "please_check"
    assert vision["calls"] == [], "too little time: no call"
    vision["answer"] = TimeoutError("slow")
    assert only(SPELL, now)["note"] == recheck_compare.NOTE_NO_LOOK
    vision["answer"] = ("", "none")
    assert only(SPELL, now)["note"] == recheck_compare.NOTE_UNREADABLE
    vision["frame"] = None
    assert only(SPELL, now)["note"] == recheck_compare.NOTE_NO_LOOK
    no_place = issue("contact_mismatch", kind="phone", value="0771234567", box_2d=None, view_ts=None)
    assert only(no_place, artifacts())["note"] == recheck_compare.NOTE_NO_LOOK


def test_more_problems_than_one_call_can_hold_stay_please_check(vision):
    vision["answer"] = ("clean", "none")
    many = [issue("contact_mismatch", kind="website", value=f"bad{n}.lk", raw_text=f"bad{n}.lk") for n in range(20)]
    counts = compare(base(*many), artifacts())["counts"]
    assert counts == {"still_there": 0, "new": 0, "please_check": 4, "fixed": 16}


def test_cut_off_text(vision):
    whole = "Islandwide delivery"
    vision["answer"] = (whole, "none")
    assert only(CUT, artifacts(texts=[text(whole)]))["result"] == "fixed"
    assert only(CUT, artifacts(texts=[text("slandwide delivery", edge_contact=True)]))["result"] == "please_check"
    vision["answer"] = ("slandwide delivery", "none")
    assert only(CUT, artifacts())["result"] == "please_check"


def test_letters_drawn_apart(vision):
    zoomed = {"status": "measured", "captions_checked": 2, "captions": []}
    assert only(APART, artifacts(unjoined=zoomed))["result"] == "fixed"
    assert vision["calls"] == [], "the normal check already read the zoomed captions"
    for letters, expected in (("joined", "fixed"), ("apart", "please_check"), ("unclear", "please_check")):
        vision["answer"] = ("ප්\u200dරශ්න තියෙනවද", letters)
        assert only(APART, artifacts())["result"] == expected


def test_a_word_flagged_only_for_its_joiner_is_judged_on_the_picture(vision):
    """Real case (Dec 2026): the correct joined word was reported as the old mistake."""
    apart, joined = "ප්රශ්න", "ප්\u200dරශ්න"
    old = issue("sinhala_spelling", 1.5, line=f"{apart} තියෙනවද?", raw_text=f"{joined} තියෙනවද?",
                suspected_word=apart, suggested_correction=apart)
    now = artifacts(texts=[text("තියෙනවද?", 2.0), text(f"ඔයාගේ Skin එකෙත් ගොඩක් {joined}", 1.0)])
    for letters, expected in (("joined", "fixed"), ("apart", "please_check"), ("unclear", "please_check"), ("none", "please_check")):
        vision["answer"] = (f"ගොඩක් {joined}", letters)
        assert only(old, now)["result"] == expected, letters
    assert set(vision["frames"]) == {1.0}, "it looks at the caption that has the word"


def test_an_old_report_without_a_view_time_is_still_looked_at(vision):
    old = issue("contact_mismatch", 31.0, kind="website", value="wrong-site.lk", raw_text="wrong-site.lk", view_ts=None)
    assert only(old, artifacts())["result"] == "fixed"
    assert vision["frames"] == [31.0]


def test_phone_numbers_and_websites_are_compared_as_contacts():
    phone = issue("contact_mismatch", kind="phone", value="0771234567")
    assert recheck_compare.shows_problem(phone, "Call +94 77 123 4567")
    assert not recheck_compare.shows_problem(phone, "Call 077 123 4568")
    vault = issue("contact_mismatch", kind="website", value="vault.lk")
    assert recheck_compare.shows_problem(vault, "WWW.Vault . lk")
    assert not recheck_compare.shows_problem(vault, "www.supplementvault.lk")


# --- failures and the earlier version ------------------------------------------
def test_a_failure_never_raises_and_keeps_the_old_issues_open():
    with patch.object(recheck_compare, "match_issues", side_effect=RuntimeError("boom")):
        result = compare(base(SITE), artifacts())
    assert result["status"] == "unavailable"
    assert [item["result"] for item in result["items"]] == ["please_check"]
    warning = recheck_compare.unavailable_warning(result)
    assert not _is_degrading_warning(warning)
    assert recheck_compare.unavailable_warning({"status": "compared"}) is None


class FakeDb:
    """Records every query, so an ordinary upload can be shown to make none."""

    def __init__(self, videos=(), reports=()):
        self.data, self.queries = {"videos": list(videos), "reports": list(reports)}, []

    def table(self, name):
        self.queries.append(name)
        return FakeQuery(self.data[name])


class FakeQuery:
    def __init__(self, rows):
        self.rows = rows

    def select(self, _columns):
        return self

    def eq(self, key, value):
        self.rows = [row for row in self.rows if row.get(key) == value]
        return self

    def in_(self, key, values):
        self.rows = [row for row in self.rows if row.get(key) in values]
        return self

    def order(self, key, desc=False):
        self.rows = sorted(self.rows, key=lambda row: row[key], reverse=desc)
        return self

    def limit(self, count):
        self.rows = self.rows[:count]
        return self

    def execute(self):
        return SimpleNamespace(data=self.rows)


def saved(job, video, day, arts):
    return {"job_id": job, "video_id": video, "created_at": day, "full_report_json": {"artifacts": arts}}


def test_an_ordinary_upload_makes_no_query():
    db = FakeDb()
    assert recheck_compare.load_recheck_base(db, {"id": "v1", "filename": "a.mp4"}) is None
    assert recheck_compare.load_recheck_base(db, {"id": "v1", "root_video_id": None, "previous_job_id": None}) is None
    assert db.queries == []


def test_version_three_is_compared_with_two_and_inherits_what_was_not_proven(vision):
    vision["answer"] = TimeoutError("slow")
    second = artifacts([issue("black_frames", 3.0, 4.5)])
    second["recheck"] = compare(base(SITE, issue("silence", 9.0, 11.0)), second)
    assert second["recheck"]["counts"] == {"still_there": 0, "new": 1, "please_check": 1, "fixed": 1}
    db = FakeDb(
        videos=[{"id": "v2", "root_video_id": "v1"}, {"id": "v3", "root_video_id": "v1"}],
        reports=[
            saved("job-1", "v1", "2026-12-01", artifacts([SITE])), saved("job-2", "v2", "2026-12-02", second),
        ],
    )
    loaded = recheck_compare.load_recheck_base(db, {"id": "v3", "root_video_id": "v1", "previous_job_id": "job-2"})
    assert (loaded["base_version"], loaded["version"], loaded["error"]) == (2, 3, None)
    assert loaded["family_ids"] == ["v1", "v2"]
    assert [(row["issue"]["check_id"], row["job_id"]) for row in loaded["issues"]] == [
        ("black_frames", "job-2"), ("contact_mismatch", "job-1"),
    ]


def test_an_unreadable_earlier_report_still_excludes_the_original():
    loaded = recheck_compare.load_recheck_base(
        FakeDb(videos=[{"id": "v2", "root_video_id": "v1"}]),
        {"id": "v2", "root_video_id": "v1", "previous_job_id": "gone"},
    )
    assert loaded["family_ids"] == ["v1"] and loaded["error"]
    assert compare(loaded, artifacts())["status"] == "unavailable"


# --- the pipeline ---------------------------------------------------------------
def person():
    return {"message": "Change the presenter", "detail": "3 of the last 5", "recent_count": 3, "matched": True}


def run_pipeline(recheck_base):
    ctx = pipeline._ctx()
    ctx.recheck_base = recheck_base
    task = SimpleNamespace(result={"status": "measured", "presenters": [person()]}, seconds=0.1, join=lambda *_: None)
    with patch.object(pipeline, "_ctx", return_value=ctx), \
         patch("worker.orchestrator.PresenterAnalysisTask", create=True), \
         patch.object(type(ctx), "report_progress", lambda self, *_: setattr(self, "presenter_task", task)):
        return pipeline._run_with("none")["artifacts"]


def test_an_ordinary_job_is_unchanged():
    with patch("worker.orchestrator.compare_versions", side_effect=AssertionError("must not run")):
        result = run_pipeline(None)
    assert "recheck" not in result
    assert result["presenters"]["presenters"] == [person()]


def test_a_recheck_adds_the_comparison_and_changes_nothing_else():
    plain, checked = run_pipeline(None), run_pipeline(base(issue("black_frames")))
    recheck = checked.pop("recheck")
    assert [item["result"] for item in recheck["items"]] == ["please_check"]
    shown = checked["presenters"]["presenters"][0]
    assert (shown["message"], shown["detail"], shown["recent_count"]) == (None, None, 3)
    for key in ("findings", "issues", "prediction_status", "job_status", "failed_stages", "report"):
        assert checked.get(key) == plain.get(key), key


def test_own_versions_are_left_out_of_the_repetition_check():
    rows = {"content_features": [{"post_id": p, "features": {}} for p in ("v1", "other")], "content_embeddings": []}

    class Db:
        def table(self, name):
            chain = SimpleNamespace(data=rows.get(name, []))
            for method in ("select", "order", "limit", "eq", "insert", "update"):
                setattr(chain, method, lambda *_a, **_k: chain)
            chain.execute = lambda: chain
            return chain

    def run(recheck_base):
        ctx = pipeline._ctx()
        ctx.recheck_base = recheck_base
        seen = {}

        def novelty(**kwargs):
            seen.update(kwargs)
            return SimpleNamespace(novelty_score=90.0, repetition_risk="LOW")

        sig = SimpleNamespace(cluster_id=None, is_new_presenter=True, confidence_spread_multiplier=1.0)
        with patch("worker.orchestrator.PresenterRegistry.match_or_register_presenter", return_value=sig), \
             patch("worker.orchestrator.extract_narrative_features", return_value={}), \
             patch("worker.orchestrator.call_gemini_embedding", return_value=None), \
             patch("worker.orchestrator.SimilarityEngine.evaluate_novelty", side_effect=novelty), \
             patch("db.client.get_db", return_value=Db()):
            AnalysisOrchestrator()._run_intelligence_layer(ctx, {})
        return seen

    plain, checked = run(None), run(base())
    assert [p["post_id"] for p in plain["historical_posts"]] == ["v1", "other"]
    assert "exclude_post_ids" not in plain
    assert [p["post_id"] for p in checked["historical_posts"]] == ["other"]
    assert checked["exclude_post_ids"] == {"v1"}


def test_the_exact_duplicate_lookup_can_skip_own_versions():
    calls = []

    class Query:
        def __getattr__(self, name):
            if name == "not_":
                return self
            return lambda *args: calls.append((name, args)) or self

        data: list = []

    with patch("db.client.get_db", return_value=SimpleNamespace(table=lambda _n: Query())):
        SimilarityEngine.check_duplicate_in_db("abc", "v3")
        assert "in_" not in [name for name, _ in calls]
        SimilarityEngine.check_duplicate_in_db("abc", "v3", exclude_post_ids={"v2", "v1"})
    assert ("in_", ("post_id", ["v1", "v2"])) in calls


# --- the PDF --------------------------------------------------------------------
def pdf_report(recheck=None):
    arts = {"findings": {"items": [SITE]}, "checks": {"contact_mismatch": "measured"}}
    return {"status": "completed", "artifacts": {**arts, **({"recheck": recheck} if recheck else {})}}


def test_the_pdf_shows_the_comparison_only_for_a_fixed_version(vision, tmp_path):
    plain = export_pdf.build_pdf_sections(pdf_report())
    assert "recheck" not in [section["kind"] for section in plain]
    vision["answer"] = (GOOD, "none")
    recheck = compare(base(SITE, SPELL, issue("black_frames", 3.0, 4.5)), artifacts([SITE, issue("silence", 9.0, 11.0)], [text(GOOD)]))
    sections = export_pdf.build_pdf_sections(pdf_report(recheck))
    assert [s for s in sections if s["kind"] != "recheck"] == plain
    section = next(s for s in sections if s["kind"] == "recheck")
    assert section["heading"] == "CHANGES SINCE VERSION 1"
    assert "Still there: 1 · New: 1 · Please check: 0 · Fixed: 2" in section["sentence"]
    assert section["items"][1]["before"]["text"] == "Not in version 1."
    path = export_pdf.render_pdf(sections * 4, tmp_path / "v2.pdf")  # several pages
    assert path.stat().st_size > 5000


def test_the_pdf_says_when_the_comparison_did_not_run():
    sections = export_pdf.build_pdf_sections(pdf_report({**base(), "status": "unavailable", "reason": "x", "items": []}))
    assert any("The comparison did not run: x." == s.get("sentence") for s in sections)


# --- the migration ---------------------------------------------------------------
def test_migration_075_only_adds():
    db_dir = Path(__file__).resolve().parents[1] / "db"
    name = "migration_075_video_versions.sql"
    sql = (db_dir / name).read_text(encoding="utf-8")
    code = "\n".join(line for line in sql.splitlines() if not line.strip().startswith("--"))
    assert name in [m.name for m in discover(db_dir)]
    assert destructive_reasons(code) == [] and non_idempotent_reasons(code) == []
    assert not re.search(r"\b(DROP|DELETE|UPDATE|INSERT|TRUNCATE|NOT NULL\s*[,;])", code.replace("IS NOT NULL", ""))
    assert code.count("ADD COLUMN IF NOT EXISTS") == 2
