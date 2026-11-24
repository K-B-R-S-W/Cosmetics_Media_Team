"""RUN 14 probe: does a missing quality measurement still read as "Passed"?

The orchestrator records a failed quality thread as ``quality_unavailable`` (not a
``*_failure``), so job_status stays "completed". The question is whether the PDF and
the web report still say "Passed".

Expectation from reading the code: the quality-derived checks
(sustained_soft, stutter, ...) raise CheckUnavailable, qc_checks records them as
"unavailable", and both surfaces treat an unavailable check as "Incomplete review".
This script proves that end to end instead of asserting it.

Run from cosmetics-video-qc/backend with PYTHONPATH=<backend>:
  python ../../docs/audits/final-check-2-assets/check_quality_gap_verdict.py
  python ../../docs/audits/final-check-2-assets/check_quality_gap_verdict.py --control
"""

from __future__ import annotations

import argparse
import json
import sys

from export.export_pdf import build_pdf_sections

REPORT = {
    "jobId": "audit-quality-gap",
    "filename": "audit.mp4",
    "status": "completed",
    "verdict": "READY",
    "artifacts": {"issues": {"items": []}},
}


def sections_without_quality() -> tuple[str, bool]:
    sections = build_pdf_sections(REPORT, status="completed", created_at="2026-11-24T00:00:00Z")
    label = next(section["label"] for section in sections if section["kind"] == "result")
    degraded = any(section["kind"] == "degraded" for section in sections)
    return label, degraded


def sections_with_unavailable_checks(extra: dict) -> tuple[str, bool]:
    report = json.loads(json.dumps(REPORT))
    report["artifacts"].update(extra)
    sections = build_pdf_sections(report, status="completed", created_at="2026-11-24T00:00:00Z")
    label = next(section["label"] for section in sections if section["kind"] == "result")
    degraded = any(section["kind"] == "degraded" for section in sections)
    return label, degraded


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--control", action="store_true", help="include the checks map the worker really stores")
    args = parser.parse_args()

    if args.control:
        label, degraded = sections_with_unavailable_checks({
            "checks": {"sustained_soft": "unavailable", "stutter": "unavailable"},
            "warnings": [{
                "agent": "qc_checks", "stage": "qc_checks", "warning_type": "qc_check_unavailable",
                "check_id": "sustained_soft",
                "message": "sustained_soft could not run: the sharpness measurement is missing",
            }],
        })
        print(f"control (checks map present): label={label!r} degraded_banner={degraded}")
        if label != "Incomplete review" or not degraded:
            print("CONTROL FAILED: the fixture cannot show the incomplete state")
            return 2
        print("PASS: a missing measurement reads as Incomplete review, not Passed")
        return 0

    # What the audited path can produce: quality missing, and nothing else records it.
    label, degraded = sections_without_quality()
    print(f"quality missing, no checks map: label={label!r} degraded_banner={degraded}")
    if label == "Passed":
        print("FINDING HOLDS: the PDF says Passed while no sharpness/frame-rate check ran")
        return 1
    print("NOT REPRODUCED: the PDF already refuses to say Passed")
    return 0


if __name__ == "__main__":
    sys.exit(main())
