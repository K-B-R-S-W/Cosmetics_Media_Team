"""eval/shake_calibration.py - what camera-shake values do real and known-shaky clips produce?

No Gemini, no network: ffmpeg + OpenCV only. It prints one table so the Excellent/Good/Fair/Poor
cuts for the camera-shake metric can be chosen from data instead of guessed.

  python eval/shake_calibration.py                 # real clips in Test/ALL VIDEOS + synthetic shake
  python eval/shake_calibration.py path/to/a.mp4   # only the given clips (plus synthetic shake)

Synthetic clips take a steady real clip and add a known handheld-style wobble (sum of sines at
several frequencies, amplitude in pixels at 540 px wide). Output goes to eval/out/shake/ (gitignored).
"""

from __future__ import annotations

import os
import subprocess
import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(REPO_ROOT / "backend"))

from preprocessor.video_quality import measure_quality  # noqa: E402

VIDEO_DIR = REPO_ROOT.parent / "Test" / "ALL VIDEOS"
OUT_DIR = Path(__file__).resolve().parent / "out" / "shake"
FFMPEG_BIN = os.getenv("FFMPEG_PATH", "ffmpeg")
SOURCE_NAME = "full edited.mp4"
WIDTH = 540
# Wobble amplitude in pixels at 540 px wide: barely visible, handheld, clearly shaky.
AMPLITUDES_PX = (1.0, 3.0, 6.0, 12.0)
CLIP_SECONDS = 12


def build_shaky(source: Path, amplitude_px: float) -> Path:
    """Re-encode ``source`` with a known wobble; the crop margin equals the amplitude."""
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    target = OUT_DIR / f"synthetic_shake_{amplitude_px:g}px.mp4"
    margin = max(1, int(round(amplitude_px)) + 1)
    wobble = "({a}*(0.6*sin(2*PI*t*3.1)+0.3*sin(2*PI*t*7.7+1)+0.1*sin(2*PI*t*13.3+2)))"
    x = f"{margin}+" + wobble.format(a=amplitude_px)
    y = f"{margin}+" + wobble.format(a=amplitude_px).replace("3.1", "2.7").replace("7.7", "6.9")
    video_filter = (
        f"scale={WIDTH}:-2,crop=w=iw-{2 * margin}:h=ih-{2 * margin}:x='{x}':y='{y}':exact=1"
    )
    command = [
        FFMPEG_BIN, "-y", "-v", "error", "-t", str(CLIP_SECONDS), "-i", str(source),
        "-vf", video_filter, "-an", "-c:v", "libx264", "-crf", "18", "-pix_fmt", "yuv420p", str(target),
    ]
    subprocess.run(command, check=True, timeout=300)
    return target


def shake_row(path: Path) -> tuple[str, float | None, str]:
    result = measure_quality(path)
    row = next((m for m in result.get("metrics", []) if m.get("id") == "camera_shake"), None)
    if row is None:
        return path.name, None, "no camera_shake row"
    return path.name, row.get("value"), str(row.get("detail"))


def main(argv: list[str]) -> int:
    real = [Path(arg) for arg in argv] or sorted(VIDEO_DIR.glob("*.mp4"))
    rows = [(*shake_row(clip), "real") for clip in real if clip.exists()]
    source = VIDEO_DIR / SOURCE_NAME
    if source.exists():
        for amplitude in AMPLITUDES_PX:
            clip = build_shaky(source, amplitude)
            name, value, detail = shake_row(clip)
            rows.append((f"{name} (known {amplitude:g}px wobble)", value, detail, "synthetic"))
    print(f"{'clip':70} {'shake %':>8}  kind")
    for name, value, _detail, kind in sorted(rows, key=lambda r: (r[1] is None, r[1] or 0)):
        shown = "n/a" if value is None else f"{value:8.2f}"
        print(f"{name[:70]:70} {shown:>8}  {kind}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
