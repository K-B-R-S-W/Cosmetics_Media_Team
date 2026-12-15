"""Company name printed on generated PDFs. Set ``BRAND_NAME`` on the worker to change it."""

import os

BRAND_NAME = (os.getenv("BRAND_NAME") or "").strip() or "Cosmetics.lk"
