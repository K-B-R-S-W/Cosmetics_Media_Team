""""The shared flag cases. The frontend runs the same file against its port
(frontend/tests/productIntelFlags.test.mjs), so the two cannot disagree on them.
"""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from product_intel.flags import suspect_flags

CASES = json.loads(
    (Path(__file__).parent / "fixtures" / "suspect_flags.json").read_text(encoding="utf-8")
)


@pytest.mark.parametrize("case", CASES, ids=[case["name"] for case in CASES])
def test_shared_flag_case(case):
    codes = [flag["code"] for flag in suspect_flags(case["ours"], case["theirs"])]
    assert codes == case["codes"]
