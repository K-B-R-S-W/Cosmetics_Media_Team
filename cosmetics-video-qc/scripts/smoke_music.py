"""smoke_music.py — live music smoke test: YAMNet detector -> ACRCloud -> SongFinder.

Runs each stage on one real audio sample and prints the status per stage:

    detector : music segments found / no_music_detected / detector_degraded
    ACRCloud : identified / unknown / skipped (not configured) / provider_error
    SongFinder: identified / unknown / skipped (not configured) / provider_error
    overall  : identified / unknown / provider_error / no_music_detected / detector_degraded

UNKNOWN is informational. It is never a licensing claim and never a defect.

Never prints provider keys. Usage: python scripts/smoke_music.py [--sample PATH]
"""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
BACKEND = REPO_ROOT / "backend"
sys.path.insert(0, str(BACKEND))

from dotenv import load_dotenv  # noqa: E402

load_dotenv(BACKEND / ".env")

from music.detector import MusicDetectorUnavailable, detect_music_segments_yamnet  # noqa: E402
from music.providers.acrcloud import ACRCloudProvider  # noqa: E402
from music.providers.songfinder import SongFinderProvider  # noqa: E402

DEFAULT_SAMPLE = REPO_ROOT.parent / "Test" / "ALL VIDEOS" / "jade_roller_music_sample.wav"


def _run_provider(provider, sample: Path) -> tuple[str, object | None]:
    if not provider.is_configured():
        return "skipped (not configured)", None
    try:
        match = provider.identify_sample(str(sample))
    except Exception as exc:  # provider classes normally swallow errors; be explicit here
        return f"provider_error ({type(exc).__name__})", None
    if match and getattr(match, "title", None):
        return "identified", match
    return "unknown", None


def main() -> int:
    for stream in (sys.stdout, sys.stderr):
        try:
            stream.reconfigure(encoding="utf-8", errors="replace")
        except Exception:
            pass

    parser = argparse.ArgumentParser(description="Music detection + recognition smoke test")
    parser.add_argument("--sample", default=str(DEFAULT_SAMPLE), help="audio file to analyse")
    args = parser.parse_args()

    sample = Path(args.sample)
    if not sample.exists():
        print(f"Sample not found: {sample}")
        return 1

    print(f"Sample: {sample}")
    print("=" * 78)

    print("1. YAMNet detector")
    overall = "unknown"
    try:
        segments = detect_music_segments_yamnet(str(sample))
    except MusicDetectorUnavailable as exc:
        print(f"   detector : detector_degraded ({exc})")
        print("\nOverall status: detector_degraded — no music conclusion was drawn.")
        return 1

    if not segments:
        print("   detector : no_music_detected (0 music segments)")
        print("\nOverall status: no_music_detected — no provider calls needed.")
        return 0

    print(f"   detector : {len(segments)} music segment(s)")
    for seg in segments:
        print(
            f"     - {seg.start_sec:.2f}s -> {seg.end_sec:.2f}s "
            f"(confidence {seg.confidence:.2f}, speech overlap {seg.speech_overlap_ratio:.2f})"
        )

    print("\n2. ACRCloud (primary)")
    acr_status, acr_match = _run_provider(ACRCloudProvider(), sample)
    print(f"   acrcloud : {acr_status}")
    if acr_match:
        print(f"     title  : {acr_match.title}")
        print(f"     artist : {acr_match.artist}")
        print(f"     score  : {acr_match.confidence_score}")

    print("\n3. SongFinder (fallback)")
    sf_status, sf_match = _run_provider(SongFinderProvider(), sample)
    print(f"   songfinder: {sf_status}")
    if sf_match:
        print(f"     title  : {sf_match.title}")
        print(f"     artist : {sf_match.artist}")

    if acr_match or sf_match:
        overall = "identified"
    elif acr_status.startswith("provider_error") or sf_status.startswith("provider_error"):
        overall = "provider_error"
    else:
        overall = "unknown"

    print("\n" + "=" * 78)
    print(f"Overall status: {overall}")
    if overall == "unknown":
        print("UNKNOWN is informational only: it is not a licensing conclusion and not a defect.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
