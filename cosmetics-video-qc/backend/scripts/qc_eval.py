from __future__ import annotations

import json
import sys
from pathlib import Path
from typing import Any

BACKEND_ROOT = Path(__file__).resolve().parent.parent
if str(BACKEND_ROOT) not in sys.path:
    sys.path.insert(0, str(BACKEND_ROOT))

from preprocessor import qc_checks  # noqa: E402

FIXTURES_DIR = BACKEND_ROOT / "tests" / "fixtures" / "qc"
DEFAULT_CHECKS = ("spelling_catalog", "contact_mismatch", "text_cutoff", "watermark")


def _matches(issue: qc_checks.QCIssue, expected: dict[str, Any]) -> bool:
    if expected.get("check_id") and issue.check_id != expected["check_id"]:
        return False
    if expected.get("severity") and issue.severity != expected["severity"]:
        return False
    if expected.get("title") and issue.title != expected["title"]:
        return False
    values = (issue.evidence or {}).get("values") or {}
    if expected.get("matched_entry") and values.get("matched_entry") != expected["matched_entry"]:
        return False
    needle = expected.get("description_contains")
    if needle and needle.lower() not in issue.description.lower():
        return False
    return True


def _format_issue(issue: qc_checks.QCIssue) -> str:
    values = (issue.evidence or {}).get("values") or {}
    extra = values.get("matched_entry") or values.get("value") or values.get("raw_text") or ""
    suffix = f" ({extra})" if extra else ""
    return f"{issue.check_id}:{issue.severity}:{issue.title}{suffix}"


def _format_expected(item: dict[str, Any]) -> str:
    extra = item.get("matched_entry") or item.get("description_contains") or ""
    suffix = f" ({extra})" if extra else ""
    title = item.get("title") or "*"
    return f"{item.get('check_id', '*')}:{item.get('severity', '*')}:{title}{suffix}"


def evaluate_fixture(path: Path, config: dict[str, Any]) -> dict[str, Any]:
    data = json.loads(path.read_text(encoding="utf-8"))
    artifacts: dict[str, Any] = {
        "ocr": data["ocr"],
        "preprocessor": {"duration_sec": data.get("duration_sec", 20.0)},
    }
    if isinstance(data.get("sinhala_proofread"), dict):
        artifacts["sinhala_proofread"] = data["sinhala_proofread"]
    context = qc_checks._Context("eval.mp4", artifacts, config)
    actual: list[qc_checks.QCIssue] = []
    for check_id in data.get("checks") or DEFAULT_CHECKS:
        fn = qc_checks.CHECK_FUNCTIONS[check_id]
        actual.extend(fn(context))

    expected = list(data.get("expected") or [])
    used_actual: set[int] = set()
    matched_expected = 0
    for exp in expected:
        for idx, issue in enumerate(actual):
            if idx in used_actual:
                continue
            if _matches(issue, exp):
                used_actual.add(idx)
                matched_expected += 1
                break

    missed = len(expected) - matched_expected
    false_positives = len(actual) - len(used_actual)
    fix_total = sum(1 for issue in actual if issue.severity == "MUST_FIX")
    fix_tp = sum(
        1 for idx, issue in enumerate(actual)
        if idx in used_actual and issue.severity == "MUST_FIX"
    )
    check_count = sum(1 for issue in actual if issue.severity == "RECOMMENDED")
    return {
        "name": data.get("name") or path.stem,
        "expected": expected,
        "actual": actual,
        "missed": missed,
        "false_positives": false_positives,
        "fix_total": fix_total,
        "fix_tp": fix_tp,
        "check_count": check_count,
    }


def main(fixtures_dir: Path = FIXTURES_DIR) -> int:
    config = qc_checks.load_thresholds()
    paths = sorted(fixtures_dir.glob("*.json"))
    if not paths:
        print(f"No fixtures found in {fixtures_dir}", file=sys.stderr)
        return 1

    total_fp = 0
    total_missed = 0
    total_fix = 0
    total_fix_tp = 0
    total_check = 0

    for path in paths:
        row = evaluate_fixture(path, config)
        status = "PASS" if row["false_positives"] == 0 and row["missed"] == 0 else "FAIL"
        print(f"[{status}] {row['name']}")
        exp_str = ", ".join(_format_expected(item) for item in row["expected"]) or "none"
        act_str = ", ".join(_format_issue(issue) for issue in row["actual"]) or "none"
        print(f"  expected ({len(row['expected'])}): {exp_str}")
        print(f"  actual   ({len(row['actual'])}): {act_str}")
        total_fp += row["false_positives"]
        total_missed += row["missed"]
        total_fix += row["fix_total"]
        total_fix_tp += row["fix_tp"]
        total_check += row["check_count"]

    fix_precision = (total_fix_tp / total_fix * 100.0) if total_fix > 0 else 100.0
    print("-" * 60)
    print(
        f"Totals ({len(paths)} fixtures): "
        f"FIX precision={fix_precision:.1f}% ({total_fix_tp}/{total_fix}), "
        f"false positives={total_fp}, missed defects={total_missed}, "
        f"CHECK count={total_check}"
    )
    return 0 if total_fp == 0 and total_missed == 0 else 1


if __name__ == "__main__":
    raise SystemExit(main())
