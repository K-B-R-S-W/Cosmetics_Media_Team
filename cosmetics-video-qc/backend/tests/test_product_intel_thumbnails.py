from __future__ import annotations

from io import BytesIO

import pytest
from PIL import Image

from product_intel import thumbnails


def _png(width=400, height=300) -> bytes:
    image = Image.new("RGB", (width, height), (200, 20, 20))
    output = BytesIO()
    image.save(output, format="PNG")
    return output.getvalue()


def test_local_thumbnail_is_small_webp_and_never_uses_s3(tmp_path, monkeypatch):
    monkeypatch.setenv("PRODUCT_INTEL_THUMBNAIL_BACKEND", "local")
    monkeypatch.setenv("PRODUCT_INTEL_THUMBNAIL_DIR", str(tmp_path))
    result = thumbnails.store_local("offer", "offer-1", _png(), source_url="https://shop/p")
    assert result["content_type"] == "image/webp"
    assert result["width"] <= 160
    assert result["height"] <= 160
    assert result["storage_key"].startswith("product-intel/thumbnails/offer/")
    path = tmp_path / "offer" / result["storage_key"].rsplit("/", 1)[-1]
    assert path.exists()
    with Image.open(path) as image:
        assert image.format == "WEBP"


def test_s3_backend_is_refused_until_a_dev_bucket_is_approved(monkeypatch):
    monkeypatch.setenv("PRODUCT_INTEL_THUMBNAIL_BACKEND", "s3")
    with pytest.raises(thumbnails.ThumbnailBackendError):
        thumbnails.store_local("offer", "offer-1", _png())
