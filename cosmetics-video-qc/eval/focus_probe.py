"""eval/focus_probe.py — A9 focus probe (P3.3 Part C2, STEP 1; variant C in C3).

Runs ONLY the existing visual review (``agents.visual.review_visual``, the same
call path and the same whole-video input the pipeline uses) on the golden
videos with a given prompt, N times each. No pipeline, no database, no OpenCV,
no ConsensusJudge, and the production prompt is never written.

Each video is uploaded to the Gemini Files API once and the same file is reused
for the repeats; the file is deleted in a ``finally`` block and the Files API is
listed again at the end to prove it is empty.

Usage:
    python eval/focus_probe.py                       # production prompt, 3 runs
    python eval/focus_probe.py --variant c           # variant C (sustained blur)
    python eval/focus_probe.py --variant c --video "blur heavy.mp4"
    python eval/focus_probe.py --runs 1 --variant c  # cheap smoke run
    python eval/focus_probe.py --variant c --model gemini-4-argon
                                                     # variant D (model only)

Variants:
    prod  the production prompt exactly as it is (baseline)
    a     the production prompt with the "Blur, shake, or poor lighting" bullet
          replaced by the explicit focus check below (built in memory only)
    b     the same instruction as a required ``focus_assessment`` JSON field
          (``overall``: sharp | partly_soft | soft_throughout, plus
          ``soft_ranges``). Probed because variant A failed the gate; the
          agents/visual.py conversion that turned ``soft_throughout`` into one
          Must-Fix finding and ``partly_soft`` ranges longer than 2 s into
          Recommended findings was reverted when variant B failed the gate too,
          so this variant now only shows what the model itself returns.
    c     the production prompt with the blur bullet replaced by the sustained
          foreground-blur check (DURATION plus the product: 3 seconds or more,
          or most of the video). Variant D is the same prompt sent to another
          model: ``--model gemini-4-argon`` sets GEMINI_MODEL_VISION for this
          process only — ``.env`` is never touched.

A finding COUNTS only when its text mentions blur, focus, obscuring or blocking
AND its own start/end span 3 seconds or more (``run_golden.sustained_blur_findings``,
shared with the harness so there is no second implementation); on ``blur heavy``
it must also overlap 0-15 s. Short blur moments (a hand passing the camera,
motion blur on a moving hand) and intentional blur transitions/overlays do not
count.

Use ``--show-prompt`` to print the prompt that would be sent and exit (no
upload, no cost).

Gate (printed at the end, exit code 0 only when it passes):
    * ``blur heavy`` reports such a finding in EVERY run (3 of 3), and
    * ``full edited``, the camera movement video and ``jade_roller`` report NO
      such finding at Must-Fix severity in 3 of 3 runs each.
"""

from __future__ import annotations

import argparse
import os
import sys
import time
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
BACKEND = REPO_ROOT / "backend"
EVAL_DIR = Path(__file__).resolve().parent
for _path in (BACKEND, EVAL_DIR):
    if str(_path) not in sys.path:
        sys.path.insert(0, str(_path))

from dotenv import load_dotenv  # noqa: E402

load_dotenv(BACKEND / ".env")

from google import genai  # noqa: E402

import agents.visual as visual  # noqa: E402
from agents.base import (  # noqa: E402
    GEMINI_POOL,
    delete_video,
    resolve_model,
    set_usage_sink,
    upload_video,
    video_part,
)
# Reuse the harness A9 matcher so the probe and the harness agree on what a
# blur/focus finding is (no second implementation).
from run_golden import (  # noqa: E402
    BLUR_HEAVY_WINDOW_S,
    blur_findings,
    load_expected,
    overlaps_window,
    sustained_blur_findings,
)
from worker.cost_router import CostRouter  # noqa: E402

GOLDEN_JSON = EVAL_DIR / "ground_truth" / "golden_expected.json"
VIDEO_DIR = REPO_ROOT.parent / "Test" / "ALL VIDEOS"
PROMPT_PATH = BACKEND / "prompts" / "visual_prompt.txt"

# The bullet variant A replaces (kept verbatim so a prompt edit fails loudly).
BLUR_BULLET = "- Blur, shake, or poor lighting"
FOCUS_CHECK = (
    "Judge the overall sharpness of the whole video. If the footage is out of "
    "focus or soft for most of the video, report ONE finding titled 'Video out "
    "of focus' with the time range. Ignore blur that lasts under 1 second at "
    "the start, at the end, or between clips (intentional blur transitions), "
    "and ignore intentional background blur behind a sharp subject."
)

MUST_FIX = "must_fix"

# Variant B: the same instruction as a required JSON field (the conversion into
# findings lived in agents/visual.py for the probe and was reverted when variant
# B failed the gate).
FOCUS_BULLET_B = (
    "- Focus and sharpness (required field): judge the overall sharpness of the whole "
    "video and fill focus_assessment. Use \"sharp\" when the footage is in focus, "
    "\"partly_soft\" when some parts are soft or out of focus, and \"soft_throughout\" "
    "when the footage is out of focus or soft for most of the video. List every soft "
    "stretch in soft_ranges with start_sec and end_sec in seconds from the start (null "
    "when you cannot tell). Ignore blur that lasts under 1 second at the start, at the "
    "end, or between clips (intentional blur transitions), and ignore intentional "
    "background blur behind a sharp subject. Do not add a finding about sharpness: "
    "focus_assessment is the only place for it."
)
# Variant C (P3.3 Part C3): the separating rule is DURATION plus the product — a
# sustained foreground blur that hides the product is the defect, a short blur
# moment is not.
SUSTAINED_CHECK_C = (
    "Check whether the product or the subject is blurred or out of focus, or hidden "
    "behind a blurred foreground object (for example a bag, a hand, or a product held "
    "close to the camera), for a CONTINUOUS stretch of 3 seconds or more, or for most "
    "of the video. If so, report ONE finding titled 'Product out of focus or obscured' "
    "with the time range. Do NOT flag: blur that lasts under 3 seconds (a hand passing "
    "the camera, motion blur on a moving hand), intentional blur transitions at the "
    "start, at the end or between clips, intentional blurred overlays or censoring of "
    "an image, and background blur behind a sharp subject."
)
# The end of the JSON block in the production prompt (literal braces, .format()).
FOCUS_JSON_ANCHOR = "  ]\n}}"
FOCUS_JSON_BLOCK = """  ],
  "focus_assessment": {{
    "overall": "sharp | partly_soft | soft_throughout",
    "soft_ranges": [
      {{"start_sec": number or null, "end_sec": number or null}}
    ]
  }}
}}"""



def build_prompt(variant: str) -> tuple[str, str]:
    """Return (prompt_text, label). The file on disk is never modified."""
    text = PROMPT_PATH.read_text(encoding="utf-8")
    if variant == "prod":
        return text, "production"
    if variant == "b":
        if BLUR_BULLET not in text:
            raise SystemExit(
                "The production prompt no longer contains the blur bullet, so variant B "
                "cannot be built. Update BLUR_BULLET in eval/focus_probe.py."
            )
        if text.count(FOCUS_JSON_ANCHOR) != 1:
            raise SystemExit(
                "The production prompt's JSON block changed, so variant B cannot be built."
            )
        prompt = text.replace(BLUR_BULLET, FOCUS_BULLET_B)
        return prompt.replace(FOCUS_JSON_ANCHOR, FOCUS_JSON_BLOCK), "variant_b"
    if variant == "c":
        if SUSTAINED_CHECK_C in text:
            return text, "variant_c"
        if BLUR_BULLET not in text:
            raise SystemExit(
                "The production prompt no longer contains the blur bullet, so variant C "
                "cannot be built. Update BLUR_BULLET in eval/focus_probe.py."
            )
        return text.replace(BLUR_BULLET, "- " + SUSTAINED_CHECK_C), "variant_c"
    if FOCUS_CHECK in text:
        return text, "variant_a"
    if BLUR_BULLET not in text:
        raise SystemExit(
            "The production prompt no longer contains the blur bullet, so variant A "
            "cannot be built. Update BLUR_BULLET in eval/focus_probe.py."
        )
    return text.replace(BLUR_BULLET, "- " + FOCUS_CHECK), "variant_a"


def blur_hits(findings: list[dict]) -> list[dict]:
    """Blur/focus findings, using the harness A9 matcher on a report-shaped dict."""
    return blur_findings({"artifacts": {"findings": {"items": findings}}})


def sustained_hits(findings: list[dict]) -> list[dict]:
    """Sustained blur findings (3 s or longer), using the harness A9 predicate."""
    return sustained_blur_findings({"artifacts": {"findings": {"items": findings}}})


def describe(hit: dict) -> str:
    start = hit.get("timestamp_start_sec")
    end = hit.get("timestamp_end_sec")
    where = f"{start if start is not None else 'null'}-{end if end is not None else 'null'}s"
    text = " ".join(str(hit.get("description") or "").split())
    if len(text) > 160:
        text = text[:157] + "..."
    return (f'severity={hit.get("severity")} title="{hit.get("title")}" '
            f'range={where} description="{text}"')


def expects_finding(video: dict) -> bool:
    return str((video.get("blur") or {}).get("expect") or "") == "finding"


def list_uploaded_files() -> list[str]:
    client = genai.Client(api_key=GEMINI_POOL.get_key())
    return [str(getattr(item, "name", "") or "") for item in client.files.list()]


class UsageMeter:
    """Token sink for agents.base: per-model tokens, priced with the cost ledger."""

    def __init__(self) -> None:
        self.router = CostRouter(persist=False)
        self.calls: dict[str, dict[str, int]] = {}

    def __call__(self, model: str, input_tokens: int, output_tokens: int) -> None:
        bucket = self.calls.setdefault(str(model), {"calls": 0, "in": 0, "out": 0})
        bucket["calls"] += 1
        bucket["in"] += int(input_tokens or 0)
        bucket["out"] += int(output_tokens or 0)

    def report(self) -> str:
        if not self.calls:
            return "cost: no usage metadata returned (tokens unknown)"
        parts = []
        total = 0.0
        for model, bucket in sorted(self.calls.items()):
            cost = self.router.calculate_cost("gemini", model, bucket["in"], bucket["out"])
            total += cost
            parts.append(
                f"{model}: {bucket['calls']} calls, {bucket['in']} in / "
                f"{bucket['out']} out tokens, ${cost:.4f}"
            )
        return "cost: $" + f"{total:.4f} (" + "; ".join(parts) + ")"


def run_video(video: dict, runs: int, content_type: str) -> dict:
    """Upload once, run the visual review ``runs`` times, delete the file."""
    name = video["file"]
    path = VIDEO_DIR / name
    row = {
        "video": name,
        "expects_finding": expects_finding(video),
        "runs": runs,
        "with_finding": 0,
        "must_fix_runs": 0,
        "errors": 0,
    }
    expectation = "finding" if row["expects_finding"] else "no defect"
    print(f"\n{name}  ({float(video.get('duration_s') or 0.0):.1f}s, blur expectation={expectation})")

    started = time.perf_counter()
    ref = upload_video(str(path))
    print(f"  upload: {time.perf_counter() - started:.1f}s  file={getattr(ref, 'name', '?')}")
    try:
        part = video_part(ref)
        for index in range(1, runs + 1):
            began = time.perf_counter()
            try:
                result = visual.review_visual(
                    [], content_type=content_type, video=part, known_events=None
                )
            except Exception as exc:  # a failed call is a run without a finding
                row["errors"] += 1
                print(f"  run {index}: ERROR {type(exc).__name__}: {exc}")
                continue
            findings = result.get("findings") or []
            hits = blur_hits(findings)
            sustained = sustained_hits(findings)
            elapsed = time.perf_counter() - began
            # On "blur heavy" the sustained finding must also overlap 0-15 s.
            counted = sustained
            if row["expects_finding"]:
                counted = [hit for hit in sustained if overlaps_window(hit)]
            must_fix = [hit for hit in sustained if str(hit.get("severity") or "") == MUST_FIX]
            if counted:
                row["with_finding"] += 1
            if must_fix:
                row["must_fix_runs"] += 1
            if sustained:
                detail = "sustained: " + "; ".join(describe(hit) for hit in sustained)
            elif hits:
                detail = "short blur only: " + "; ".join(describe(hit) for hit in hits)
            else:
                detail = f"no blur/focus finding ({len(findings)} finding(s) in total)"
            for warning in result.get("warnings") or []:
                detail += f" | warning={warning}"
            degraded = " DEGRADED" if result.get("degraded") else ""
            print(f"  run {index}: {elapsed:.1f}s{degraded} {detail}")
    finally:
        deleted = delete_video(ref)
        print(f"  deleted from the Files API: {deleted}")
    return row


def print_table(rows: list[dict], label: str) -> None:
    print("\n" + "=" * 96)
    print(f"TABLE - {label}")
    print("=" * 96)
    header = (f"{'video':<46} {'sustained blur':<16} "
              f"must-fix sustained blur on a video that should have none")
    print(header)
    print("-" * len(header))
    for row in rows:
        found = f"{row['with_finding']}/{row['runs']}"
        if row["expects_finding"]:
            clean = "n/a (defect expected)"
        else:
            clean = f"{row['must_fix_runs']}/{row['runs']}"
        note = f"  (errors={row['errors']})" if row["errors"] else ""
        print(f"{row['video']:<46} {found:<16} {clean}{note}")


def gate(rows: list[dict], runs: int) -> bool:
    print("\nGATE")
    passed = True
    defects = [row for row in rows if row["expects_finding"]]
    clean = [row for row in rows if not row["expects_finding"]]
    for row in defects:
        ok = row["with_finding"] == runs
        passed = passed and ok
        print(f"  {row['video']}: sustained blur finding in {row['with_finding']}/{runs} runs "
              f"-> {'PASS' if ok else 'FAIL'} (needs {runs}/{runs})")
    for row in clean:
        ok = row["must_fix_runs"] == 0
        passed = passed and ok
        print(f"  {row['video']}: Must-Fix sustained blur in {row['must_fix_runs']}/{runs} runs "
              f"-> {'PASS' if ok else 'FAIL'} (needs 0/{runs})")
    print(f"  RESULT: {'PASS' if passed else 'FAIL'}")
    return passed


def main() -> int:
    parser = argparse.ArgumentParser(description="A9 focus probe (visual agent only)")
    parser.add_argument("--variant", choices=("prod", "a", "b", "c"), default="prod",
                        help="prompt to probe: production (baseline), variant A, B or C")
    parser.add_argument("--runs", type=int, default=3, help="runs per video (default 3)")
    parser.add_argument("--video", help="only probe this golden video file name")
    parser.add_argument("--model", help="GEMINI_MODEL_VISION for this probe run only "
                                       "(variant D, e.g. gemini-4-argon); .env is not changed")
    parser.add_argument("--content-type", default="product",
                        help="content_type handed to the visual prompt (default product)")
    parser.add_argument("--show-prompt", action="store_true",
                        help="print the prompt that would be sent and exit (no cost)")
    args = parser.parse_args()

    if args.runs < 1:
        print("--runs must be at least 1")
        return 2

    if args.model:
        os.environ["GEMINI_MODEL_VISION"] = args.model.strip()
    prompt_text, label = build_prompt(args.variant)
    visual._PROMPT_TEMPLATE = prompt_text
    if args.show_prompt:
        print(f"variant={label} prompt ({len(prompt_text)} chars):")
        print(prompt_text)
        return 0

    videos = load_expected(GOLDEN_JSON)["videos"]
    if args.video:
        videos = [v for v in videos if v.get("file") == args.video]
        if not videos:
            print(f"No golden video named {args.video!r}")
            return 2
    missing = [v["file"] for v in videos if not (VIDEO_DIR / v["file"]).exists()]
    if missing:
        print("Golden video(s) missing from " + str(VIDEO_DIR) + ":")
        for name in missing:
            print(f"  {name}")
        return 2

    meter = UsageMeter()
    set_usage_sink(meter)
    print("=" * 96)
    print(f"FOCUS PROBE - variant={label} runs={args.runs} model={resolve_model('vision')} "
          f"content_type={args.content_type}")
    if args.model:
        print("model override: GEMINI_MODEL_VISION set for this process only (.env unchanged)")
    print("prompt source: " + str(PROMPT_PATH) + " (production file unchanged)")
    print("counting: a finding with blur/focus/obscur/blocked text spanning 3 s or more; "
          f"on blur heavy it must overlap {BLUR_HEAVY_WINDOW_S[0]:g}-{BLUR_HEAVY_WINDOW_S[1]:g} s")
    print("known_events: none (visual agent only; the pipeline passes its merged events)")
    print("=" * 96)

    rows: list[dict] = []
    try:
        for video in videos:
            rows.append(run_video(video, args.runs, args.content_type))
    finally:
        set_usage_sink(None)

    print_table(rows, label)
    passed = gate(rows, args.runs)
    print("\n" + meter.report())

    remaining = list_uploaded_files()
    if remaining:
        print(f"Files API NOT empty: {len(remaining)} file(s) left -> {remaining}")
    else:
        print("Files API empty: 0 files left")
    return 0 if passed and not remaining else 1


if __name__ == "__main__":
    raise SystemExit(main())

