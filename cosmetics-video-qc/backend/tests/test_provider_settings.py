from unittest.mock import MagicMock, patch

from config.api_keys import KeyPool
from config.provider_settings import clear_provider_settings_cache, resolve_provider_slots, resolve_provider_value


def test_saved_provider_value_precedes_environment(monkeypatch):
    monkeypatch.setenv("FACEPP_API_KEY", "environment-value")
    db = MagicMock()
    db.table.return_value.select.return_value.eq.return_value.maybe_single.return_value.execute.return_value.data = {
        "value": {"FACEPP_API_KEY": "saved-value"}
    }
    clear_provider_settings_cache()
    with patch("db.client.get_db", return_value=db):
        assert resolve_provider_value("FACEPP_API_KEY", force=True) == "saved-value"


def test_provider_value_falls_back_to_environment_without_exposing_value(monkeypatch, caplog):
    monkeypatch.setenv("YOUTUBE_API_KEY", "recognizable-fake-secret")
    clear_provider_settings_cache()
    with patch("db.client.get_db", side_effect=RuntimeError("db unavailable")):
        assert resolve_provider_value("YOUTUBE_API_KEY", force=True) == "recognizable-fake-secret"
    assert "recognizable-fake-secret" not in caplog.text


def test_forced_slot_resolution_refreshes_database_once(monkeypatch):
    for i in range(1, 6):
        monkeypatch.delenv(f"GEMINI_API_KEY_{i}", raising=False)
    monkeypatch.delenv("GEMINI_API_KEY", raising=False)
    db = MagicMock()
    db.table.return_value.select.return_value.eq.return_value.maybe_single.return_value.execute.return_value.data = {
        "value": {"GEMINI_API_KEY_1": "one", "GEMINI_API_KEY_2": "two", "GEMINI_API_KEY": "base"}
    }
    clear_provider_settings_cache()
    with patch("db.client.get_db", return_value=db) as get_db:
        assert resolve_provider_slots("GEMINI_API_KEY", 5, force=True) == ["base", "one", "two"]
    get_db.assert_called_once_with()


def test_key_pool_logs_never_include_secret_suffix(caplog):
    secret = "recognizable-provider-secret-ABCD"
    pool = KeyPool([secret], name="test")
    pool.mark_rate_limited(secret, cooldown_sec=10)
    pool.mark_daily_exhausted(secret, cooldown_sec=20)
    assert secret not in caplog.text
    assert "ABCD" not in caplog.text
