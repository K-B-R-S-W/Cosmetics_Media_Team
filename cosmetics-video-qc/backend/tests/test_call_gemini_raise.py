import json
from unittest.mock import MagicMock, patch
import pytest

from agents.base import GeminiExhaustedError, GeminiResponseError, call_gemini


def test_call_gemini_raises_quota_exhausted():
    with patch("agents.base.genai.GenerativeModel") as mock_model_cls, \
         patch("agents.base.time.sleep"):
        mock_model = MagicMock()
        mock_model.generate_content.side_effect = Exception("429 ResourceExhausted: quota exceeded")
        mock_model_cls.return_value = mock_model

        with pytest.raises(GeminiExhaustedError, match="capacity exhausted"):
            call_gemini("test prompt")


def test_call_gemini_raises_json_response_error():
    with patch("agents.base.genai.GenerativeModel") as mock_model_cls, \
         patch("agents.base.time.sleep"):
        mock_model = MagicMock()
        mock_resp = MagicMock()
        mock_resp.text = "NOT JSON"
        mock_model.generate_content.return_value = mock_resp
        mock_model_cls.return_value = mock_model

        with pytest.raises(GeminiResponseError, match="valid JSON"):
            call_gemini("test prompt")


def test_call_gemini_returns_dict_on_success():
    with patch("agents.base.genai.GenerativeModel") as mock_model_cls:
        mock_model = MagicMock()
        mock_resp = MagicMock()
        mock_resp.text = json.dumps({"findings": []})
        mock_model.generate_content.return_value = mock_resp
        mock_model_cls.return_value = mock_model

        result = call_gemini("test prompt")
        assert isinstance(result, dict)
        assert result == {"findings": []}
