"""Pre-commit secret scan: no token value and no token-shaped string may be committed.

This is the check the brief requires before committing. It reads the token values from
backend/.env IN PROCESS and never prints them: it reports only a count per file, so the
scan itself cannot leak what it is looking for.

It scans:
  * the exact values of APIFY_API_TOKEN_PRODUCT_INTEL_1 and _2;
  * the literal prefix ``apify_api_`` (any Apify token, not just ours);
  * the other Apify slot values, so a wrong slot cannot be pasted in by accident.

Run:
    python scripts/secret_scan.py [--root .]
Exit code 0 means clean, 1 means a hit.
"""

from __future__ import annotations

import argparse
import os
import sys
from pathlib import Path

AUDIT_ROOT = Path(__file__).resolve().parent.parent
REPO_ROOT = AUDIT_ROOT.parents[2]
BACKEND = REPO_ROOT / "cosmetics-video-qc" / "backend"

# Token-shaped literals that must never appear in the audit.
FORBIDDEN_LITERALS = ("apify_api_",)

# Files that legitimately contain the literal ``apify_api_``: a secret DETECTOR (the
# build-archive scanner), the Settings UI placeholders, and the test that asserts the
# example files never contain a real secret. These are pre-existing and unchanged by
# Phase 0; they are reported separately instead of failing the scan, so a real leak in
# a NEW file can never hide behind them.
ALLOWED_LITERAL_FILES = {
    "cosmetics-video-qc/scripts/build_support_archive.py": "contains the secret-detection regex itself",
    "cosmetics-video-qc/frontend/src/app/settings/page.jsx": "input placeholders, not values",
    "cosmetics-video-qc/backend/tests/test_env_example_complete.py": "the test that forbids it",
    # This scanner necessarily contains the literal it searches for.
    "docs/audits/product-intel-phase0/scripts/secret_scan.py": "the scanner itself",
}

# .env files hold the real secrets and are gitignored; scanning them proves nothing
# about what is committed, and reporting them as a leak would be false.
SKIPPED_FILE_NAMES = {".env", ".env.local", ".env.development", ".env.production"}

# Env names whose VALUES are secrets. Values are read, compared, never printed.
SECRET_ENV_NAMES = (
    "APIFY_API_TOKEN_PRODUCT_INTEL_1",
    "APIFY_API_TOKEN_PRODUCT_INTEL_2",
    "APIFY_API_TOKEN_INSTAGRAM_1",
    "APIFY_API_TOKEN_TIKTOK_1",
    "APIFY_API_TOKEN_YOUTUBE_1",
    "APIFY_API_TOKEN_FACEBOOK_PAGES_1",
    "APIFY_API_TOKEN_META_ADS_1",
    "APIFY_API_TOKEN_TIKTOK_ADS_1",
    "APIFY_API_TOKEN_GOOGLE_ADS_1",
    "SUPABASE_SERVICE_ROLE_KEY",
    "GEMINI_API_KEY_VIDEO",
    "OPENROUTER_API_KEY",
    "RAPIDAPI_KEY",
    "ACRCLOUD_ACCESS_SECRET",
    "COMMANDCODE_API_KEY",
)

SKIP_DIRS = {
    ".git", "node_modules", "__pycache__", ".next", ".ruff_cache", ".pytest_cache",
    "test-results", ".kilo",
}
SKIP_SUFFIXES = {".zip", ".png", ".jpg", ".jpeg", ".gif", ".webp", ".pdf", ".mp4",
                 ".mp3", ".wav", ".ico", ".woff", ".woff2", ".ttf"}
MAX_BYTES = 2_000_000


def secret_values() -> dict[str, str]:
    """name -> value for every secret that is actually set. Never returned to stdout."""
    from dotenv import load_dotenv

    load_dotenv(BACKEND / ".env")
    values = {}
    for name in SECRET_ENV_NAMES:
        value = (os.getenv(name) or "").strip()
        # A short value cannot be a real token and would produce nonsense matches.
        if len(value) >= 16:
            values[name] = value
    return values


def iter_files(root: Path):
    for path in root.rglob("*"):
        if not path.is_file():
            continue
        if SKIP_DIRS.intersection(path.parts):
            continue
        if path.suffix.lower() in SKIP_SUFFIXES:
            continue
        if path.name in SKIPPED_FILE_NAMES:
            continue
        try:
            if path.stat().st_size > MAX_BYTES:
                continue
        except OSError:
            continue
        yield path


def scan(root: Path, values: dict[str, str]) -> tuple[list[dict], list[dict]]:
    """(failing hits, allowed-by-design hits). Only the first list fails the scan."""
    hits = []
    allowed = []
    for path in iter_files(root):
        try:
            text = path.read_text(encoding="utf-8", errors="ignore")
        except OSError:
            continue
        relative_path = str(path.relative_to(root)).replace("\\", "/")
        for literal in FORBIDDEN_LITERALS:
            if literal in text:
                record = {
                    "file": relative_path,
                    "kind": "forbidden literal",
                    "match": literal,
                }
                if relative_path in ALLOWED_LITERAL_FILES:
                    record["reason"] = ALLOWED_LITERAL_FILES[relative_path]
                    allowed.append(record)
                else:
                    hits.append(record)
        for name, value in values.items():
            if value in text:
                # Report the VARIABLE NAME only; the value is never echoed.
                hits.append({
                    "file": relative_path,
                    "kind": "secret value",
                    "match": f"value of {name}",
                })
    return hits, allowed


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Pre-commit secret scan")
    parser.add_argument("--root", default=str(REPO_ROOT))
    args = parser.parse_args(argv)

    root = Path(args.root).resolve()
    values = secret_values()
    print(f"scanning {root}")
    print(f"secret values loaded (names only): {len(values)}")
    for name in values:
        print(f"  - {name}")

    hits, allowed = scan(root, values)
    print()
    if allowed:
        print(f"allowed by design ({len(allowed)}, pre-existing and unchanged):")
        for hit in allowed:
            print(f"  {hit['file']}: {hit['reason']}")
        print()
    if hits:
        print(f"FAILED: {len(hits)} hit(s)")
        for hit in hits:
            print(f"  {hit['file']}: {hit['kind']} ({hit['match']})")
        return 1
    print("CLEAN: no token value and no unapproved 'apify_api_' literal in the tree.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
