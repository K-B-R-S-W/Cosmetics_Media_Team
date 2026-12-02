"""P4.4 — every environment variable read by the code must be in the examples.

The two example files are the only documentation of the deployment surface, so a
new ``os.getenv``/``process.env`` read that nobody documented is a defect. This
test scans the code for the names (never the values) and compares them with
``backend/.env.example`` and ``frontend/.env.example``.

Only literal reads are detected, plus a short, documented list of names the code
builds with f-strings (GEMINI_MODEL_<stage>, GEMINI_API_KEY_<n>,
APIFY_API_TOKEN_<workload>_<n>).
"""

from __future__ import annotations

import re
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
BACKEND_ROOT = REPO_ROOT / "backend"
FRONTEND_ROOT = REPO_ROOT / "frontend"

SKIP_DIRS = {"__pycache__", "node_modules", ".next", ".ruff_cache", "legacy", "data"}

PYTHON_PATTERNS = (
    re.compile(r"os\.getenv\(\s*[\"']([A-Z][A-Z0-9_]*)[\"']"),
    re.compile(r"os\.environ\.get\(\s*[\"']([A-Z][A-Z0-9_]*)[\"']"),
    re.compile(r"os\.environ\[\s*[\"']([A-Z][A-Z0-9_]*)[\"']\s*\]"),
    # backend/worker/runtime_config.py wraps os.getenv in this helper.
    re.compile(r"_positive_int\(\s*[\"']([A-Z][A-Z0-9_]*)[\"']"),
)

JS_PATTERNS = (
    re.compile(r"process\.env\.([A-Z][A-Z0-9_]*)"),
    re.compile(r"process\.env\[\s*[\"']([A-Z][A-Z0-9_]*)[\"']\s*\]"),
    # frontend/src/lib/s3Server.js reads the storage settings through this helper.
    re.compile(r"readEnv\(\s*[\"']([A-Z][A-Z0-9_]*)[\"']"),
)

# Built with f-strings, so the literal scan cannot see them.
# Kept in step with backend/agents/base.py (STAGE_MODEL_ENV),
# backend/config/api_keys.py (ONE GEMINI_API_KEY_VIDEO, P4.1),
# backend/intelligence/gemini_ads_client.py (the ads verdict settings) and
# backend/competitors/apify_client.py (APIFY_ACTORS + the _1/_2 token slots).
BACKEND_DYNAMIC_NAMES = {
    "GEMINI_MODEL_VISION",
    "GEMINI_MODEL_EVENTS",
    "GEMINI_MODEL_JUDGE",
    "GEMINI_MODEL_TRANSCRIBE",
    "GEMINI_MODEL_NARRATIVE",
    # Resolved through config.provider_settings.resolve_provider_value(), so the
    # literal os.getenv scan cannot see them.
    "GEMINI_API_KEY_VIDEO",
    "GEMINI_API_KEY_ADS",
    "GEMINI_MODEL_ADS",
    "GEMINI_THINKING_LEVEL_ADS",
    *(
        f"APIFY_API_TOKEN_{workload}{suffix}"
        for workload in (
            "INSTAGRAM",
            "TIKTOK",
            "YOUTUBE",
            "FACEBOOK",
            "META_ADS",
            "TIKTOK_ADS",
            "RESERVE",
        )
        for suffix in ("", "_1", "_2")
    ),
}

# The Settings page saves these through process.env[keyName] (a dynamic lookup);
# the list lives in frontend/src/lib/settingsKeyPolicy.js KEY_GROUPS.
FRONTEND_DYNAMIC_NAMES = {
    "GEMINI_API_KEY_VIDEO",
    "ACRCLOUD_HOST",
    "ACRCLOUD_ACCESS_KEY",
    "ACRCLOUD_ACCESS_SECRET",
    "RAPIDAPI_KEY",
    "YOUTUBE_API_KEY",
    *(
        f"APIFY_API_TOKEN_{workload}_{slot}"
        for workload in ("INSTAGRAM", "TIKTOK", "YOUTUBE", "FACEBOOK_PAGES", "META_ADS", "TIKTOK_ADS", "RESERVE", "TRENDS")
        for slot in (1, 2)
    ),
}

# Names that must NOT be documented any more. Face++ was removed completely, so a
# reappearing FACEPP_* line in either example file means a stale reference survived.
REMOVED_NAMES = ("FACEPP_API_KEY", "FACEPP_API_SECRET", "FACEPP_API_URL")

# Deliberately not documented: the platform provides them.
IGNORED_NAMES = {
    "NODE_ENV": "set by Next.js itself",
    "VERCEL": "set by the Vercel runtime",
}


def _iter_files(root: Path, suffixes: tuple[str, ...]):
    for path in root.rglob("*"):
        if not path.is_file() or path.suffix.lower() not in suffixes:
            continue
        if SKIP_DIRS.intersection(path.parts):
            continue
        yield path


def _scan(root: Path, suffixes: tuple[str, ...], patterns) -> dict[str, str]:
    """name -> first ``file:line`` that reads it."""
    found: dict[str, str] = {}
    for path in _iter_files(root, suffixes):
        try:
            text = path.read_text(encoding="utf-8", errors="ignore")
        except OSError:
            continue
        for number, line in enumerate(text.splitlines(), 1):
            for pattern in patterns:
                for match in pattern.finditer(line):
                    found.setdefault(
                        match.group(1),
                        f"{path.relative_to(REPO_ROOT).as_posix()}:{number}",
                    )
    return found


def backend_env_names() -> dict[str, str]:
    return _scan(BACKEND_ROOT, (".py",), PYTHON_PATTERNS)


def frontend_env_names() -> dict[str, str]:
    return _scan(FRONTEND_ROOT / "src", (".js", ".jsx", ".mjs"), JS_PATTERNS)


def example_names(path: Path) -> set[str]:
    names = set()
    for line in path.read_text(encoding="utf-8").splitlines():
        stripped = line.strip()
        if not stripped or stripped.startswith("#") or "=" not in stripped:
            continue
        names.add(stripped.split("=", 1)[0].strip())
    return names


def missing(names: dict[str, str], documented: set[str], extra=frozenset()) -> dict[str, str]:
    wanted = set(names) | set(extra)
    return {name: names.get(name, "dynamic name") for name in sorted(wanted - documented - set(IGNORED_NAMES))}


def test_backend_env_example_documents_every_variable_the_backend_reads():
    documented = example_names(BACKEND_ROOT / ".env.example")
    gaps = missing(backend_env_names(), documented, BACKEND_DYNAMIC_NAMES)
    assert not gaps, "backend/.env.example is missing: " + ", ".join(f"{n} ({w})" for n, w in gaps.items())


def test_frontend_env_example_documents_every_variable_the_frontend_reads():
    documented = example_names(FRONTEND_ROOT / ".env.example")
    gaps = missing(frontend_env_names(), documented, FRONTEND_DYNAMIC_NAMES)
    assert not gaps, "frontend/.env.example is missing: " + ", ".join(f"{n} ({w})" for n, w in gaps.items())


def test_the_ignore_list_is_small_and_documented():
    assert set(IGNORED_NAMES) == {"NODE_ENV", "VERCEL"}
    assert all(reason for reason in IGNORED_NAMES.values())


def test_removed_facepp_names_are_documented_nowhere():
    """Face++ was removed completely: no example file may document it again."""
    for path in (BACKEND_ROOT / ".env.example", FRONTEND_ROOT / ".env.example"):
        documented = example_names(path)
        leftovers = sorted(documented & set(REMOVED_NAMES))
        assert not leftovers, f"{path.name} still documents {', '.join(leftovers)}"


def test_the_examples_never_contain_a_real_looking_secret():
    secret_prefixes = ("AIza", "apify_api_", "eyJ", "sk-", "sk_live", "ghp_", "xoxb-")
    for path in (BACKEND_ROOT / ".env.example", FRONTEND_ROOT / ".env.example"):
        for line in path.read_text(encoding="utf-8").splitlines():
            stripped = line.strip()
            if not stripped or stripped.startswith("#") or "=" not in stripped:
                continue
            name, value = stripped.split("=", 1)
            value = value.strip()
            if not value:
                continue
            assert not value.startswith(secret_prefixes), f"{path.name}: {name} looks like a real secret"
            assert len(value) <= 80, f"{path.name}: {name} value is too long to be a placeholder"
