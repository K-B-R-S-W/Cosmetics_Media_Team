"""smoke_gemini.py — one live call of each Gemini shape used by the pipeline.

Runs four calls and prints the model, real token counts from usage_metadata and
the estimated cost for each:

  1. plain text
  2. JSON-mode (what every agent uses)
  3. embedding (768 dims, matches content_embeddings.vector(768))
  4. a 5-second video clip (vision)

Never prints the API key. Usage: python scripts/smoke_gemini.py [--video PATH]
"""

from __future__ import annotations

import argparse
import os
import subprocess
import sys
import tempfile
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
BACKEND = REPO_ROOT / "backend"
sys.path.insert(0, str(BACKEND))

from dotenv import load_dotenv  # noqa: E402

load_dotenv(BACKEND / ".env")

from google import genai  # noqa: E402
from google.genai import types  # noqa: E402

from agents.base import call_gemini, call_gemini_embedding, resolve_model, set_usage_sink  # noqa: E402
from config.api_keys import GEMINI_POOL  # noqa: E402
from worker.cost_router import CostRouter  # noqa: E402

DEFAULT_VIDEO = REPO_ROOT.parent / "Test" / "ALL VIDEOS" / "jade_roller.mp4"


def _usage(response) -> tuple[int, int]:
    usage = getattr(response, "usage_metadata", None)
    return (
        int(getattr(usage, "prompt_token_count", 0) or 0),
        int(getattr(usage, "candidates_token_count", 0) or 0),
    )


def _report(label: str, model: str, input_tokens: int, output_tokens: int, router: CostRouter) -> float:
    cost = router.calculate_cost(model=model, provider="gemini",
                                 input_tokens=input_tokens, output_tokens=output_tokens)
    print(f"  model          : {model}")
    print(f"  input tokens   : {input_tokens}")
    print(f"  output tokens  : {output_tokens}")
    print(f"  estimated cost : ${cost:.6f}")
    return cost


def _make_clip(source: Path, seconds: int = 5) -> Path:
    ffmpeg = os.getenv("FFMPEG_PATH", "ffmpeg")
    target = Path(tempfile.gettempdir()) / "smoke_gemini_clip.mp4"
    subprocess.run(
        [ffmpeg, "-y", "-v", "error", "-i", str(source), "-t", str(seconds),
         "-vf", "scale=640:-2", "-an", str(target)],
        check=True,
    )
    return target


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--video", default=str(DEFAULT_VIDEO))
    args = parser.parse_args()

    router = CostRouter(persist=False)
    model = resolve_model()
    print(f"Gemini smoke test — default model: {model} (keys in pool: {len(GEMINI_POOL.keys)})")
    total = 0.0

    key = GEMINI_POOL.get_key()
    client = genai.Client(api_key=key)

    print("\n[1/4] plain text")
    response = client.models.generate_content(
        model=model,
        contents=["Reply with exactly: cosmetics qc smoke test ok"],
    )
    tokens = _usage(response)
    print(f"  reply          : {(response.text or '').strip()[:60]}")
    total += _report("text", model, *tokens, router)

    print("\n[2/4] JSON mode")
    received: list[tuple[str, int, int]] = []
    set_usage_sink(lambda m, i, o: received.append((m, i, o)))
    try:
        payload = call_gemini(
            'Return JSON only: {"status":"ok","checks":[1,2,3]}',
        )
        print(f"  parsed keys    : {sorted(payload)}")
        used_model, in_tok, out_tok = received[-1] if received else (model, 0, 0)
        total += _report("json", used_model, in_tok, out_tok, router)

        print("\n[3/4] embedding (768 dims)")
        vector = call_gemini_embedding("Cosmetics.lk skincare review, Sinhala and English")
        print(f"  dimensions     : {len(vector)}")
        # Embeddings bill input tokens only.
        embed_model, embed_in, _ = received[-1] if received else ("gemini-embedding-001", 0, 0)
        total += _report("embedding", embed_model, embed_in, 0, router)

        print("\n[4/4] 5-second video clip")
        source = Path(args.video)
        if not source.exists():
            print(f"  SKIPPED: video not found at {source}")
            return 1
        clip = _make_clip(source)
        part = types.Part.from_bytes(data=clip.read_bytes(), mime_type="video/mp4")
        video_payload = call_gemini(
            'Return JSON only: {"described": true, "scene": "<one short sentence>"}',
            images=[part],
            stage="vision",
        )
        print(f"  parsed keys    : {sorted(video_payload)}")
        print(f"  scene          : {str(video_payload.get('scene'))[:80]}")
        video_model, video_in, video_out = received[-1] if received else (model, 0, 0)
        total += _report("video", video_model, video_in, video_out, router)
    finally:
        set_usage_sink(None)

    print(f"\nTotal estimated cost for this smoke run: ${total:.6f}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
