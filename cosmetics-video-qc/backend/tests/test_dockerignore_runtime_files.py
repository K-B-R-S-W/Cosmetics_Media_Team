"""R5-2: the Fly build context must keep the one runtime file under data/."""
from __future__ import annotations

import fnmatch
from pathlib import Path

BACKEND = Path(__file__).resolve().parents[1]


def _read_patterns() -> list[str]:
    lines = (BACKEND / ".dockerignore").read_text(encoding="utf-8").splitlines()
    return [line.strip() for line in lines if line.strip() and not line.strip().startswith("#")]


def _matches(path: str, pattern: str) -> bool:
    if pattern.endswith("/"):
        base = pattern.rstrip("/")
        return path == base or path.startswith(f"{base}/")
    return fnmatch.fnmatch(path, pattern)


def _included(path: str) -> bool:
    """Docker semantics: evaluate in order, the last matching pattern wins."""
    included = True
    for pattern in _read_patterns():
        negated = pattern.startswith("!")
        candidate = pattern[1:] if negated else pattern
        if _matches(path, candidate):
            included = negated
    return included


def test_the_common_words_file_survives_the_dockerignore():
    assert _included("data/text_common_words.txt") is True
    assert _included("data/worker_heartbeat.json") is False
    assert _included("data/scratch") is False
    assert _included("data/scratch/p9/merge_fb_dupes.py") is False
    assert _included("data/frames/frame_001.jpg") is False


def test_other_worker_runtime_files_are_inside_the_build_context():
    for relative in (
        "prediction/forecast_limits.json",
        "prediction/prediction_checkpoint_policy.json",
        "rules.json",
        "qc_thresholds.json",
        "brand_catalog.txt",
        "term_catalog.txt",
        "prompts/ocr_prompt.txt",
        "assets/fonts",
        "worker/runner.py",
        "preprocessor/qc_checks.py",
    ):
        assert _included(relative) is True, f"{relative} would be missing from the image"
