from __future__ import annotations

import json
import shutil
import subprocess
import sys
from pathlib import Path

from prediction.checkpoint_policy import (
    CATCH_UP_MAX_ATTEMPTS,
    CHECKPOINT_NAMES,
    MAX_ATTEMPTS,
    RETRY_DELAYS_SECONDS,
    SUPPORTED_PLATFORMS,
    UNSUPPORTED_PLATFORMS,
    build_checkpoint_job_specs,
    canonical_checkpoint_platform,
    is_supported_platform,
    retry_delay_seconds,
)

REPO_ROOT = Path(__file__).resolve().parents[2]


def test_checkpoint_policy_matches_specification():
    assert CHECKPOINT_NAMES == ("24h", "72h", "7d", "30d")
    assert MAX_ATTEMPTS == 5
    assert RETRY_DELAYS_SECONDS == (900, 3600, 10800, 21600)
    assert CATCH_UP_MAX_ATTEMPTS == 1
    assert SUPPORTED_PLATFORMS == frozenset({"tiktok", "instagram", "facebook", "youtube"})
    assert UNSUPPORTED_PLATFORMS == frozenset()

    assert canonical_checkpoint_platform("instagram_reels") == "instagram"
    assert canonical_checkpoint_platform("TT") == "tiktok"
    assert canonical_checkpoint_platform("facebook_reels") == "facebook"
    assert canonical_checkpoint_platform("youtube_shorts") == "youtube"
    assert canonical_checkpoint_platform("snapchat") is None
    assert canonical_checkpoint_platform("") is None

    assert is_supported_platform("tiktok") is True
    assert is_supported_platform("instagram_reels") is True
    assert is_supported_platform("facebook") is True
    assert is_supported_platform("youtube_shorts") is True
    assert is_supported_platform("snapchat") is False
    assert is_supported_platform("unknown") is False

    assert retry_delay_seconds(1) == 900
    assert retry_delay_seconds(2) == 3600
    assert retry_delay_seconds(3) == 10800
    assert retry_delay_seconds(4) == 21600
    assert retry_delay_seconds(5) is None
    assert retry_delay_seconds(0) is None


def test_checkpoint_windows_exact_utc_boundaries():
    specs = build_checkpoint_job_specs("2026-12-01T00:00:00Z", "instagram")
    assert specs == [
        {
            "checkpoint": "24h",
            "due_at": "2026-12-02T00:00:00Z",
            "grace_ends_at": "2026-12-02T06:00:00Z",
            "late_ends_at": "2026-12-04T00:00:00Z",
            "status": "pending",
        },
        {
            "checkpoint": "72h",
            "due_at": "2026-12-04T00:00:00Z",
            "grace_ends_at": "2026-12-04T12:00:00Z",
            "late_ends_at": "2026-12-08T00:00:00Z",
            "status": "pending",
        },
        {
            "checkpoint": "7d",
            "due_at": "2026-12-08T00:00:00Z",
            "grace_ends_at": "2026-12-09T00:00:00Z",
            "late_ends_at": "2026-12-31T00:00:00Z",
            "status": "pending",
        },
        {
            "checkpoint": "30d",
            "due_at": "2026-12-31T00:00:00Z",
            "grace_ends_at": "2027-01-03T00:00:00Z",
            "late_ends_at": "2027-01-07T00:00:00Z",
            "status": "pending",
        },
    ]

    yt_specs = build_checkpoint_job_specs("2026-12-01T00:00:00Z", "youtube")
    assert all(s["status"] == "pending" for s in yt_specs)
    fb_specs = build_checkpoint_job_specs("2026-12-01T00:00:00Z", "facebook")
    assert all(s["status"] == "pending" for s in fb_specs)
    other = build_checkpoint_job_specs("2026-12-01T00:00:00Z", "snapchat")
    assert all(s["status"] == "unsupported" for s in other)


def test_python_and_js_checkpoint_policy_parity():
    anchor = "2026-12-01T00:00:00Z"
    js_script = (
        "import * as mod from './src/lib/checkpointPolicy.js';"
        "const out = {"
        "  names: mod.CHECKPOINT_NAMES,"
        "  max_attempts: mod.MAX_ATTEMPTS,"
        "  retry_delays_seconds: mod.RETRY_DELAYS_SECONDS,"
        "  supported: [...mod.SUPPORTED_PLATFORMS].sort(),"
        "  unsupported: [...mod.UNSUPPORTED_PLATFORMS].sort(),"
        f"  ig_specs: mod.buildCheckpointJobSpecs('{anchor}', 'instagram'),"
        f"  fb_specs: mod.buildCheckpointJobSpecs('{anchor}', 'facebook'),"
        "};"
        "console.log(JSON.stringify(out));"
    )
    proc = subprocess.run(
        ["node", "--input-type=module", "-e", js_script],
        cwd=str(REPO_ROOT / "frontend"),
        capture_output=True,
        text=True,
        check=True,
    )
    js_out = json.loads(proc.stdout)

    def _strip_ms(specs):
        return [
            {k: (v.replace(".000Z", "Z") if isinstance(v, str) else v) for k, v in row.items()}
            for row in specs
        ]

    assert js_out["names"] == list(CHECKPOINT_NAMES)
    assert js_out["max_attempts"] == MAX_ATTEMPTS
    assert js_out["retry_delays_seconds"] == list(RETRY_DELAYS_SECONDS)
    assert js_out["supported"] == sorted(SUPPORTED_PLATFORMS)
    assert js_out["unsupported"] == sorted(UNSUPPORTED_PLATFORMS)
    assert _strip_ms(js_out["ig_specs"]) == build_checkpoint_job_specs(anchor, "instagram")
    assert _strip_ms(js_out["fb_specs"]) == build_checkpoint_job_specs(anchor, "facebook")


def test_bundled_policy_is_byte_identical_to_shared_policy():
    shared_bytes = (REPO_ROOT / "shared" / "prediction_checkpoint_policy.json").read_bytes()
    bundled_bytes = (
        REPO_ROOT / "backend" / "prediction" / "prediction_checkpoint_policy.json"
    ).read_bytes()
    assert bundled_bytes == shared_bytes


def test_checkpoint_policy_imports_from_backend_only_layout(tmp_path):
    pkg = tmp_path / "prediction"
    pkg.mkdir()
    (pkg / "__init__.py").write_text("", encoding="utf-8")
    shutil.copy2(
        REPO_ROOT / "backend" / "prediction" / "checkpoint_policy.py",
        pkg / "checkpoint_policy.py",
    )
    shutil.copy2(
        REPO_ROOT / "backend" / "prediction" / "prediction_checkpoint_policy.json",
        pkg / "prediction_checkpoint_policy.json",
    )
    code = (
        "import json, sys;"
        f"sys.path.insert(0, {str(tmp_path)!r});"
        "from prediction import checkpoint_policy as cp;"
        "print(json.dumps({'names': list(cp.CHECKPOINT_NAMES), 'max': cp.MAX_ATTEMPTS, 'path': str(cp._POLICY_PATH)}))"
    )
    proc = subprocess.run(
        [sys.executable, "-c", code],
        cwd=str(tmp_path),
        capture_output=True,
        text=True,
        check=True,
    )
    data = json.loads(proc.stdout)
    assert data["names"] == ["24h", "72h", "7d", "30d"]
    assert data["max"] == 5
    assert Path(data["path"]).resolve() == (pkg / "prediction_checkpoint_policy.json").resolve()
