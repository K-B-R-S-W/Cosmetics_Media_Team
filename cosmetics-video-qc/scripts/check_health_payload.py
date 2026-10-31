from __future__ import annotations

import argparse
import json
import sys
from typing import Any


def is_expected_health(data: Any, expected: str) -> bool:
    if not isinstance(data, dict) or data.get("version") != 1:
        return False
    common = data.get("worker") == "online" and data.get("heartbeatFreshness") == "fresh"
    if expected == "paused":
        return bool(common and data.get("status") == "degraded" and data.get("reason") == "deployment_paused" and data.get("deployPaused") is True)
    if expected == "ready":
        return bool(common and data.get("status") == "ok" and data.get("reason") == "ready" and data.get("deployPaused") is False)
    return False


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("expected", choices=["paused", "ready"])
    args = parser.parse_args()
    try:
        data = json.load(sys.stdin)
    except (ValueError, TypeError):
        return 1
    return 0 if is_expected_health(data, args.expected) else 1


if __name__ == "__main__":
    raise SystemExit(main())
