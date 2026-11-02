"""golden_transcribe.py — Gemini transcripts for the golden audios, printed beside
the hand-written reference transcripts with a WER number.

Report only: there is no pass/fail threshold. Each transcript is saved next to
the audio as <name>_gemini_transcript.json so later prompts can diff it.

Usage: python scripts/golden_transcribe.py [--dir DIR] [--limit N]
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
BACKEND = REPO_ROOT / "backend"
sys.path.insert(0, str(BACKEND))

from dotenv import load_dotenv  # noqa: E402

load_dotenv(BACKEND / ".env")

from preprocessor.transcribe import transcribe  # noqa: E402

DEFAULT_DIR = REPO_ROOT.parent / "Test" / "ALL VIDEOS"


def find_reference(audio: Path) -> Path | None:
    """Hand-written transcripts use inconsistent names: <stem>.txt, <stem>.mp4.txt, ..."""
    stem = audio.name.replace("_full_audio.wav", "")
    for candidate in (f"{stem}.txt", f"{stem}.mp4.txt", f"{stem}_full_audio.txt"):
        path = audio.parent / candidate
        if path.exists():
            return path
    return None


def _normalise(text: str) -> str:
    text = re.sub(r"\[inaudible\]", " ", text.lower())
    return re.sub(r"\s+", " ", text).strip()


def main() -> int:
    # Sinhala transcripts need UTF-8 on the Windows console.
    for stream in (sys.stdout, sys.stderr):
        try:
            stream.reconfigure(encoding="utf-8", errors="replace")
        except Exception:
            pass

    parser = argparse.ArgumentParser()
    parser.add_argument("--dir", default=str(DEFAULT_DIR))
    parser.add_argument("--limit", type=int, default=0)
    args = parser.parse_args()

    base = Path(args.dir)
    if not base.is_dir():
        print(f"Audio folder not found: {base}")
        return 1

    audios = sorted(base.glob("*_full_audio.wav"))
    if args.limit:
        audios = audios[: args.limit]
    if not audios:
        print(f"No *_full_audio.wav files in {base}")
        return 1

    try:
        from jiwer import wer as word_error_rate
    except ImportError:
        word_error_rate = None
        print("jiwer is not installed; WER will be skipped.")

    for audio in audios:
        result = transcribe(str(audio))
        out_path = audio.with_name(audio.name.replace("_full_audio.wav", "_gemini_transcript.json"))
        out_path.write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8")

        reference = find_reference(audio)
        reference_text = reference.read_text(encoding="utf-8", errors="ignore") if reference else ""

        print("=" * 78)
        print(f"{audio.name}")
        print(f"  model={result['model']}  language={result['language']}  "
              f"segments={len(result['segments'])}  warnings={result['warnings']}")
        print("  --- gemini transcript ---")
        print("  " + (result["text"] or "(empty)").replace("\n", "\n  ")[:900])
        if reference:
            print(f"  --- hand-written ({reference.name}) ---")
            print("  " + reference_text.strip().replace("\n", "\n  ")[:900])
            if word_error_rate is not None:
                score = word_error_rate(_normalise(reference_text), _normalise(result["text"]))
                print(f"  WER: {score:.3f}")
        else:
            print("  (no hand-written reference found)")
        print("  --- first 2 segments ---")
        for segment in result["segments"][:2]:
            print(f"    [{segment['start']} -> {segment['end']}] ({segment['speaker']}, "
                  f"{segment['confidence']}) {segment['text']}")
        print(f"  saved: {out_path.name}")

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
