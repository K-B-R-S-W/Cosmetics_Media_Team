"""Voice-vs-music calibration over the owner-labelled clips (dev tool, read-only, no network).

Runs the production measurement (preprocessor.voice_music) on every clip in
backend/calibration/videos and compares it with the owner's by-ear labels in
backend/calibration/voice_music_labels.csv. Needs torch + demucs installed locally.

Usage (repo root):  python eval/voice_music_calibration.py [--only 20,21]
Prints a table and two checks: voice presence matches the labels, and (information only) how
the clear and slightly_buried groups compare. It never edits any file.
"""

from __future__ import annotations

import argparse
import csv
import statistics
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "backend"))

from preprocessor import voice_music as vm  # noqa: E402

VIDEOS = ROOT / "backend" / "calibration" / "videos"
LABELS = ROOT / "backend" / "calibration" / "voice_music_labels.csv"
HAS_VOICE = {"clear", "slightly_buried", "tts", "sung"}


def load_labels() -> dict[str, str]:
    with LABELS.open(newline="", encoding="utf-8") as handle:
        return {row["file"]: row["voice_music"] for row in csv.DictReader(handle)}


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--only", default="", help="comma separated clip numbers")
    args = parser.parse_args()
    only = {int(x) for x in args.only.split(",") if x.strip()}
    try:
        separator = vm._demucs_separator()
    except ImportError:
        print("torch/demucs are not installed; install them locally to run this calibration.")
        return 2

    labels = load_labels()
    rows = []
    print(f"{'clip':<7}{'label':<17}{'present':<9}{'voice%':>7}{'voice_dB':>10}{'music_dB':>10}{'gap_dB':>8}{'<6dB%':>7}")
    for name, label in sorted(labels.items()):
        if only and int(name[4:6]) not in only:
            continue
        r = vm.measure_voice_music(str(VIDEOS / name), separator=separator)
        rows.append((name, label, r))
        f = lambda v: "n/a" if v is None else f"{v:.1f}"  # noqa: E731
        print(f"{name[:-4]:<7}{label:<17}{str(r.get('voice_present')):<9}{f(r.get('voice_active_pct')):>7}"
              f"{f(r.get('voice_dbfs')):>10}{f(r.get('music_dbfs')):>10}{f(r.get('voice_minus_music_db')):>8}"
              f"{f(r.get('music_within_6db_pct')):>7}")

    wrong = [n for n, label, r in rows if bool(r.get("voice_present")) != (label in HAS_VOICE)]
    print(f"\nvoice presence matches the labels on {len(rows) - len(wrong)}/{len(rows)} clips"
          + (f"; mismatches: {', '.join(wrong)}" if wrong else ""))
    for group in ("clear", "slightly_buried"):
        gaps = [r["voice_minus_music_db"] for _, label, r in rows
                if label == group and r.get("voice_minus_music_db") is not None]
        if gaps:
            print(f"{group:<16} n={len(gaps)} median gap {statistics.median(gaps):.1f} dB  range {min(gaps):.1f}..{max(gaps):.1f}")
    return 1 if wrong else 0


if __name__ == "__main__":
    raise SystemExit(main())
