"""Company name printed on generated PDFs. Set ``BRAND_NAME`` on the worker to change it."""

import os

DEFAULT_BRAND_NAME = "Cosmetics.lk"
BRAND_NAME = (os.getenv("BRAND_NAME") or "").strip() or DEFAULT_BRAND_NAME
