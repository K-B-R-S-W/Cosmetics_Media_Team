"""eval/ocr_eval.py — the on-screen text (OCR) sensor and the text checks, live.

P5 TEXT Part 2 STEP 3. No full analysis: this runs ``preprocessor/ocr_facts.py``
(stills -> Gemini facts) plus the four text checks, and nothing else. No report,
no judge, no database.

Run management (P5 TEXT Part 2 STEP 3, authorised rule-14 exception):

* every run gets its own folder ``eval/out/ocr_runs/<stamp>_<tag>/`` with a durable
  ``run.log``, a ``manifest.json`` and one ``results/<file>.json`` per clip/video;
* a file is SKIPPED only when its stored result is completed, ``measured`` and its
  fingerprint (model, prompt_version, catalogue hashes, contacts hash, OCR settings
  including the thinking level, frame configuration and the eval code version)
  equals the current one; failed, partial or interrupted results never count;
* each run records input, output and thinking tokens for every successful call.

Usage:
    python eval/make_defect_clips.py                  # once, builds the clips
    python eval/ocr_eval.py --list-models
    python eval/ocr_eval.py --models gemini-3.8-flash --run-tag a
    python eval/ocr_eval.py --models gemini-3.8-flash --run-tag winner-2 --no-clips
    python eval/ocr_eval.py --models gemini-3.8-flash --clips-only --no-clips ...
"""

from __future__ import annotations

import argparse
import hashlib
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


def _cf_rate_for(model: str, at: datetime | None = None) -> dict[str, float]:
    """One rate row for the eval report, from the project's single pricing source.

    RUN 5d: ``worker.cost_router.rate_for`` is date-aware, so a promo cutover is
    priced correctly instead of being frozen in a second table. The eval keeps its
    own ``{"input", "output"}`` keys so the report writer does not change.
    """
    from worker.cost_router import rate_for

    rates = rate_for(model, at=at) or {}
    return {
        "input": float(rates.get("input_per_1m") or 0.0),
        "output": float(rates.get("output_per_1m") or 0.0),
    }

VIDEO_DIR = REPO_ROOT.parent / "Test" / "ALL VIDEOS"
CLIP_DIR = EVAL_DIR / "out" / "defect_clips"
MANIFEST = CLIP_DIR / "manifest.json"
TEST_INPUTS = EVAL_DIR / "ground_truth" / "text_test"
OUT_DIR = EVAL_DIR / "out"
RUNS_DIR = OUT_DIR / "ocr_runs"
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
    "defect_text_cutoff.mp4": "COSMETICS.LK SALE",
    "defect_text_brand_typo.mp4": "Garnnier",
    "defect_text_brand_typo_d2.mp4": "Flfwlass",
    "defect_text_term_typo.mp4": "Roship",
    "defect_text_wrong_phone.mp4": "0771234567",
    "defect_text_watermark.mp4": "CapCut",
}

TEXT_CHECK_IDS = ("text_cutoff", "spelling_catalog", "contact_mismatch", "watermark")

# Cost from ACTUAL token usage; thinking tokens are billed as output.
#
# RUN 5d / Step 4: the rates come from worker.cost_router.rate_for, the single
# pricing source, instead of a second hardcoded table. Both labelled scenarios are
# kept, and each is priced at a FIXED date so a report is reproducible:
#   * pro    priced today
#   * flash  priced inside its promo window (the 3.8-flash introductory rate)
# A prompt is ~1.5K tokens, so the >200K tier never applies.
_RATE_TODAY = datetime.now(timezone.utc)
_FLASH_PROMO_END = datetime(2026, 12, 31, tzinfo=timezone.utc)
RATE_SETS = {
    "gemini-3.1-pro-preview (prompts <= 200K tokens)": _cf_rate_for(
        "gemini-3.1-pro-preview", at=_RATE_TODAY
    ),
    "gemini-3.8-flash introductory (through 2026-12-31)": _cf_rate_for(
        "gemini-3.8-flash", at=_FLASH_PROMO_END
    ),
}

# Verified against the official pages on 2026-11-04:
#   https://ai.google.dev/gemini-api/docs/pricing
#   https://ai.google.dev/gemini-api/docs/deprecations
MODEL_NOTES = {
    "gemini-3.1-pro-preview": (
        "released 2026-02-19, preview model, 'No shutdown date announced' "
        "(deprecations page, checked 2026-11-04); $2.00 in / $12.00 out per 1M for "
        "prompts up to 200K tokens (repo rate table, read from the official pricing "
        "page on 2026-11-02; our prompts are ~1.5K tokens, so the lower tier applies); "
        "default thinking is HIGH"
    ),
    "gemini-3.8-flash": (
        "released 2026-09-02, 'No shutdown date announced' (deprecations page); "
        "$0.75 in / $3.75 out per 1M through 2026-12-31, then $1.50 / $7.50 "
        "(REFERENCE ONLY: its LOW runs are discarded)"
    ),
    "gemini-3.1-flash-lite": (
        "released 2026-05-07, shutdown 2027-05-07 (deprecations page; BEFORE "
        "mid-2027), replacement gemini-3.5-flash-lite; REFERENCE ONLY: eliminated on "
        "rule 1 with 6 false positives on blur heavy"
    ),
    "gemini-3.7-flash": (
        "EXCLUDED: the deprecations page says 'No shutdown date announced' and that "
        "the endpoint 'automatically routes API requests to gemini-3.8-flash', so "
        "the 2027-01-28 retirement could not be verified"
    ),
}



# --------------------------------------------------------------------------- #
# fingerprint, run folder, resume
# --------------------------------------------------------------------------- #
def _file_hash(path: Path) -> str:
    try:
        return hashlib.sha256(path.read_bytes()).hexdigest()[:12]
    except OSError:
        return "missing"


def _imports():
    from preprocessor import ocr_facts, qc_checks
    from preprocessor.issue_gate import assemble_issues

    return {"ocr_facts": ocr_facts, "qc_checks": qc_checks,
            "assemble_issues": assemble_issues}


def code_version() -> str:
    """The eval code that produced a result (any change invalidates the cache)."""
    digest = hashlib.sha256()
    for name in ("ocr_facts.py", "qc_checks.py"):
        digest.update(_file_hash(BACKEND / "preprocessor" / name).encode())
    digest.update(_file_hash(Path(__file__)).encode())
    return digest.hexdigest()[:12]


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


def fingerprint(api: dict, model: str, config: dict, max_frames: int | None,
                thinking_level: str | None) -> dict:
    """Everything that changes a result. Equal fingerprint + completed = skip."""
    catalogues = config.get("catalogues") or {}
    brand = catalogues.get("brand") or str(BACKEND / "brand_catalog.txt")
    term = catalogues.get("term") or str(BACKEND / "term_catalog.txt")
    settings = api["ocr_facts"].ocr_settings(
        max_frames or api["ocr_facts"].MAX_KEPT_FRAMES,
    )
    settings["thinking_level"] = thinking_level or "unset"
    return {
        "model": model,
        "prompt_version": api["ocr_facts"].prompt_version(api["ocr_facts"].load_prompt()),
        "brand_catalogue": f"{Path(brand).name}:{_file_hash(Path(brand))}",
        "term_catalogue": f"{Path(term).name}:{_file_hash(Path(term))}",
        "allowed_contacts": hashlib.sha256(
            json.dumps(config.get("allowed_contacts") or {}, sort_keys=True).encode()
        ).hexdigest()[:12],
        "ocr_settings": settings,
        "eval_code": code_version(),
    }


class Run:
    """One run folder: durable log, manifest and per-file result files."""

    def __init__(self, model: str, tag: str | None, stamp: str, fp: dict):
        name = f"{stamp}_{tag or 'run'}"
        self.dir = RUNS_DIR / name
        self.results = self.dir / "results"
        self.results.mkdir(parents=True, exist_ok=True)
        self.log_path = self.dir / "run.log"
        self.manifest_path = self.dir / "manifest.json"
        self.fingerprint = fp
        self.manifest = {
            "run": name,
            "model": model,
            "started_at": datetime.now(timezone.utc).isoformat(),
            "fingerprint": fp,
            "files": {},
        }
        self._write_manifest()

    @classmethod
    def load(cls, folder: Path) -> "Run":
        """Re-open an existing run folder (used by --recheck)."""
        run = cls.__new__(cls)
        run.dir = folder
        run.results = folder / "results"
        run.log_path = folder / "run.log"
        run.manifest_path = folder / "manifest.json"
        run.manifest = json.loads(run.manifest_path.read_text(encoding="utf-8"))
        run.fingerprint = run.manifest.get("fingerprint") or {}
        return run

    def _write_manifest(self) -> None:
        self.manifest_path.write_text(
            json.dumps(self.manifest, indent=2) + "\n", encoding="utf-8",
        )

    def log(self, message: str) -> None:
        line = f"{datetime.now(timezone.utc).strftime('%H:%M:%S')} {message}"
        print(line, flush=True)
        with self.log_path.open("a", encoding="utf-8") as handle:
            handle.write(line + "\n")

    def result_path(self, file_name: str) -> Path:
        return self.results / f"{file_name}.json"

    def cached(self, file_name: str) -> dict | None:
        """A completed, measured result with the same fingerprint; never a partial."""
        path = self.result_path(file_name)
        if not path.is_file():
            return None
        try:
            stored = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            return None
        if not stored.get("completed"):
            return None
        if stored.get("fingerprint") != self.fingerprint:
            return None
        if (stored.get("facts") or {}).get("status") != "measured":
            return None
        return stored

    def store(self, file_name: str, result: dict) -> dict:
        result = dict(result)
        result["fingerprint"] = self.fingerprint
        result["completed"] = (result.get("facts") or {}).get("status") == "measured"
        result["stored_at"] = datetime.now(timezone.utc).isoformat()
        self.result_path(file_name).write_text(
            json.dumps(result, indent=2) + "\n", encoding="utf-8",
        )
        facts = result.get("facts") or {}
        self.manifest["files"][file_name] = {
            "completed": result["completed"],
            "status": facts.get("status"),
            "issues": len(result.get("issues") or []),
            "frames": len(facts.get("frames") or []),
            "seconds": facts.get("seconds"),
            "tokens_in": facts.get("tokens_in"),
            "tokens_out": facts.get("tokens_out"),
            "tokens_thinking": facts.get("tokens_thinking"),
        }
        self._write_manifest()
        return result


def recheck(run: "Run", api: dict, max_frames: int | None,
            thinking: str | None) -> dict[str, dict]:
    """Recompute the checks from the STORED facts (no Gemini call at all).

    Used after a check change: the OCR part of the fingerprint is unchanged, only
    the check code moved, so the stored facts are still valid evidence.
    """
    results: dict[str, dict] = {}
    for path in sorted(run.results.glob("*.json")):
        stored = json.loads(path.read_text(encoding="utf-8"))
        facts = stored.get("facts") or {}
        if facts.get("status") != "measured":
            # Keep the consumed tokens in the cost total; there is nothing to recheck.
            stored["issues"] = []
            results[path.stem] = stored
            run.log(f"    {path.stem:46s} facts not measured (tokens kept in the cost)")
            continue
        config = config_for(api, test_inputs=path.stem.startswith(
            ("defect_text", "control_text", "measure_text")))
        context = api["qc_checks"]._Context(
            str(stored.get("file") or path.stem), {"ocr": facts, "warnings": []}, config,
        )
        candidates: list = []
        statuses: dict[str, str] = {}
        for check_id in TEXT_CHECK_IDS:
            try:
                candidates.extend(api["qc_checks"].CHECK_FUNCTIONS[check_id](context))
                statuses[check_id] = "measured"
            except api["qc_checks"].CheckUnavailable as exc:
                statuses[check_id] = f"unavailable ({exc})"
        gate = api["assemble_issues"](candidates, config, stage="ocr_eval_recheck")
        stored.update({
            "issues": gate["issues"],
            "candidates": len(candidates),
            "dropped": gate["dropped_count"],
            "statuses": statuses,
        })
        path.write_text(json.dumps(stored, indent=2) + "\n", encoding="utf-8")
        run.manifest["files"].setdefault(path.stem, {})["issues"] = len(gate["issues"])
        results[path.stem] = stored
        run.log(f"    {path.stem:46s} issues={len(gate['issues']):2d} (rechecked)")
    run._write_manifest()
    return results


def evaluate(api: dict, video_path: Path, model: str, config: dict,
             max_frames: int | None = None,
             thinking_level: str | None = None) -> dict:
    """OCR facts + the four text checks + the issue gate, on one file."""
    started = time.perf_counter()
    facts = api["ocr_facts"].extract_ocr_facts(
        str(video_path), model=model, thinking_level=thinking_level,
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


def evaluate_clips(api: dict, model: str, manifest: dict, run: "Run",
                   max_frames: int | None, thinking: str | None) -> dict[str, dict]:
    config = config_for(api, test_inputs=True)
    results: dict[str, dict] = {}
    for clip in text_clips(manifest):
        name = clip["file"]
        cached = run.cached(name)
        if cached is not None:
            run.log(f"    clip {name:34s} SKIPPED (completed, same fingerprint)")
            results[name] = {"clip": clip, "run": cached}
            continue
        result = run.store(
            name, evaluate(api, CLIP_DIR / name, model, config, max_frames, thinking),
        )
        results[name] = {"clip": clip, "run": result}
        facts = result["facts"]
        run.log(f"    clip {name:34s} issues={len(result['issues']):2d} "
                f"frames={len(facts.get('frames') or []):2d} "
                f"seconds={facts.get('seconds')} status={facts.get('status')}")
    return results


def evaluate_golden(api: dict, model: str, repeat: int, run: "Run",
                    max_frames: int | None, thinking: str | None) -> dict[str, dict]:
    config = config_for(api, test_inputs=False)
    results: dict[str, dict] = {}
    for name in GOLDEN_VIDEOS:
        path = VIDEO_DIR / name
        if not path.is_file():
            run.log(f"    MISSING golden video: {name}")
            continue
        runs = []
        for index in range(max(1, repeat)):
            key = name if repeat == 1 else f"{name}__r{index + 1}"
            cached = run.cached(key)
            if cached is not None:
                run.log(f"    video {key:46s} SKIPPED (completed, same fingerprint)")
                runs.append(cached)
                continue
            result = run.store(
                key, evaluate(api, path, model, config, max_frames, thinking),
            )
            runs.append(result)
            facts = result["facts"]
            run.log(f"    video {key:46s} issues={len(result['issues']):2d} "
                    f"frames={len(facts.get('frames') or []):2d} "
                    f"seconds={facts.get('seconds')} status={facts.get('status')}")
        results[name] = {"runs": runs, "run": runs[0]}
    return results


def _cost(tokens_in: int, tokens_out: int, tokens_thinking: int, rate: dict) -> float:
    """Cost from actual usage; thinking tokens are billed as output."""
    return round(
        (tokens_in / 1_000_000.0) * rate["input"]
        + ((tokens_out + tokens_thinking) / 1_000_000.0) * rate["output"],
        6,
    )


CONTROL_GROUPS = {
    "text_cutoff": "cutoff controls",
    "spelling_catalog": "spelling controls",
    "contact_mismatch": "contact controls",
    "watermark": "watermark controls",
}


def score(clips: dict[str, dict], golden: dict[str, dict]) -> dict:
    """The numbers the ranking rule uses (defects, FPs, exactness, jade typos)."""
    defects = [item for item in clips.values() if item["clip"]["kind"] == "defect"]
    controls = [item for item in clips.values() if item["clip"]["kind"] == "control"]
    defects_found = [
        item["clip"]["file"] for item in defects
        if _hit(item["run"], item["clip"]["check_id"],
                EXPECTED_TEXT.get(item["clip"]["file"], ""))
    ]
    control_fps = [item["clip"]["file"] for item in controls if item["run"]["issues"]]
    groups: dict[str, list[str]] = {label: [] for label in CONTROL_GROUPS.values()}
    for item in controls:
        if item["run"]["issues"]:
            label = CONTROL_GROUPS.get(item["clip"]["check_id"], "other controls")
            groups.setdefault(label, []).append(item["clip"]["file"])
    exact, autocorrected = [], []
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
    entries = list(clips.values()) + list(golden.values())
    frames = sum(len(item["run"]["facts"].get("frames") or []) for item in entries)
    seconds = sum(item["run"]["facts"].get("seconds") or 0 for item in entries)
    tokens_in = sum(int(item["run"]["facts"].get("tokens_in") or 0) for item in entries)
    tokens_out = sum(int(item["run"]["facts"].get("tokens_out") or 0) for item in entries)
    tokens_thinking = sum(
        int(item["run"]["facts"].get("tokens_thinking") or 0) for item in entries
    )
    retry_sec = sum(float(item["run"]["facts"].get("retry_sec") or 0) for item in entries)
    api_sec = sum(float(item["run"]["facts"].get("api_sec") or 0) for item in entries)
    costs = {
        label: _cost(tokens_in, tokens_out, tokens_thinking, rate)
        for label, rate in RATE_SETS.items()
    }
    return {
        "defects_found": defects_found,
        "defects_total": len(defects),
        "control_fps": control_fps,
        "controls_total": len(controls),
        "control_groups": groups,
        "camera_fp": len(_issues("cosmetic lk camera movement video + edits.mp4")),
        "blur_fp": len(_issues("blur heavy.mp4")),
        "jade_found": jade_found,
        "jade_issues": _issues("jade_roller.mp4"),
        "full_edited_issues": _issues("full edited.mp4"),
        "exact": exact,
        "autocorrected": autocorrected,
        "frames": frames,
        "seconds": round(seconds, 1),
        "tokens_in": tokens_in,
        "tokens_out": tokens_out,
        "tokens_thinking": tokens_thinking,
        "retry_sec": round(retry_sec, 1),
        "api_sec": round(api_sec, 1),
        "cost": costs,
        "runs": len(entries),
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
    return [str(entry.get("raw_text") or "")
            for entry in result["facts"].get("texts") or []]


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
# printing
# --------------------------------------------------------------------------- #
def print_details(run: "Run", clips: dict[str, dict], golden: dict[str, dict]) -> None:
    result = score(clips, golden)
    run.log("  false positives per control group:")
    for label, files in (result["control_groups"] or {}).items():
        run.log(f"    {label}: {len(files)} {files}")
    run.log("  OCR issues on the 4 golden videos (time, raw_text, matched entry, "
            "catalogue, distance):")
    for name in GOLDEN_VIDEOS:
        entry = golden.get(name)
        if entry is None:
            run.log(f"    {name}: (not run)")
            continue
        issues = entry["run"]["issues"]
        if not issues:
            run.log(f"    {name}: none")
            continue
        for issue in issues:
            values = (issue.get("evidence") or {}).get("values") or {}
            run.log(f"    {name}: {issue['check_id']:18s} t={_issue_time(issue)} "
                    f"raw_text={values.get('raw_text')!r} "
                    f"entry={values.get('matched_entry')!r} "
                    f"catalogue={values.get('catalogue')!r} "
                    f"distance={values.get('distance')!r} "
                    f"text_kind={values.get('text_kind')!r}")
            run.log(f"        {issue['description']}")
    run.log("  text-line height distribution (fraction of frame height, measure only):")
    for name in GOLDEN_VIDEOS:
        entry = golden.get(name)
        heights = (entry["run"]["heights"] if entry else []) or []
        if heights:
            run.log(f"    {name}: n={len(heights)} min={heights[0]} "
                    f"median={heights[len(heights) // 2]} max={heights[-1]}")
        else:
            run.log(f"    {name}: no text lines")


def print_table(run: "Run", rows: list[tuple[str, dict]]) -> None:
    run.log("=" * 132)
    run.log("RANKING TABLE (rules: 1 cam+blur FP = 0, 2 exactness on the misspellings "
            "= 100%, 3 control FP = 0, 4 defects >= 5/6, 5 cost and speed)")
    run.log("=" * 132)
    run.log(f"{'model':24s} {'def':>4s} {'ctrlFP':>6s} {'camFP':>5s} {'blurFP':>6s} "
            f"{'jade':>5s} {'exact':>6s} {'frames':>6s} {'sec':>7s} "
            f"{'in':>8s} {'out':>7s} {'think':>7s} {'cost@intro':>11s} {'cost@std':>10s}")
    run.log("-" * 132)
    for model, result in rows:
        intro = result["cost"]["introductory (through 2026-12-31)"]
        std = result["cost"]["standard (from 2027-01-01)"]
        run.log(f"{model:24s} {len(result['defects_found'])}/{result['defects_total']:<2d} "
                f"{len(result['control_fps']):>6d} {result['camera_fp']:>5d} "
                f"{result['blur_fp']:>6d} {len(result['jade_found'])}/2 "
                f"{len(result['exact'])}/{result['defects_total']:<4d} "
                f"{result['frames']:>6d} {result['seconds']:>7.1f} "
                f"{result['tokens_in']:>8d} {result['tokens_out']:>7d} "
                f"{result['tokens_thinking']:>7d} {intro:>11.4f} {std:>10.4f}")
    run.log("-" * 132)
    for model, result in rows:
        run.log(f"{model}:")
        run.log(f"  defects found: {result['defects_found']}")
        run.log(f"  control false positives: {result['control_fps']}")
        run.log(f"  exact readings: {result['exact']}")
        if result["autocorrected"]:
            run.log(f"  AUTOCORRECTED: {result['autocorrected']}")
        run.log(f"  jade typos found: {result['jade_found']}")
        run.log(f"  extra issues on jade_roller: {len(result['jade_issues'])}")
        run.log(f"  extra issues on full edited: {len(result['full_edited_issues'])}")
        for label, value in result["cost"].items():
            run.log(f"  cost at {label}: ${value:.4f} over {result['runs']} runs")
        run.log(f"  api seconds: {result['api_sec']}  retry/backoff seconds: "
                f"{result['retry_sec']}")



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


def _has_price(model: str) -> bool:
    from worker.cost_router import has_price

    return has_price(model)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="OCR sensor + text checks only (no full analysis)",
    )
    parser.add_argument("--list-models", action="store_true",
                        help="list the model ids and the price/deprecation notes")
    parser.add_argument("--models", help="comma separated model ids to benchmark")
    parser.add_argument("--repeat", type=int, default=1,
                        help="runs per golden video inside this run (default 1)")
    parser.add_argument("--no-clips", action="store_true",
                        help="skip the injected clips (golden videos only)")
    parser.add_argument("--max-frames", type=int,
                        help="cap the kept frames per file (default: the product cap)")
    parser.add_argument("--thinking", help="OCR thinking level (MEDIUM or HIGH); "
                                          "default: GEMINI_OCR_THINKING_LEVEL or unset")
    parser.add_argument("--run-tag", help="name for this run folder")
    parser.add_argument("--recheck",
                        help="recompute the checks from an existing run folder "
                             "(stored facts only, no Gemini call)")
    args = parser.parse_args(argv)

    if args.list_models:
        return list_models()

    models = [value.strip() for value in (args.models or "").split(",") if value.strip()]
    if not models and not args.recheck:
        parser.error("--models is required (or use --list-models / --recheck)")

    api = _imports()
    manifest = load_manifest()
    thinking = api["ocr_facts"].resolve_thinking_level(args.thinking)

    if args.recheck:
        run = Run.load(RUNS_DIR / args.recheck)
        stored = recheck(run, api, args.max_frames, thinking)
        by_file = {clip["file"]: clip for clip in text_clips(manifest)}
        clips: dict[str, dict] = {}
        golden: dict[str, dict] = {}
        for name, item in stored.items():
            if name in by_file:
                clips[name] = {"clip": by_file[name], "run": item}
            else:
                base = name.split("__r")[0]
                entry = golden.setdefault(base, {"runs": [], "run": item})
                entry["runs"].append(item)
        result = score(clips, golden)
        print_details(run, clips, golden)
        print_table(run, [(run.manifest.get("model"), result)])
        (run.dir / "score.json").write_text(
            json.dumps({key: value for key, value in result.items()
                        if key not in ("jade_issues", "full_edited_issues")},
                       indent=2) + "\n", encoding="utf-8",
        )
        return 0

    stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    for model in models:
        clip_config = config_for(api, test_inputs=True)
        fp = fingerprint(api, model, clip_config, args.max_frames, thinking)
        run = Run(model, args.run_tag, stamp, fp)
        run.log(f"model={model} thinking={thinking or 'unset'} "
                f"max_frames={args.max_frames or 'default'} repeat={args.repeat}")
        run.log(f"docs: {MODEL_NOTES.get(model, 'no note recorded')}")
        run.log(f"price: "
                f"{'known to the repo rate table' if _has_price(model) else 'price unverified'}")
        run.log(f"fingerprint: {json.dumps(fp, sort_keys=True)}")
        clips = {} if args.no_clips else evaluate_clips(
            api, model, manifest, run, args.max_frames, thinking)
        golden = evaluate_golden(
            api, model, args.repeat, run, args.max_frames, thinking)
        result = score(clips, golden)
        print_details(run, clips, golden)
        print_table(run, [(model, result)])
        (run.dir / "score.json").write_text(
            json.dumps({key: value for key, value in result.items()
                        if key not in ("jade_issues", "full_edited_issues")},
                       indent=2) + "\n", encoding="utf-8",
        )
        run.log(f"run folder: {run.dir}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
