import os
import threading
from typing import Optional
from dotenv import load_dotenv
from supabase import create_client, Client

load_dotenv()

_lock = threading.Lock()
_client: Optional[Client] = None

def get_db() -> Client:
    global _client
    if _client is not None:
        return _client
    with _lock:
        if _client is not None:
            return _client
        url = os.getenv("SUPABASE_URL")
        key = os.getenv("SUPABASE_SERVICE_ROLE_KEY")
        if not url or not key:
            raise RuntimeError(
                "Backend database access requires SUPABASE_URL and "
                "SUPABASE_SERVICE_ROLE_KEY; refusing to fall back to an anon key."
            )
        _client = create_client(url, key)
        return _client

def reset_db_client() -> None:
    global _client
    with _lock:
        _client = None


def use_noop_client() -> None:
    """Install the in-memory no-op sink. Never opens a database connection.

    Used by the golden harness in its default (non-persisting) mode and by tests.
    """
    global _client
    from db.noop_client import NoopClient

    with _lock:
        _client = NoopClient()
