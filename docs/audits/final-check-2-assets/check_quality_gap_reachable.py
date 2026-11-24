"""RUN 14 probe (reachability): with no quality measurement, what does the REAL
qc_checks stage produce, and what does the REAL report say?

The question is whether the "Passed with no sharpness check" path is reachable in the
worker. If qc_checks records the quality-derived checks as "unavailable", the report
carries a checks map and both surfaces say "Incomplete review" — the finding is not
reachable. If it silently reports them "measured", it is reachable.

Run from cosmetics-video-qc/backend with PYTHONPATH=<backend>:
  python ../../docs/audits/final-check-2-assets/check_quality_gap_reachable.py
  python ../../docs/audits/final-check-2-assets/check_quality_gap_reachable.py --with-quality
"""

from __future__ import annotations

import argparse
import json
import sys

from export.export_pdf import build_pdf_sections
from preprocessor.qc_checks import run_qc_checks

QUALITY = {
    "status": "measured",
    "metrics": [
        {"id": "sharpness", "value": 0.10, "detail": "low soft coverage"},
        {"id": "frame_rate", "value": 0.02, "detail": "few repeats"},
        {"id": "duration", "value": 21.0, "detail": "21 s"},
    ],
    "duration": 21.0,
}


def base_artifacts(include_quality: bool) -> dict:
    artifacts = {
        "preprocessor": {"duration": 21.0, "fps": 30, "width": 1080, "height": 1920},
        "audio": {"loudness": {"integrated_lufs": -14.0}},
        "findings": {"items": []},
        "issues": {"items": []},
    }
    if include_quality:
        artifacts["quality"] = QUALITY
    return artifacts


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--with-quality", action="store_true", help="control: quality present")
    args = parser.parse_args()

    artifacts = base_artifacts(args.with_quality)
    result = run_qc_checks("/tmp/audit-does-not-exist.mp4", artifacts=artifacts)
    checks = result.get("checks") or {}
    states = {name: checks.get(name) for name in ("sustained_soft", "stutter")}
    unavailable = [name for name, state in checks.items() if state == "unavailable"]
    print(f"quality present: {args.with_quality}")
    print(f"quality-derived check states: {states}")
    print(f"unavailable checks: {unavailable}")

    report = {
        "jobId": "audit",
        "filename": "audit.mp4",
        "status": "completed",
        "verdict": "READY",
        "artifacts": {**artifacts, "checks": checks, "issues": {"items": []}},
    }
    sections = build_pdf_sections(report, status="completed", created_at="2026-11-24T00:00:00Z")
    label = next(section["label"] for section in sections if section["kind"] == "result")
    print(f"PDF result label: {label!r}")

    if not args.with_quality:
        if label == "Passed":
            print("REACHABLE: a report with no quality measurement still prints Passed")
            return 1
        print("NOT REACHABLE: the stage itself marks the checks unavailable, so the report cannot read as Passed")
        return 0

    if label != "Passed":
        print(f"CONTROL FAILED: with quality measured the label should be Passed, got {label!r}")
        return 2
    print("PASS (control): with quality measured the report is a clean Passed")
    return 0


if __name__ == "__main__":
    sys.exit(main())
