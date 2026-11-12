"""V1e — the golden harness no-persist sink never opens a database connection."""

from __future__ import annotations

from unittest.mock import patch

import db.client as db_client


def test_noop_client_never_calls_create_client():
    db_client.reset_db_client()
    try:
        with patch("db.client.create_client", side_effect=AssertionError("must not connect")):
            db_client.use_noop_client()
            client = db_client.get_db()
            result = (
                client.table("videos")
                .insert({"id": "x"})
                .select("id")
                .eq("id", "x")
                .maybe_single()
                .execute()
            )
        assert result.data == []
    finally:
        db_client.reset_db_client()
