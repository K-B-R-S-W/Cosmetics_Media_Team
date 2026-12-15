"""CI gate: nothing company-specific may be committed.

Two companies share this code and must never see each other's data. This fails when a
git-tracked file looks like company data or a company secret:

  * a real env file (``.env``, ``*.env``, ``.env.local``; ``*.example`` is fine)
  * anything under ``companies/`` or named ``supplement-vault*`` / ``*competitor_directory*``
  * spreadsheets (``.xlsx``/``.xls``): competitor lists and exports belong outside git
  * a real Supabase project URL (``https://<20 chars>.supabase.co``), except the dummy
    build values

Run from anywhere inside the repo:  python scripts/ci/check_company_data.py
Exit 1 lists every offending file. ``--paths`` takes a file list (used by the tests).
"""

from __future__ import annotations

import argparse
import re
import subprocess
import sys
from pathlib import Path

FORBIDDEN_PATH = [
    (re.compile(r"(^|/)\.env($|\.(?!example$))", re.I), "env file"),
    (re.compile(r"(^|/)[^/]*\.env$", re.I), "env file"),
    (re.compile(r"(^|/)companies/", re.I), "company folder"),
    (re.compile(r"supplement[-_ ]?vault", re.I), "company-named file"),
    (re.compile(r"competitor[_-]?directory", re.I), "competitor directory"),
    (re.compile(r"\.xlsx?$", re.I), "spreadsheet"),
]
SUPABASE_URL = re.compile(r"https://([a-z0-9]{20})\.supabase\.co")
TEXT_SUFFIXES = {".py", ".js", ".jsx", ".mjs", ".ts", ".tsx", ".md", ".json", ".yml", ".yaml", ".sql", ".sh", ".ps1", ".txt", ".toml", ".env"}
# Files that exist to show or test the pattern itself.
SELF_EXEMPT = {"scripts/ci/check_company_data.py", "backend/tests/test_check_company_data.py"}


def check_path(path: str) -> list[str]:
    return [f"{path}: {reason}" for pattern, reason in FORBIDDEN_PATH if pattern.search(path)]


def check_text(path: str, text: str) -> list[str]:
    if any(path.endswith(exempt) for exempt in SELF_EXEMPT):
        return []
    return [
        f"{path}: real Supabase project URL ({match.group(1)[:4]}...)"
        for match in SUPABASE_URL.finditer(text)
        if not match.group(1).startswith("build-dummy")
    ][:1]


def tracked_files(root: Path) -> list[str]:
    out = subprocess.run(["git", "ls-files"], cwd=root, capture_output=True, text=True, check=True).stdout
    return [line for line in out.splitlines() if line]


def run(paths: list[str], root: Path) -> list[str]:
    problems: list[str] = []
    for path in paths:
        problems.extend(check_path(path))
        file = root / path
        if file.suffix.lower() in TEXT_SUFFIXES and file.is_file() and file.stat().st_size < 2_000_000:
            try:
                problems.extend(check_text(path, file.read_text(encoding="utf-8", errors="ignore")))
            except OSError:
                pass
    return problems


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--paths", nargs="*")
    args = parser.parse_args(argv)
    root = Path(subprocess.run(["git", "rev-parse", "--show-toplevel"], capture_output=True, text=True, check=True).stdout.strip())
    problems = run(args.paths if args.paths is not None else tracked_files(root), root)
    if problems:
        print("Company data must not be committed:")
        for line in problems:
            print("  " + line)
        return 1
    print("No company-specific files found in git.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
