import sys
from pathlib import Path

# Ensure backend root is always on sys.path regardless of CWD
backend_dir = str(Path(__file__).resolve().parent.parent)
if backend_dir not in sys.path:
    sys.path.insert(0, backend_dir)


def pytest_addoption(parser):
    parser.addoption(
        "--run-supabase-integration",
        action="store_true",
        default=False,
        help="run tests requiring an explicitly disposable Supabase project",
    )


import pytest  # noqa: E402


@pytest.fixture(autouse=True)
def _no_live_youtube_api(monkeypatch):
    """Tests never call the real YouTube Data API, even when a key is in the env."""
    try:
        from competitors import youtube_channel_api
    except Exception:
        return
    monkeypatch.setattr(youtube_channel_api, "api_key", lambda: "")
