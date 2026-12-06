from __future__ import annotations

import hashlib
import os
from dataclasses import dataclass
from pathlib import Path

BACKEND_ROOT = Path(__file__).resolve().parent.parent
DEFAULT_LOCAL_MODEL_DIR = BACKEND_ROOT / "models" / "face"
PRESENTER_MODEL_DIR_ENV = "PRESENTER_MODEL_DIR"


@dataclass(frozen=True)
class FaceModelSpec:
    key: str
    filename: str
    url: str
    sha256: str
    license: str
    min_bytes: int


YUNET_MODEL = FaceModelSpec(
    key="yunet",
    filename="face_detection_yunet_2023mar.onnx",
    url="https://github.com/opencv/opencv_zoo/raw/main/models/face_detection_yunet/face_detection_yunet_2023mar.onnx",
    sha256="8f2383e4dd3cfbb4553ea8718107fc0423210dc964f9f4280604804ed2552fa4",
    license="MIT",
    min_bytes=100_000,
)

SFACE_MODEL = FaceModelSpec(
    key="sface",
    filename="face_recognition_sface_2021dec.onnx",
    url="https://github.com/opencv/opencv_zoo/raw/main/models/face_recognition_sface/face_recognition_sface_2021dec.onnx",
    sha256="0ba9fbfa01b5270c96627c4ef784da859931e02f04419c829e83484087c34e79",
    license="Apache-2.0",
    min_bytes=10_000_000,
)

FACE_MODELS: tuple[FaceModelSpec, ...] = (YUNET_MODEL, SFACE_MODEL)


def resolve_model_dir(override: str | Path | None = None) -> Path:
    if override is not None and str(override).strip():
        return Path(override)
    raw = (os.getenv(PRESENTER_MODEL_DIR_ENV) or "").strip()
    if raw:
        return Path(raw)
    return DEFAULT_LOCAL_MODEL_DIR


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with open(path, "rb") as handle:
        for chunk in iter(lambda: handle.read(65536), b""):
            digest.update(chunk)
    return digest.hexdigest()


def verify_model_file(path: Path, spec: FaceModelSpec) -> tuple[bool, str]:
    if not path.is_file():
        return False, f"missing {path}"
    size = path.stat().st_size
    if size < spec.min_bytes:
        return False, f"{path.name} too small ({size} bytes; possible LFS pointer)"
    actual = sha256_file(path)
    if actual.lower() != spec.sha256.lower():
        return False, f"{path.name} sha256 mismatch (got {actual}, expected {spec.sha256})"
    return True, "ok"


def model_paths(model_dir: str | Path | None = None) -> dict[str, Path]:
    base = resolve_model_dir(model_dir)
    return {spec.key: base / spec.filename for spec in FACE_MODELS}
