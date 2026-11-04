"""eval/ocr_eval.py — the on-screen text (OCR) sensor and the text checks, live.

P5 TEXT Part 2 STEP 3. No full analysis: this runs ``preprocessor/ocr_facts.py``
(stills -> Gemini facts) plus the four text checks, and nothing else. No report,
no judge, no database.

What it prints, per model:

* the 6 injected text defects found (check id and time, tolerance 0.5 s),
* false positives on the 9 text controls (must be 0),
* false positives on camera movement and blur heavy (must be 0),
* the two real jade_roller typos found (of 2),
* EXACTNESS: the injected string returned character for character,
* frames sent, seconds, tokens in/out and the cost per video.

Usage:
    python eval/make_defect_clips.py                  # once, builds the clips
    python eval/ocr_eval.py --list-models
    python eval/ocr_eval.py --models gemini-3.1-flash-lite,gemini-3.8-flash
    python eval/ocr_eval.py --models gemini-3.8-flash --repeat 3
"""

from __future__ import annotations

import argparse
import json
import sys
import time
from datetime import datetime, timezone
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
BACKEND = REPO_ROOT / "backend"
EVAL_DIR = Path(__file__).resolve().parent
for entry in (BACKEND, EVAL_DIR):
    if str(entry) not in sys.path:
        sys.path.insert(0, str(entry))

try:  # the backend .env holds FFMPEG_PATH/FFPROBE_PATH on this machine
    from dotenv import load_dotenv

    load_dotenv(BACKEND / ".env")
except Exception:  # pragma: no cover - dotenv is optional here
    pass

VIDEO_DIR = REPO_ROOT.parent / "Test" / "ALL VIDEOS"
CLIP_DIR = EVAL_DIR / "out" / "defect_clips"
MANIFEST = CLIP_DIR / "manifest.json"
TEST_INPUTS = EVAL_DIR / "ground_truth" / "text_test"
OUT_DIR = EVAL_DIR / "out"
TIME_TOLERANCE_SEC = 0.5

GOLDEN_VIDEOS = (
    "cosmetic lk camera movement video + edits.mp4",
    "blur heavy.mp4",
    "jade_roller.mp4",
    "full edited.mp4",
)
# The user's notes: these two real on-screen typos on jade_roller are TRUE positives.
JADE_TYPOS = ("Flfwlass", "Roship")

# The strings that must come back character for character (exactness).
EXPECTED_TEXT = {
    "defect_text_brand_typo.mp4": "Garnnier",
    "defect_text_brand_typo_d2.mp4": "Flfwlass",
    "defect_text_term_typo.mp4": "Roship",
    "defect_text_cutoff.mp4": "COSMETICS.LK SALE",
    "defect_text_wrong_phone.mp4": "0771234567",
    "defect_text_watermark.mp4": "CapCut",
}

TEXT_CHECK_IDS = ("text_cutoff", "spelling_catalog", "contact_mismatch", "watermark")

# Verified against the official pages on 2026-11-04 (see the printed header):
#   https://ai.google.dev/gemini-api/docs/pricing
#   https://ai.google.dev/gemini-api/docs/deprecations
MODEL_NOTES = {
    "gemini-3.8-flash": (
        "released 2026-09-02, 'No shutdown date announced' (deprecations page); "
        "$0.75 in / $3.75 out per 1M through 2026-12-31, then $1.50 / $7.50 "
        "(repo rate table, fetched 2026-11-02)"
    ),
    "gemini-3.1-flash-lite": (
        "released 2026-05-07, shutdown 2027-05-07 (deprecations page; BEFORE "
        "mid-2027), replacement gemini-3.5-flash-lite; price unverified"
    ),
    "gemini-3.7-flash": (
        "NOT benchmarked: the deprecations page says 'No shutdown date announced' "
        "and that the endpoint 'automatically routes API requests to "
        "gemini-3.8-flash', so the 2027-01-28 retirement you were told could not "
        "be verified"
    ),
}



# --------------------------------------------------------------------------- #
# configuration, one run per file
# --------------------------------------------------------------------------- #
def _imports():
    from preprocessor import ocr_facts, qc_checks
    from preprocessor.issue_gate import assemble_issues

    return {"ocr_facts": ocr_facts, "qc_checks": qc_checks,
            "assemble_issues": assemble_issues}


def config_for(api: dict, *, test_inputs: bool) -> dict:
    """The real config, or the same config pointed at the eval-only test inputs."""
    config = json.loads(json.dumps(api["qc_checks"].load_thresholds()))
    if test_inputs:
        config["catalogues"] = {
            "brand": str(TEST_INPUTS / "brand_catalog_test.txt"),
            "term": str(TEST_INPUTS / "term_catalog_test.txt"),
        }
        config["allowed_contacts"] = json.loads(
            (TEST_INPUTS / "allowed_contacts_test.json").read_text(encoding="utf-8")
        )
    return config


def evaluate(api: dict, video_path: Path, model: str, config: dict,
             max_frames: int | None = None) -> dict:
    """OCR facts + the four text checks + the issue gate, on one file."""
    started = time.perf_counter()
    facts = api["ocr_facts"].extract_ocr_facts(
        str(video_path), model=model,
        **({"max_frames": max_frames} if max_frames else {}),
    )
    context = api["qc_checks"]._Context(
        str(video_path), {"ocr": facts, "warnings": []}, config,
    )
    candidates: list = []
    statuses: dict[str, str] = {}
    for check_id in TEXT_CHECK_IDS:
        try:
            candidates.extend(api["qc_checks"].CHECK_FUNCTIONS[check_id](context))
            statuses[check_id] = "measured"
        except api["qc_checks"].CheckUnavailable as exc:
            statuses[check_id] = f"unavailable ({exc})"
    gate = api["assemble_issues"](candidates, config, stage="ocr_eval")
    return {
        "file": video_path.name,
        "issues": gate["issues"],
        "candidates": len(candidates),
        "dropped": gate["dropped_count"],
        "statuses": statuses,
        "facts": facts,
        "heights": api["qc_checks"].text_height_distribution(facts),
        "seconds": round(time.perf_counter() - started, 2),
    }


def _issue_time(issue: dict) -> float | None:
    for key in ("timestamp_start", "start_sec"):
        value = issue.get(key)
        if isinstance(value, (int, float)):
            return float(value)
        values = (issue.get("evidence") or {}).get("values") or {}
        value = values.get(key)
        if isinstance(value, (int, float)):
            return float(value)
    return None


def _readings(result: dict) -> list[str]:
    """Every reading the run saw (raw_text of the facts), for exactness."""
    return [str(entry.get("raw_text") or "") for entry in result["facts"].get("texts") or []]


def _hit(result: dict, check_id: str, expected_text: str) -> bool:
    """An issue of ``check_id`` whose evidence names the injected text."""
    for issue in result["issues"]:
        if issue.get("check_id") != check_id:
            continue
        values = (issue.get("evidence") or {}).get("values") or {}
        seen = " ".join(
            str(values.get(key) or "")
            for key in ("raw_text", "shown", "value", "watermark_name")
        )
        if expected_text.lower() in seen.lower():
            return True
    return False


# --------------------------------------------------------------------------- #
# the runs
# --------------------------------------------------------------------------- #
def load_manifest() -> dict:
    if not MANIFEST.is_file():
        raise SystemExit("no clips yet: run `python eval/make_defect_clips.py` first")
    return json.loads(MANIFEST.read_text(encoding="utf-8"))


def text_clips(manifest: dict) -> list[dict]:
    """Only the text clips (the audio/video defects are not OCR'd here)."""
    wanted = (*TEXT_CHECK_IDS, "text_too_small")
    return [
        clip for clip in manifest.get("clips") or []
        if clip.get("check_id") in wanted and (CLIP_DIR / clip["file"]).is_file()
    ]


def evaluate_clips(api: dict, model: str, manifest: dict,
                   max_frames: int | None = None) -> dict[str, dict]:
    config = config_for(api, test_inputs=True)
    results: dict[str, dict] = {}
    for clip in text_clips(manifest):
        results[clip["file"]] = {
            "clip": clip,
            "run": evaluate(api, CLIP_DIR / clip["file"], model, config, max_frames),
        }
        run = results[clip["file"]]["run"]
        print(f"    clip {clip['file']:34s} issues={len(run['issues']):2d} "
              f"frames={len(run['facts'].get('frames') or []):2d} "
              f"seconds={run['facts'].get('seconds')} status={run['facts'].get('status')}",
              flush=True)
    return results


def evaluate_golden(api: dict, model: str, repeat: int,
                    max_frames: int | None = None) -> dict[str, dict]:
    config = config_for(api, test_inputs=False)
    results: dict[str, dict] = {}
    for name in GOLDEN_VIDEOS:
        path = VIDEO_DIR / name
        if not path.is_file():
            print(f"    MISSING golden video: {name}", flush=True)
            continue
        runs = []
        for index in range(max(1, repeat)):
            run = evaluate(api, path, model, config, max_frames)
            runs.append(run)
            print(f"    video {name:42s} run {index + 1}/{repeat} "
                  f"issues={len(run['issues']):2d} "
                  f"frames={len(run['facts'].get('frames') or []):2d} "
                  f"seconds={run['facts'].get('seconds')} "
                  f"status={run['facts'].get('status')}", flush=True)
        results[name] = {"runs": runs, "run": runs[0]}
    return results


def score(clips: dict[str, dict], golden: dict[str, dict]) -> dict:
    """The numbers the ranking rule uses (defects, FPs, exactness, jade typos)."""
    defects = [item for item in clips.values() if item["clip"]["kind"] == "defect"]
    controls = [item for item in clips.values() if item["clip"]["kind"] == "control"]
    defects_found = [
        item["clip"]["file"] for item in defects
        if _hit(item["run"], item["clip"]["check_id"],
                EXPECTED_TEXT.get(item["clip"]["file"], ""))
    ]
    control_fps = [
        item["clip"]["file"] for item in controls if item["run"]["issues"]
    ]
    exact = []
    autocorrected = []
    for item in defects:
        expected = EXPECTED_TEXT.get(item["clip"]["file"], "")
        readings = _readings(item["run"])
        if any(expected in reading for reading in readings):
            exact.append(item["clip"]["file"])
        elif readings:
            autocorrected.append((item["clip"]["file"], readings[:4]))

    def _issues(name: str) -> list[dict]:
        entry = golden.get(name)
        return entry["run"]["issues"] if entry else []

    jade = golden.get("jade_roller.mp4")
    jade_readings = _readings(jade["run"]) if jade else []
    jade_found = [
        typo for typo in JADE_TYPOS
        if any(typo in reading for reading in jade_readings)
        or (jade and _hit(jade["run"], "spelling_catalog", typo))
    ]
    frames = sum(len(item["run"]["facts"].get("frames") or []) for item in clips.values())
    frames += sum(
        len(entry["run"]["facts"].get("frames") or []) for entry in golden.values()
    )
    tokens_in = sum(int(item["run"]["facts"].get("tokens_in") or 0) for item in clips.values())
    tokens_out = sum(int(item["run"]["facts"].get("tokens_out") or 0) for item in clips.values())
    costs = []
    for item in list(clips.values()) + list(golden.values()):
        costs.append(item["run"]["facts"].get("cost_usd"))
    known = [cost for cost in costs if isinstance(cost, (int, float))]
    seconds = sum(item["run"]["facts"].get("seconds") or 0 for item in clips.values())
    seconds += sum(entry["run"]["facts"].get("seconds") or 0 for entry in golden.values())
    return {
        "defects_found": defects_found,
        "defects_total": len(defects),
        "control_fps": control_fps,
        "controls_total": len(controls),
        "camera_fp": len(_issues("cosmetic lk camera movement video + edits.mp4")),
        "blur_fp": len(_issues("blur heavy.mp4")),
        "jade_found": jade_found,
        "jade_issues": _issues("jade_roller.mp4"),
        "full_edited_issues": _issues("full edited.mp4"),
        "exact": exact,
        "autocorrected": autocorrected,
        "frames": frames,
        "tokens_in": tokens_in,
        "tokens_out": tokens_out,
        "cost_usd": round(sum(known), 6) if known else None,
        "cost_known": len(known),
        "cost_total": len(costs),
        "seconds": round(seconds, 1),
    }




# --------------------------------------------------------------------------- #
# printing
# --------------------------------------------------------------------------- #
def print_details(clips: dict[str, dict], golden: dict[str, dict]) -> None:
    print("  OCR issues on the 4 golden videos (time, raw_text, matched entry, "
          "catalogue, distance):")
    for name in GOLDEN_VIDEOS:
        entry = golden.get(name)
        if entry is None:
            print(f"    {name}: (not run)")
            continue
        issues = entry["run"]["issues"]
        if not issues:
            print(f"    {name}: none")
            continue
        for issue in issues:
            values = (issue.get("evidence") or {}).get("values") or {}
            print(f"    {name}: {issue['check_id']:18s} t={_issue_time(issue)} "
                  f"raw_text={values.get('raw_text')!r} "
                  f"entry={values.get('matched_entry')!r} "
                  f"catalogue={values.get('catalogue')!r} "
                  f"distance={values.get('distance')!r}")
            print(f"        {issue['description']}")
    print("  text-line height distribution (fraction of frame height, measure only):")
    for name in GOLDEN_VIDEOS:
        entry = golden.get(name)
        heights = (entry["run"]["heights"] if entry else []) or []
        if heights:
            middle = heights[len(heights) // 2]
            print(f"    {name}: n={len(heights)} min={heights[0]} median={middle} "
                  f"max={heights[-1]}")
        else:
            print(f"    {name}: no text lines")


def print_table(rows: list[tuple[str, dict]]) -> None:
    print("\n" + "=" * 118)
    print("RANKING TABLE (rule order: 1 cam+blur FP = 0, 2 exactness on the "
          "misspellings = 100%, 3 control FP = 0, 4 defects >= 5/6, 5 cost and speed)")
    print("=" * 118)
    print(f"{'model':24s} {'defects':>8s} {'ctrlFP':>7s} {'camFP':>6s} "
          f"{'blurFP':>7s} {'jade':>6s} {'exact':>6s} {'frames':>7s} "
          f"{'seconds':>8s} {'tokens':>13s} {'cost/video':>12s}")
    print("-" * 118)
    for model, result in rows:
        runs = max(
            1, result["defects_total"] + result["controls_total"] + len(GOLDEN_VIDEOS),
        )
        per_video = (
            f"${result['cost_usd'] / runs:.4f}" if result["cost_usd"] is not None
            else "price unverified"
        )
        print(f"{model:24s} {len(result['defects_found'])}/{result['defects_total']:<6d} "
              f"{len(result['control_fps']):>7d} {result['camera_fp']:>6d} "
              f"{result['blur_fp']:>7d} {len(result['jade_found'])}/2 "
              f"{len(result['exact'])}/{result['defects_total']:<4d} "
              f"{result['frames']:>7d} {result['seconds']:>8.1f} "
              f"{result['tokens_in']}/{result['tokens_out']:<6d} {per_video:>12s}")
    print("-" * 118)
    for model, result in rows:
        print(f"{model}:")
        print(f"  defects found: {result['defects_found']}")
        print(f"  control false positives: {result['control_fps']}")
        print(f"  exact readings: {result['exact']}")
        if result["autocorrected"]:
            print(f"  AUTOCORRECTED (not character for character): {result['autocorrected']}")
        print(f"  jade typos found: {result['jade_found']}")
        print(f"  extra issues on jade_roller: {len(result['jade_issues'])}")
        print(f"  extra issues on full edited: {len(result['full_edited_issues'])}")
        if result["cost_usd"] is not None:
            print(f"  cost: total ${result['cost_usd']} over {result['cost_total']} runs "
                  f"({result['cost_known']} priced)")
        else:
            print("  cost: price unverified")


# --------------------------------------------------------------------------- #
# the entry point
# --------------------------------------------------------------------------- #
def list_models() -> int:
    from run_golden import list_available_models

    names = list_available_models()
    print(f"{len(names)} model ids available to the configured key:")
    for name in names:
        print("  ", name)
    print("\nCandidates for the OCR stage (verified against the official docs, "
          "fetched 2026-11-04):")
    for wanted in ("gemini-3.1-flash-lite", "gemini-3.8-flash", "gemini-3.7-flash"):
        print(f"  {wanted}: {'listed' if wanted in names else 'NOT listed'}")
        print(f"    {MODEL_NOTES[wanted]}")
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="OCR sensor + text checks only (no full analysis)",
    )
    parser.add_argument("--list-models", action="store_true",
                        help="list the model ids and the price/deprecation notes")
    parser.add_argument("--models", help="comma separated model ids to benchmark")
    parser.add_argument("--repeat", type=int, default=1,
                        help="runs per golden video (default 1)")
    parser.add_argument("--no-clips", action="store_true",
                        help="skip the injected clips (golden videos only)")
    parser.add_argument("--max-frames", type=int,
                        help="cap the kept frames per file (default: the product cap, 40)")
    args = parser.parse_args(argv)

    if args.list_models:
        return list_models()

    models = [value.strip() for value in (args.models or "").split(",") if value.strip()]
    if not models:
        parser.error("--models is required (or use --list-models)")

    api = _imports()
    manifest = load_manifest()
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    payload: dict = {
        "created_at": datetime.now(timezone.utc).isoformat(),
        "repeat": args.repeat,
        "models": {},
    }
    rows: list[tuple[str, dict]] = []
    for model in models:
        print(f"\n=== model: {model} ===")
        print(f"  docs: {MODEL_NOTES.get(model, 'no note recorded')}")
        print(f"  price: {'known to the repo rate table' if _has_price(model) else 'price unverified'}")
        clips = {} if args.no_clips else evaluate_clips(
            api, model, manifest, args.max_frames)
        golden = evaluate_golden(api, model, args.repeat, args.max_frames)
        result = score(clips, golden)
        rows.append((model, result))
        payload["models"][model] = {
            "score": {key: value for key, value in result.items()
                      if key not in ("jade_issues", "full_edited_issues")},
            "golden": {
                name: {"issues": entry["run"]["issues"],
                       "status": entry["run"]["facts"].get("status")}
                for name, entry in golden.items()
            },
        }
        print_details(clips, golden)

    print_table(rows)
    out_path = OUT_DIR / f"ocr_eval_{stamp}.json"
    out_path.write_text(json.dumps(payload, indent=2) + "\n", encoding="utf-8")
    print(f"\nJSON: {out_path}")
    return 0


def _has_price(model: str) -> bool:
    from worker.cost_router import has_price

    return has_price(model)


if __name__ == "__main__":
    raise SystemExit(main())

