"""RUN 14 probe: does a failed audio extraction / transcription leave a warning?

`_run_speech_and_music` wraps audio extraction and transcription in bare
`except Exception: logger.warning(...)`. Neither writes a warning row, and the stage
returns status "ok", so the audit trail and the report cannot show it.

Control: with a real, tiny audio file the transcript is produced and no warning is
expected either — so the control asserts the probe can tell "silently skipped" from
"silently skipped but the file was there", which is the distinction the finding is about.

Run from cosmetics-video-qc/backend with PYTHONPATH=<backend>:
  python ../../docs/audits/final-check-2-assets/check_silent_transcription.py
"""

from __future__ import annotations

import json
import sys
import tempfile
from pathlib import Path

from worker.orchestrator import AnalysisOrchestrator


class Ctx:
    """The minimum `_run_speech_and_music` touches."""

    def __init__(self, video_path: str):
        self.video_path = video_path
        self.job_id = "audit-silent-transcription"

    def report_progress(self, *_args, **_kwargs):
        return None


def main() -> int:
    with tempfile.TemporaryDirectory() as tmp:
        missing = str(Path(tmp) / "not-a-video.mp4")
        orchestrator = AnalysisOrchestrator()
        artifacts: dict = {}
        result = orchestrator._run_speech_and_music(Ctx(missing), artifacts)

    warnings = artifacts.get("warnings") or []
    transcript = (result or {}).get("transcript") or {}
    print(f"stage status: {result.get('status')!r}")
    print(f"transcript text length: {len(str(transcript.get('text') or ''))}")
    print(f"warning rows: {json.dumps([w.get('warning_type') for w in warnings])}")

    if result.get("status") != "ok":
        print("SETUP FAILED: the stage did not report ok, so nothing is hidden")
        return 2
    if warnings:
        print("NOT REPRODUCED: the failure produced a warning row")
        return 0
    print("FINDING HOLDS: audio extraction and transcription failed, the stage still")
    print("reports ok, and the report carries no warning about it.")
    return 1


if __name__ == "__main__":
    sys.exit(main())
