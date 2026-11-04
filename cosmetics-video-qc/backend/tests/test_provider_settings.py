from unittest.mock import MagicMock, patch

from config.api_keys import GEMINI_KEY, MissingProviderKeyError, ProviderKey
from config.provider_settings import clear_provider_settings_cache, resolve_provider_slots, resolve_provider_value


def test_saved_provider_value_precedes_environment(monkeypatch):
    monkeypatch.setenv("OPENROUTER_API_KEY", "environment-value")
    db = MagicMock()
    db.table.return_value.select.return_value.eq.return_value.maybe_single.return_value.execute.return_value.data = {
        "value": {"OPENROUTER_API_KEY": "saved-value"}
    }
    clear_provider_settings_cache()
    with patch("db.client.get_db", return_value=db):
        assert resolve_provider_value("OPENROUTER_API_KEY", force=True) == "saved-value"


def test_provider_value_falls_back_to_environment_without_exposing_value(monkeypatch, caplog):
    monkeypatch.setenv("YOUTUBE_API_KEY", "recognizable-fake-secret")
    clear_provider_settings_cache()
    with patch("db.client.get_db", side_effect=RuntimeError("db unavailable")):
        assert resolve_provider_value("YOUTUBE_API_KEY", force=True) == "recognizable-fake-secret"
    assert "recognizable-fake-secret" not in caplog.text


def test_forced_slot_resolution_refreshes_database_once(monkeypatch):
    for i in (1, 2):
        monkeypatch.delenv(f"APIFY_API_TOKEN_META_ADS_{i}", raising=False)
    monkeypatch.delenv("APIFY_API_TOKEN_META_ADS", raising=False)
    db = MagicMock()
    db.table.return_value.select.return_value.eq.return_value.maybe_single.return_value.execute.return_value.data = {
        "value": {
            "APIFY_API_TOKEN_META_ADS_1": "one",
            "APIFY_API_TOKEN_META_ADS_2": "two",
            "APIFY_API_TOKEN_META_ADS": "base",
        }
    }
    clear_provider_settings_cache()
    with patch("db.client.get_db", return_value=db) as get_db:
        assert resolve_provider_slots("APIFY_API_TOKEN_META_ADS", 2, force=True) == [
            "base", "one", "two",
        ]
    get_db.assert_called_once_with()


def test_provider_key_never_logs_the_secret(monkeypatch, caplog):
    secret = "recognizable-provider-secret-ABCD"
    monkeypatch.setenv("GEMINI_API_KEY_VIDEO", secret)
    clear_provider_settings_cache()
    key = ProviderKey("GEMINI_API_KEY_VIDEO")
    with patch("db.client.get_db", side_effect=RuntimeError("db unavailable")):
        assert key.get_key() == secret
    key.mark_rate_limited(secret, cooldown_sec=10)
    key.mark_daily_exhausted(secret, cooldown_sec=20)
    assert secret not in caplog.text
    assert "ABCD" not in caplog.text


def test_the_one_gemini_key_is_the_video_variable():
    """P4.1: one key for every video stage, named GEMINI_API_KEY_VIDEO."""
    assert GEMINI_KEY.variable == "GEMINI_API_KEY_VIDEO"
    assert isinstance(GEMINI_KEY, ProviderKey)
    assert issubclass(MissingProviderKeyError, RuntimeError)
