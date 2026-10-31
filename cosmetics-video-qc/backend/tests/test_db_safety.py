import pytest

from db import client


def test_db_client_never_falls_back_to_anon(monkeypatch):
    monkeypatch.setenv("SUPABASE_URL", "https://example.test")
    monkeypatch.delenv("SUPABASE_SERVICE_ROLE_KEY", raising=False)
    monkeypatch.setenv("SUPABASE_ANON_KEY", "must-not-be-used")
    client.reset_db_client()
    with pytest.raises(RuntimeError, match="refusing to fall back"):
        client.get_db()
    client.reset_db_client()
