from __future__ import annotations

import json
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

_SHARED_POLICY_PATH = Path(__file__).resolve().parents[2] / "shared" / "prediction_checkpoint_policy.json"
_BUNDLED_POLICY_PATH = Path(__file__).resolve().with_name("prediction_checkpoint_policy.json")
_POLICY_PATH = _SHARED_POLICY_PATH if _SHARED_POLICY_PATH.is_file() else _BUNDLED_POLICY_PATH


def _load_policy() -> dict[str, Any]:
    if not _POLICY_PATH.is_file():
        raise FileNotFoundError(
            f"prediction checkpoint policy not found; expected either {_SHARED_POLICY_PATH} or {_BUNDLED_POLICY_PATH}"
        )
    return json.loads(_POLICY_PATH.read_text(encoding="utf-8"))


POLICY: dict[str, Any] = _load_policy()
CHECKPOINTS: tuple[dict[str, Any], ...] = tuple(POLICY["checkpoints"])
CHECKPOINT_BY_NAME: dict[str, dict[str, Any]] = {cp["name"]: cp for cp in CHECKPOINTS}
CHECKPOINT_NAMES: tuple[str, ...] = tuple(cp["name"] for cp in CHECKPOINTS)
MAX_ATTEMPTS: int = int(POLICY["max_attempts"])
RETRY_DELAYS_SECONDS: tuple[int, ...] = tuple(int(s) for s in POLICY["retry_delays_seconds"])
CATCH_UP_MAX_ATTEMPTS: int = int(POLICY["catch_up_max_attempts"])
SUPPORTED_PLATFORMS: frozenset[str] = frozenset(POLICY["supported_platforms"])
UNSUPPORTED_PLATFORMS: frozenset[str] = frozenset(POLICY["unsupported_platforms"])

_PLATFORM_ALIASES: dict[str, str] = {
    "tiktok": "tiktok",
    "tt": "tiktok",
    "instagram": "instagram",
    "ig": "instagram",
    "instagram_reels": "instagram",
    "instagram_reel": "instagram",
    "facebook": "facebook",
    "fb": "facebook",
    "facebook_reels": "facebook",
    "facebook_reel": "facebook",
    "youtube": "youtube",
    "yt": "youtube",
    "youtube_shorts": "youtube",
    "youtube_short": "youtube",
}


def canonical_checkpoint_platform(platform: str | None) -> str | None:
    if not isinstance(platform, str):
        return None
    key = platform.strip().lower()
    if not key:
        return None
    return _PLATFORM_ALIASES.get(key)


def is_supported_platform(platform: str | None) -> bool:
    canonical = canonical_checkpoint_platform(platform)
    return canonical in SUPPORTED_PLATFORMS


def parse_utc(value: datetime | str) -> datetime:
    if isinstance(value, datetime):
        if value.tzinfo is None:
            return value.replace(tzinfo=timezone.utc)
        return value.astimezone(timezone.utc)
    if isinstance(value, str):
        raw = value.strip()
        if raw.endswith("Z"):
            raw = raw[:-1] + "+00:00"
        dt = datetime.fromisoformat(raw)
        if dt.tzinfo is None:
            return dt.replace(tzinfo=timezone.utc)
        return dt.astimezone(timezone.utc)
    raise TypeError(f"Unsupported timestamp value: {type(value).__name__}")


def format_utc_iso(dt: datetime) -> str:
    return parse_utc(dt).isoformat().replace("+00:00", "Z")


def retry_delay_seconds(attempts: int) -> int | None:
    if attempts < 1 or attempts >= MAX_ATTEMPTS:
        return None
    idx = attempts - 1
    if idx < len(RETRY_DELAYS_SECONDS):
        return RETRY_DELAYS_SECONDS[idx]
    return None


def compute_checkpoint_windows(published_at: datetime | str) -> list[dict[str, Any]]:
    anchor = parse_utc(published_at)
    windows: list[dict[str, Any]] = []
    for cp in CHECKPOINTS:
        due_at = anchor + timedelta(hours=int(cp["due_hours"]))
        grace_ends_at = anchor + timedelta(hours=int(cp["grace_end_hours"]))
        late_ends_at = anchor + timedelta(hours=int(cp["late_end_hours"]))
        windows.append(
            {
                "checkpoint": cp["name"],
                "due_at": due_at,
                "grace_ends_at": grace_ends_at,
                "late_ends_at": late_ends_at,
            }
        )
    return windows


def build_checkpoint_job_specs(published_at: datetime | str, platform: str | None) -> list[dict[str, Any]]:
    supported = is_supported_platform(platform)
    initial_status = "pending" if supported else "unsupported"
    specs: list[dict[str, Any]] = []
    for window in compute_checkpoint_windows(published_at):
        specs.append(
            {
                "checkpoint": window["checkpoint"],
                "due_at": format_utc_iso(window["due_at"]),
                "grace_ends_at": format_utc_iso(window["grace_ends_at"]),
                "late_ends_at": format_utc_iso(window["late_ends_at"]),
                "status": initial_status,
            }
        )
    return specs
