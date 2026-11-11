"""Probe the temporary OpenAI-compatible provider (V1 Part 3e).

Does nothing unless ``--go`` is passed. Four probes:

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

BACKEND = Path(__file__).resolve().parents[1] / "backend"
sys.path.insert(0, str(BACKEND))

from dotenv import load_dotenv  # noqa: E402

load_dotenv(BACKEND / ".env")

from agents.openai_compat import chat_completion  # noqa: E402
from config.api_keys import COMMANDCODE_KEY  # noqa: E402
from config.llm_provider import commandcode_model, is_openai_compat  # noqa: E402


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


def _probe(name: str, call) -> dict:
    started = time.perf_counter()
    try:
        text = call()
        latency = round(time.perf_counter() - started, 3)
        return {"probe": name, "works": True, "latency_sec": latency, "result": str(text)[:120]}
    except Exception as exc:
        latency = round(time.perf_counter() - started, 3)
        return {
            "probe": name,
            "works": False,
            "latency_sec": latency,
            "error_class": type(exc).__name__,
            "http_status": getattr(exc, "status_code", None),
            "message": str(exc)[:200],
        }


def main() -> int:
    parser = argparse.ArgumentParser(description="Probe the temporary OpenAI-compatible provider")
    parser.add_argument("--go", action="store_true", help="Run the live probes (default: print usage only)")
    args = parser.parse_args()
    if not args.go:
        print("Dry run. Pass --go to make live provider calls.")
        return 0

    if not COMMANDCODE_KEY.has_key:
        print(json.dumps({"error": "COMMANDCODE_API_KEY is empty", "provider": "openai_compat"}))
        return 2

    print(json.dumps({
        "provider": "openai_compat" if is_openai_compat() else "gemini(default)",
        "model": commandcode_model(),
        "key_present": True,
    }))

    results = []
    with tempfile.TemporaryDirectory() as tmp:
        directory = Path(tmp)
        image = _image_path(directory)
        audio = _audio_path(directory)
        video = _video_path(directory)

        results.append(_probe("text", lambda: chat_completion(
            'Reply with only this JSON: {"ok": true}', model_name=commandcode_model(),
        )))
        print(json.dumps(results[-1]))

        results.append(_probe("image", lambda: chat_completion(
            'Reply with only this JSON: {"seen": true}',
            images=[str(image)], model_name=commandcode_model(),
        )))
        print(json.dumps(results[-1]))

        results.append(_probe("audio", lambda: chat_completion(
            'Reply with only this JSON: {"heard": true}',
            audio_path=str(audio), model_name=commandcode_model(),
        )))
        print(json.dumps(results[-1]))

        results.append(_probe("video", lambda: chat_completion(
            'Reply with only this JSON: {"watched": true}',
            video_path=str(video), model_name=commandcode_model(),
        )))
        print(json.dumps(results[-1]))

    text_ok = bool(results and results[0].get("works"))
    print(json.dumps({
        "summary": {
            "text_ok": text_ok,
            "image_ok": bool(results[1].get("works")),
            "audio_ok": bool(results[2].get("works")),
            "video_ok": bool(results[3].get("works")),
        }
    }))
    return 0 if text_ok else 1


if __name__ == "__main__":
    raise SystemExit(main())
