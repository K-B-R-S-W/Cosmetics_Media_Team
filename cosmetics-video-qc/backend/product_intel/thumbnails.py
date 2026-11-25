"""Small thumbnails for matched products.

RUN 17 guardrail: only a local folder or a DEV bucket may be used. This module
implements the local folder; an S3 backend is refused until a dev bucket is
configured explicitly. It never touches the production bucket.
"""

from __future__ import annotations

import hashlib
import os
from io import BytesIO
from pathlib import Path
from typing import Any

from PIL import Image

MAX_PX = 160
PREFIX = "product-intel/thumbnails"


class ThumbnailBackendError(RuntimeError):
    pass


def _backend() -> str:
    return str(os.getenv("PRODUCT_INTEL_THUMBNAIL_BACKEND", "local")).strip().lower()


def local_dir() -> Path:
    configured = os.getenv("PRODUCT_INTEL_THUMBNAIL_DIR")
    if configured:
        return Path(configured)
    return Path(__file__).resolve().parents[1] / "data" / "product_intel_thumbnails"


def make_thumbnail(data: bytes, *, max_px: int = MAX_PX) -> dict[str, Any]:
    with Image.open(BytesIO(data)) as image:
        image = image.convert("RGB")
        image.thumbnail((max_px, max_px))
        output = BytesIO()
        image.save(output, format="WEBP", quality=80, method=6)
        content = output.getvalue()
        return {
            "content": content,
            "width": image.width,
            "height": image.height,
            "bytes": len(content),
            "content_type": "image/webp",
        }


def storage_key(entity_type: str, entity_id: str, content: bytes) -> str:
    digest = hashlib.sha256(content).hexdigest()[:12]
    return f"{PREFIX}/{entity_type}/{entity_id}-{digest}.webp"


def store_local(
    entity_type: str,
    entity_id: str,
    data: bytes,
    *,
    source_url: str | None = None,
) -> dict[str, Any]:
    if _backend() != "local":
        raise ThumbnailBackendError(
            "Only PRODUCT_INTEL_THUMBNAIL_BACKEND=local is enabled; "
            "a DEV bucket must be approved before S3 is used."
        )
    thumbnail = make_thumbnail(data)
    key = storage_key(entity_type, entity_id, thumbnail["content"])
    path = local_dir() / Path(key).relative_to(PREFIX)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(thumbnail["content"])
    return {
        "storage_key": key,
        "content_type": thumbnail["content_type"],
        "width": thumbnail["width"],
        "height": thumbnail["height"],
        "bytes": thumbnail["bytes"],
        "source_url": source_url,
        "local_path": str(path),
    }
