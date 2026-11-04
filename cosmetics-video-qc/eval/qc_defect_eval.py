"""eval/qc_defect_eval.py — does the check suite see what was really injected?

P5 Part 1 STEP 4 (and STEP 5 for the candidate detectors). No Gemini, no network:
this runs ``run_qc_checks`` directly on every generated variant and on the four
clean golden videos, then prints

  * injected defects found x/10 (right check id, time within 0.5 s),
  * the controls that fired (they must not),
  * every issue raised on the clean videos (plus the per-channel clipping counts),
  * the unconfirmed hypotheses as INFO (printed, never asserted),
  * the candidate detectors (measure only, enabled=false) on the clean videos and
    on their own injected variants: clean firings, injected found, runtime.

Usage:
    python eval/make_defect_clips.py     # once, builds eval/out/defect_clips/
    python eval/qc_defect_eval.py        # this report
"""

from __future__ import annotations

import argparse
import json
import sys
import time
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
BACKEND = REPO_ROOT / "backend"
if str(BACKEND) not in sys.path:
    sys.path.insert(0, str(BACKEND))

EVAL_DIR = Path(__file__).resolve().parent
if str(EVAL_DIR) not in sys.path:
    sys.path.insert(0, str(EVAL_DIR))

try:  # the backend .env holds FFMPEG_PATH/FFPROBE_PATH on this machine
    from dotenv import load_dotenv

    load_dotenv(BACKEND / ".env")
except Exception:  # pragma: no cover - dotenv is optional here
    pass

VIDEO_DIR = REPO_ROOT.parent / "Test" / "ALL VIDEOS"
CLIP_DIR = EVAL_DIR / "out" / "defect_clips"
MANIFEST = CLIP_DIR / "manifest.json"
TIME_TOLERANCE_SEC = 0.5

CLEAN_VIDEOS = (
    "cosmetic lk camera movement video + edits.mp4",
    "blur heavy.mp4",
    "jade_roller.mp4",
    "full edited.mp4",
)

# The user's HYPOTHESES. Unconfirmed: printed, never asserted, never tuned to.
HYPOTHESES = {
    "blur heavy.mp4": ("loudness and sustained soft focus", ("loudness_range", "sustained_soft")),
    "jade_roller.mp4": ("resolution", ("resolution",)),
    "cosmetic lk camera movement video + edits.mp4": ("none", ()),
    "full edited.mp4": ("none", ()),
}


def _imports():
    from preprocessor.audio_loudness import measure_loudness
    from preprocessor.issue_gate import assemble_issues
    from preprocessor.qc_candidates import run_candidate_detectors
    from preprocessor.qc_checks import measure_clipping, probe_media, run_qc_checks
    from preprocessor.video_quality import measure_quality

    return {
        "measure_loudness": measure_loudness,
        "assemble_issues": assemble_issues,
        "run_candidate_detectors": run_candidate_detectors,
        "measure_clipping": measure_clipping,
        "probe_media": probe_media,
        "run_qc_checks": run_qc_checks,
        "measure_quality": measure_quality,
    }


def artifacts_for(video_path: Path, api: dict) -> dict:
    """The measurements run_qc_checks reuses (quality + loudness + duration)."""
    artifacts: dict = {"warnings": []}
    try:
        artifacts["quality"] = api["measure_quality"](video_path)
    except Exception as exc:  # noqa: BLE001 - the eval must keep going
        artifacts["quality_error"] = f"{type(exc).__name__}: {exc}"
    try:
        artifacts["audio"] = {"loudness": api["measure_loudness"](str(video_path))}
    except Exception as exc:  # noqa: BLE001
        artifacts["audio_error"] = f"{type(exc).__name__}: {exc}"
    try:
        media = api["probe_media"](video_path)
        artifacts["preprocessor"] = {"duration_sec": media.get("duration")}
    except Exception:  # noqa: BLE001
        pass
    return artifacts


def evaluate_video(video_path: Path, api: dict) -> dict:
    """run_qc_checks -> issue gate, on one file."""
    started = time.perf_counter()
    artifacts = artifacts_for(video_path, api)
    result = api["run_qc_checks"](str(video_path), artifacts, [])
    gate = api["assemble_issues"](result.get("candidates") or [], stage="qc_defect_eval")
    return {
        "issues": gate["issues"],
        "candidates": result.get("candidates") or [],
        "dropped": gate["dropped_count"],
        "warnings": result.get("warnings") or [],
        "checks": result.get("checks") or {},
        "seconds": round(time.perf_counter() - started, 2),
    }


# --------------------------------------------------------------------------- #
# comparisons
# --------------------------------------------------------------------------- #
def issue_time(issue: dict) -> float | None:
    value = issue.get("timestamp_start")
    try:
        return float(value) if value is not None else None
    except (TypeError, ValueError):
        return None


def defect_found(entry: dict, issues: list[dict]) -> tuple[bool, str]:
    """Right check id, and the time within 0.5 s when the manifest names one."""
    check_id = entry.get("check_id")
    matching = [issue for issue in issues if issue.get("check_id") == check_id]
    if not matching:
        return False, "check did not fire"
    expected_start = entry.get("start_sec")
    if expected_start is None:
        return True, "found"
    for issue in matching:
        found_at = issue_time(issue)
        if found_at is not None and abs(found_at - float(expected_start)) <= TIME_TOLERANCE_SEC:
            return True, f"found at {found_at:.1f} s"
    found_times = ", ".join(
        "none" if issue_time(issue) is None else f"{issue_time(issue):.1f} s"
        for issue in matching
    )
    return False, f"fired at {found_times}, expected {float(expected_start):.1f} s"


def report_defects(manifest: dict, results: dict) -> tuple[int, list[str]]:
    lines: list[str] = []
    found_count = 0
    defects = [clip for clip in manifest.get("clips") or [] if clip.get("kind") == "defect"]
    for entry in defects:
        issues = (results.get(entry["file"]) or {}).get("issues") or []
        ok, note = defect_found(entry, issues)
        found_count += 1 if ok else 0
        mark = "ok  " if ok else "MISS"
        lines.append(
            f"  [{mark}] {entry['check_id']:22s} {entry['file']:32s} {note}"
        )
    return found_count, lines


def report_controls(manifest: dict, results: dict) -> tuple[int, list[str]]:
    lines: list[str] = []
    fired = 0
    for entry in manifest.get("clips") or []:
        if entry.get("kind") != "control":
            continue
        issues = (results.get(entry["file"]) or {}).get("issues") or []
        if issues:
            fired += 1
            titles = "; ".join(
                f"{issue.get('check_id')}: {issue.get('title')}" for issue in issues
            )
            lines.append(f"  [FIRED] {entry['file']:32s} {titles}")
        else:
            lines.append(f"  [ok   ] {entry['file']:32s} no issue")
    return fired, lines


def issue_line(issue: dict) -> str:
    value = issue_time(issue)
    when = "" if value is None else f" at {value:.1f} s"
    severity = "FIX" if str(issue.get("severity")).upper() == "MUST_FIX" else "CHECK"
    return f"    [{severity}] {issue.get('title')}{when}"


def main(argv: list[str] | None = None) -> int:
    for stream in (sys.stdout, sys.stderr):
        try:
            stream.reconfigure(encoding="utf-8", errors="replace")
        except Exception:
            pass

    parser = argparse.ArgumentParser(description="QC defect-injection evaluation (no Gemini)")
    parser.add_argument("--clips", help="folder with the generated clips (default eval/out/defect_clips)")
    parser.add_argument("--skip-candidates", action="store_true", help="skip the candidate detectors")
    parser.add_argument("--skip-clean", action="store_true", help="skip the four clean videos")
    args = parser.parse_args(argv)

    clip_dir = Path(args.clips) if args.clips else CLIP_DIR
    manifest_path = clip_dir / "manifest.json"
    if not manifest_path.is_file():
        print(f"Manifest not found: {manifest_path}")
        print("Run: python eval/make_defect_clips.py")
        return 1
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))

    api = _imports()
    results: dict[str, dict] = {}
    print("=" * 96)
    print("QC DEFECT EVALUATION (no Gemini) — every clip is measured by run_qc_checks")
    print("=" * 96)

    for clip in manifest.get("clips") or []:
        path = clip_dir / clip["file"]
        if not path.is_file():
            print(f"  missing clip: {path}")
            continue
        results[clip["file"]] = evaluate_video(path, api)

    found, defect_lines = report_defects(manifest, results)
    total_defects = len([c for c in manifest.get("clips") or [] if c.get("kind") == "defect"])
    print(f"\nINJECTED DEFECTS FOUND {found}/{total_defects}")
    print("\n".join(defect_lines))

    fired, control_lines = report_controls(manifest, results)
    print(f"\nCONTROLS THAT FIRED {fired} (must be 0)")
    print("\n".join(control_lines))

    return _rest(args, api, clip_dir, manifest)


# --------------------------------------------------------------------------- #
# the clean videos, the clipping counts, the hypotheses and the candidates
# --------------------------------------------------------------------------- #
def clean_video_report(api: dict) -> dict[str, dict]:
    results: dict[str, dict] = {}
    print("\nCLEAN GOLDEN VIDEOS — every issue raised")
    for name in CLEAN_VIDEOS:
        path = VIDEO_DIR / name
        if not path.is_file():
            print(f"  {name}: not found at {path}")
            continue
        result = evaluate_video(path, api)
        results[name] = result
        print(f"  {name}: {len(result['issues'])} issue(s)  [{result['seconds']:.1f} s]")
        for issue in result["issues"]:
            print(issue_line(issue))
        for warning in result["warnings"]:
            print(f"    warning: {warning.get('warning_type')} - {warning.get('message')}")
    return results


def clipping_report(api: dict) -> None:
    print("\nHARD CLIPPING — per-channel event counts (native sample rate, original channels)")
    for name in CLEAN_VIDEOS:
        path = VIDEO_DIR / name
        if not path.is_file():
            continue
        try:
            measured = api["measure_clipping"](path)
        except Exception as exc:  # noqa: BLE001 - the report must keep going
            print(f"  {name}: not measured ({type(exc).__name__}: {exc})")
            continue
        counts = ", ".join(
            f"{row['channel']}: {row['events']} event(s)"
            + ("" if row["first_sec"] is None else f", first {row['first_sec']} s")
            for row in measured["per_channel"]
        )
        print(f"  {name}: {measured['channels']} channel(s) @ {measured['sample_rate']} Hz - {counts}")


def hypothesis_report(clean_results: dict[str, dict]) -> None:
    print("\nHYPOTHESES (unconfirmed — printed only, never asserted, never tuned to)")
    for name, (expectation, check_ids) in HYPOTHESES.items():
        result = clean_results.get(name)
        if result is None:
            print(f"  {name}: not run")
            continue
        found_ids = {issue.get("check_id") for issue in result["issues"] if issue.get("check_id")}
        hits = [check_id for check_id in check_ids if check_id in found_ids]
        verdict = f"found {', '.join(hits)}" if hits else "not found"
        all_ids = ", ".join(sorted(found_ids)) or "none"
        print(f"  {name}: hypothesis '{expectation}' -> {verdict}; all issues: {all_ids}")


def candidate_report(api: dict, manifest: dict, clip_dir: Path) -> dict[str, dict]:
    from preprocessor.qc_candidates import CANDIDATE_CHECK_IDS

    print("\nCANDIDATE DETECTORS (measure only, enabled=false, never an issue)")
    detector = api["run_candidate_detectors"]
    clean_firings = {check_id: 0 for check_id in CANDIDATE_CHECK_IDS}
    runtime = 0.0
    for name in CLEAN_VIDEOS:
        path = VIDEO_DIR / name
        if not path.is_file():
            continue
        result = detector(path)
        runtime += float(result.get("seconds") or 0.0)
        summary = ", ".join(
            f"{check_id}={len(result.get(check_id) or [])}" for check_id in CANDIDATE_CHECK_IDS
        )
        print(f"  clean {name}: {summary}  [{result.get('seconds')} s]")
        for check_id in CANDIDATE_CHECK_IDS:
            clean_firings[check_id] += len(result.get(check_id) or [])
        if result.get("error"):
            print(f"    error: {result['error']}")

    injected = {"found": 0, "total": 0}
    for clip in manifest.get("clips") or []:
        if clip.get("kind") != "candidate":
            continue
        path = clip_dir / clip["file"]
        if not path.is_file():
            continue
        result = detector(path)
        runtime += float(result.get("seconds") or 0.0)
        events = result.get(clip["check_id"]) or []
        injected["total"] += 1
        injected["found"] += 1 if events else 0
        first = events[0]["start_sec"] if events else None
        note = f"first at {first} s (injected {clip.get('start_sec')} s)" if events else "MISSED"
        print(f"  injected {clip['file']}: {clip['check_id']} fired {len(events)} time(s) - {note}"
              f"  [{result.get('seconds')} s]")

    print("\n  eligibility (clean-video firings must be 0):")
    for check_id in CANDIDATE_CHECK_IDS:
        eligible = "yes" if clean_firings[check_id] == 0 else "NO"
        print(f"    {check_id}: clean firings={clean_firings[check_id]} eligible={eligible}")
    print(f"  injected found {injected['found']}/{injected['total']}; runtime {runtime:.1f} s")
    return {"clean": clean_firings, "injected": injected, "seconds": round(runtime, 1)}


def true_peak_report(api: dict) -> None:
    """The true peak of the four clean videos: measured, printed, never an issue.

    P5 ISSUES fix: ``true_peak_headroom`` is disabled in qc_thresholds.json, so the
    number is evidence for the user (and stays in the Analyzer details), not an
    editor-facing issue.
    """
    print("\nTRUE PEAK (dBTP) — measured only (true_peak_headroom is disabled)")
    for name in CLEAN_VIDEOS:
        path = VIDEO_DIR / name
        if not path.is_file():
            print(f"  {name}: not found at {path}")
            continue
        try:
            measured = api["measure_loudness"](str(path))
        except Exception as exc:  # noqa: BLE001 - the report must keep going
            print(f"  {name}: not measured ({type(exc).__name__}: {exc})")
            continue
        peak = measured.get("true_peak_dbtp")
        shown = "not measured" if peak is None else f"{peak:+.1f} dBTP"
        print(f"  {name}: {shown}")


def _rest(args, api: dict, clip_dir: Path, manifest: dict) -> int:
    if not args.skip_clean:
        clean_results = clean_video_report(api)
        clipping_report(api)
        true_peak_report(api)
        hypothesis_report(clean_results)
    if not args.skip_candidates:
        candidate_report(api, manifest, clip_dir)
    print("\nDone. Nothing above is an issue unless run_qc_checks raised it.")
    return 0


if __name__ == "__main__":
    sys.exit(main())


