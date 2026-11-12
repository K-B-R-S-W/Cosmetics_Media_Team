"""Probe the temporary OpenAI-compatible provider (V1b).

Does nothing unless ``--go`` is passed. Steps:

0. read-only ``GET {COMMANDCODE_BASE_URL}/models`` — checks the configured model
1. tiny text call
2. small image call
3. short audio clip call
4. ~1 s video clip call (expected to fail; reported)

For each: works/fails, latency, HTTP status or error class. The key, request
headers and request bodies are never printed.
"""

from __future__ import annotations

import argparse
import json
import math
import struct
import subprocess
import sys
import tempfile
import time
import wave
from pathlib import Path

import httpx

BACKEND = Path(__file__).resolve().parents[1] / "backend"
sys.path.insert(0, str(BACKEND))

from dotenv import load_dotenv  # noqa: E402

load_dotenv(BACKEND / ".env")

from agents.openai_compat import chat_completion_with_meta  # noqa: E402
from config.api_keys import COMMANDCODE_KEY  # noqa: E402
from config.llm_provider import commandcode_base_url, commandcode_model, is_openai_compat  # noqa: E402

MODELS_UNSUPPORTED_STATUS = {404, 405, 501}
AUTH_STOP_STATUS = {401, 402, 403}
PLAN_REFUSAL_MARKERS = (
    "model not available on plan",
    "not available on your plan",
    "not available on this plan",
    "not available for this plan",
    "plan does not include",
    "upgrade your plan",
    "model_not_available",
)


def _image_path(directory: Path) -> Path:
    from PIL import Image

    path = directory / "probe.png"
    Image.new("RGB", (64, 64), (200, 30, 40)).save(path)
    return path


def _audio_path(directory: Path) -> Path:
    path = directory / "probe.wav"
    with wave.open(str(path), "wb") as handle:
        handle.setnchannels(1)
        handle.setsampwidth(2)
        handle.setframerate(8000)
        frames = bytearray()
        for index in range(4000):
            value = int(3000 * math.sin(2 * math.pi * 440 * index / 8000))
            frames.extend(struct.pack("<h", value))
        handle.writeframes(bytes(frames))
    return path


def _video_path(directory: Path) -> Path:
    path = directory / "probe.mp4"
    try:
        subprocess.run(
            ["ffmpeg", "-y", "-f", "lavfi", "-i", "color=c=red:s=64x64:d=1",
             "-pix_fmt", "yuv420p", str(path)],
            capture_output=True, timeout=30, check=True,
        )
        return path
    except Exception:
        path.write_bytes(b"not-a-real-mp4")
        return path


def _probe_meta(name: str, call) -> dict:
    """Run one call and record metadata names/counts, never response values."""
    started = time.perf_counter()
    try:
        text, meta = call()
        latency = round(time.perf_counter() - started, 3)
        result = {
            "probe": name,
            "works": True,
            "latency_sec": latency,
            "content_length": len(text),
            "result": str(text)[:120],
        }
        if isinstance(meta, dict):
            result.update(meta)
        return result
    except Exception as exc:
        latency = round(time.perf_counter() - started, 3)
        result = {
            "probe": name,
            "works": False,
            "latency_sec": latency,
            "error_class": type(exc).__name__,
            "http_status": getattr(exc, "status_code", None),
            "message": str(exc)[:300],
        }
        meta = getattr(exc, "meta", None)
        if isinstance(meta, dict):
            for key, value in meta.items():
                result.setdefault(key, value)
        return result


def is_plan_refusal(message: str) -> bool:
    lowered = str(message or "").lower()
    return any(marker in lowered for marker in PLAN_REFUSAL_MARKERS)


def fetch_models() -> dict:
    """Read-only model list. The key goes in a header and is never printed."""
    started = time.perf_counter()
    result = {
        "probe": "models",
        "endpoint": f"{commandcode_base_url()}/models",
        "http_status": None,
        "model_ids": [],
        "error_class": None,
        "message": None,
    }
    try:
        key = COMMANDCODE_KEY.get_key()
        with httpx.Client(timeout=30.0) as client:
            response = client.get(
                result["endpoint"],
                headers={"Authorization": f"Bearer {key}"},
            )
        result["http_status"] = response.status_code
        if response.status_code < 400:
            payload = response.json()
            items = payload.get("data", payload) if isinstance(payload, dict) else payload
            result["model_ids"] = [
                str(item.get("id"))
                for item in items or []
                if isinstance(item, dict) and item.get("id")
            ]
    except Exception as exc:
        result["error_class"] = type(exc).__name__
        result["message"] = str(exc)[:300]
    result["latency_sec"] = round(time.perf_counter() - started, 3)
    return result


def classify_models_result(result: dict, model: str) -> dict:
    status = result.get("http_status")
    if result.get("error_class"):
        return {"action": "stop_error", "reason": result["error_class"]}
    if status in AUTH_STOP_STATUS:
        return {"action": "stop_auth", "reason": f"HTTP {status}"}
    if status in MODELS_UNSUPPORTED_STATUS:
        return {"action": "unsupported", "reason": f"HTTP {status}"}
    if status is None or status >= 400:
        return {"action": "stop_http", "reason": f"HTTP {status}"}
    if model not in (result.get("model_ids") or []):
        return {"action": "stop_missing", "reason": "configured model is not in the model list"}
    return {"action": "continue", "reason": "model present"}


def run_text_probe(max_tokens: int = 16) -> dict:
    result = _probe_meta("text", lambda: chat_completion_with_meta(
        'Reply with only this JSON: {"ok": true}',
        model_name=commandcode_model(),
        max_tokens=max_tokens,
    ))
    result["stop"] = not result["works"]
    if result["stop"]:
        if result.get("http_status") in AUTH_STOP_STATUS or is_plan_refusal(result.get("message", "")):
            result["stop_reason"] = "model_not_available"
        else:
            result["stop_reason"] = "text_call_failed"
    return result


def probe_candidate_models(models: list[str], max_tokens: int = 16) -> tuple[str | None, list[dict]]:
    """Try each model in order with one tiny text call; stop at the first pass."""
    results: list[dict] = []
    for model in models:
        result = _probe_meta(
            "model",
            lambda m=model: chat_completion_with_meta(
                'Reply with only this JSON: {"ok": true}',
                model_name=m,
                max_tokens=max_tokens,
                timeout_ms=25000,
            ),
        )
        result["model"] = model
        results.append(result)
        print(json.dumps(result))
        if result["works"]:
            return model, results
    return None, results


def main() -> int:
    parser = argparse.ArgumentParser(description="Probe the temporary OpenAI-compatible provider")
    parser.add_argument("--go", action="store_true", help="Run the live probes (default: print usage only)")
    parser.add_argument(
        "--models",
        help="Comma-separated candidate models: one tiny text call each, stop at the first pass.",
    )
    parser.add_argument(
        "--max-tokens",
        type=int,
        default=16,
        help="max_tokens for every probe call (default 16, allowed 1-1024).",
    )
    args = parser.parse_args()
    if not 1 <= args.max_tokens <= 1024:
        parser.error("--max-tokens must be between 1 and 1024")
    if not args.go:
        print("Dry run. Pass --go to make live provider calls.")
        return 0

    if not COMMANDCODE_KEY.has_key:
        print(json.dumps({"error": "COMMANDCODE_API_KEY is empty", "provider": "openai_compat"}))
        return 2

    if args.models is not None:
        candidates = [item.strip() for item in args.models.split(",") if item.strip()]
        if not candidates:
            print(json.dumps({"error": "--models contained no model names"}))
            return 2
        passed, candidate_results = probe_candidate_models(candidates, args.max_tokens)
        print(json.dumps({
            "summary": {
                "models_probed": [item["model"] for item in candidate_results],
                "passed": passed,
            }
        }))
        return 0 if passed else 2

    model = commandcode_model()
    print(json.dumps({
        "provider": "openai_compat" if is_openai_compat() else "gemini(default)",
        "model": model,
        "key_present": True,
    }))

    models = fetch_models()
    interesting = [
        model_id for model_id in models.get("model_ids", [])
        if "gemini" in model_id.lower() or "google" in model_id.lower()
    ]
    print(json.dumps({
        "probe": "models",
        "http_status": models.get("http_status"),
        "latency_sec": models.get("latency_sec"),
        "model_present": model in models.get("model_ids", []),
        "gemini_or_google_models": interesting,
        "error_class": models.get("error_class"),
    }))

    models_action = classify_models_result(models, model)
    if models_action["action"] == "unsupported":
        print(json.dumps({"models_endpoint": "unsupported", "reason": models_action["reason"]}))
    elif models_action["action"] != "continue":
        print(json.dumps({"stop": "models", **models_action}))
        return 2

    text = run_text_probe(args.max_tokens)
    print(json.dumps(text))
    if text["stop"]:
        print(json.dumps({"stop": text.get("stop_reason"), "http_status": text.get("http_status"), "message": text.get("message")}))
        return 2

    results = [text]
    with tempfile.TemporaryDirectory() as tmp:
        directory = Path(tmp)
        image = _image_path(directory)
        audio = _audio_path(directory)
        video = _video_path(directory)

        results.append(_probe_meta("image", lambda: chat_completion_with_meta(
            'Reply with only this JSON: {"seen": true}',
            images=[str(image)], model_name=model, max_tokens=args.max_tokens,
        )))
        print(json.dumps(results[-1]))

        results.append(_probe_meta("audio", lambda: chat_completion_with_meta(
            'Reply with only this JSON: {"heard": true}',
            audio_path=str(audio), model_name=model, max_tokens=args.max_tokens,
        )))
        print(json.dumps(results[-1]))

        results.append(_probe_meta("video", lambda: chat_completion_with_meta(
            'Reply with only this JSON: {"watched": true}',
            video_path=str(video), model_name=model, max_tokens=args.max_tokens,
        )))
        print(json.dumps(results[-1]))

    print(json.dumps({
        "summary": {
            "models_ok": True,
            "text_ok": True,
            "image_ok": bool(results[1].get("works")),
            "audio_ok": bool(results[2].get("works")),
            "video_ok": bool(results[3].get("works")),
        }
    }))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
