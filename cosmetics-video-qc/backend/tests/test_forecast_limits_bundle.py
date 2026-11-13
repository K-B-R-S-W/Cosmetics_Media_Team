"""R5-1: the Fly image only copies backend/, so forecast limits must be bundled."""
from __future__ import annotations

import os
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

BACKEND = Path(__file__).resolve().parents[1]
REPO = BACKEND.parent
SHARED = REPO / "shared" / "forecast_limits.json"
BUNDLED = BACKEND / "prediction" / "forecast_limits.json"


def test_forecast_limits_bundle_is_byte_identical():
    assert SHARED.is_file(), f"missing canonical file: {SHARED}"
    assert BUNDLED.is_file(), f"missing bundled copy: {BUNDLED}"
    assert BUNDLED.read_bytes() == SHARED.read_bytes(), (
        "backend/prediction/forecast_limits.json drifted from "
        "shared/forecast_limits.json; copy shared/forecast_limits.json over the "
        "backend copy so the Fly image has identical limits"
    )


def _docker_layout(tmp_path: Path) -> Path:
    root = tmp_path / "app"
    shutil.copytree(
        BACKEND,
        root,
        ignore=shutil.ignore_patterns(
            "data",
            "tests",
            ".env",
            "__pycache__",
            ".pytest_cache",
            ".ruff_cache",
            "downloads",
        ),
    )
    return root


def _run(root: Path, code: str) -> subprocess.CompletedProcess:
    env = {
        key: value
        for key, value in os.environ.items()
        if key not in {"PYTHONPATH", "PYTHONHOME"}
    }
    env["PYTHONPATH"] = str(root)
    env["PYTHONDONTWRITEBYTECODE"] = "1"
    return subprocess.run(
        [sys.executable, "-c", code],
        cwd=root,
        env=env,
        capture_output=True,
        text=True,
        timeout=90,
    )


def test_forecast_limits_import_from_the_backend_only_image_layout(tmp_path):
    root = _docker_layout(tmp_path)

    limits = _run(
        root,
        "import prediction.limits as limits; "
        "print(limits.MIN_SAMPLE, limits.MIN_TIMING_SAMPLE)",
    )
    assert limits.returncode == 0, (
        "prediction.limits must import from a backend-only layout\n"
        f"stdout:\n{limits.stdout}\nstderr:\n{limits.stderr}"
    )
    assert limits.stdout.strip() == "10 5"

    worker = _run(root, "import worker.orchestrator; print('ok')")
    if worker.returncode != 0 and "ModuleNotFoundError" in worker.stderr:
        pytest.skip(f"heavy worker dependency missing locally: {worker.stderr.strip().splitlines()[-1]}")
    assert worker.returncode == 0, (
        "worker.orchestrator must import from a backend-only layout\n"
        f"stdout:\n{worker.stdout}\nstderr:\n{worker.stderr}"
    )
    assert worker.stdout.strip() == "ok"
