"""Windows-only subprocess console suppression."""
from __future__ import annotations

import subprocess
import sys

CREATE_NO_WINDOW = getattr(subprocess, "CREATE_NO_WINDOW", 0x08000000)


def no_window_creationflags() -> int:
    return CREATE_NO_WINDOW if sys.platform == "win32" else 0
