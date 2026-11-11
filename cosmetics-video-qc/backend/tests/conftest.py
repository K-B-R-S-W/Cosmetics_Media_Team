import sys
from pathlib import Path

import pytest

# Ensure backend root is always on sys.path regardless of CWD
backend_dir = str(Path(__file__).resolve().parent.parent)
if backend_dir not in sys.path:
    sys.path.insert(0, backend_dir)


@pytest.fixture(autouse=True)
def _default_llm_provider(monkeypatch):
    """Unit tests default to the real Gemini path; the live .env may say otherwise."""
    monkeypatch.setenv("LLM_PROVIDER", "gemini")


def pytest_addoption(parser):
    parser.addoption(
        "--run-supabase-integration",
        action="store_true",
        default=False,
        help="run tests requiring an explicitly disposable Supabase project",
    )
