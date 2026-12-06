from __future__ import annotations

import argparse
import sys
import urllib.request
from pathlib import Path

BACKEND_ROOT = Path(__file__).resolve().parent.parent
if str(BACKEND_ROOT) not in sys.path:
    sys.path.insert(0, str(BACKEND_ROOT))

from intelligence.face_models import (  # noqa: E402
    FACE_MODELS,
    resolve_model_dir,
    verify_model_file,
)


def fetch_all(target_dir: Path, *, force: bool = False) -> None:
    target_dir.mkdir(parents=True, exist_ok=True)
    for spec in FACE_MODELS:
        dest = target_dir / spec.filename
        if not force and dest.is_file():
            ok, _reason = verify_model_file(dest, spec)
            if ok:
                print(f"[OK] {dest} (cached, sha256 verified)")
                continue
        tmp = dest.with_suffix(".onnx.tmp")
        print(f"Downloading {spec.filename} -> {dest} ...")
        urllib.request.urlretrieve(spec.url, tmp)
        ok, reason = verify_model_file(tmp, spec)
        if not ok:
            tmp.unlink(missing_ok=True)
            raise RuntimeError(f"Download verification failed for {spec.filename}: {reason}")
        tmp.replace(dest)
        print(f"[OK] {dest} ({dest.stat().st_size} bytes, sha256 verified)")


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Download and verify YuNet and SFace ONNX face models.")
    parser.add_argument("--dir", type=Path, default=None, help="Destination directory (default PRESENTER_MODEL_DIR or backend/models/face)")
    parser.add_argument("--force", action="store_true", help="Re-download even if verified files exist")
    args = parser.parse_args(argv)
    target = resolve_model_dir(args.dir)
    fetch_all(target, force=args.force)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
