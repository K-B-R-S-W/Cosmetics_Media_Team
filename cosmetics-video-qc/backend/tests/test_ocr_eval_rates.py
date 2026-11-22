"""RUN 5d / Step 4: the OCR eval prices from the single pricing source.

``eval/ocr_eval.py`` used to carry its own hardcoded RATE_SETS table. It now reads
``worker.cost_router.rate_for``, which is date-aware, so the eval cannot drift from
the ledger when a promotional cutover happens.

The eval repo lives outside the backend test tree, so this test loads it by path.
"""

from __future__ import annotations

import importlib.util
from pathlib import Path

import pytest

REPO_ROOT = Path(__file__).resolve().parents[2]
OCR_EVAL = REPO_ROOT / "eval" / "ocr_eval.py"


def _load_ocr_eval():
    spec = importlib.util.spec_from_file_location("ocr_eval_under_test", OCR_EVAL)
    module = importlib.util.module_from_spec(spec)
    assert spec and spec.loader
    spec.loader.exec_module(module)
    return module


@pytest.mark.skipif(not OCR_EVAL.exists(), reason="eval/ocr_eval.py is not present")
def test_the_eval_prices_from_rate_for_not_a_second_table():
    source = OCR_EVAL.read_text(encoding="utf-8")
    assert "rate_for" in source
    # The old literal table must be gone.
    assert '"input": 2.00, "output": 12.00' not in source
    assert '"input": 0.75, "output": 3.75' not in source


@pytest.mark.skipif(not OCR_EVAL.exists(), reason="eval/ocr_eval.py is not present")
def test_both_labelled_scenarios_survive_and_match_the_cost_router():
    from worker.cost_router import rate_for

    module = _load_ocr_eval()
    labels = list(module.RATE_SETS)
    assert any("gemini-3.1-pro-preview" in label for label in labels)
    assert any("gemini-3.8-flash introductory" in label for label in labels)

    pro = module.RATE_SETS["gemini-3.1-pro-preview (prompts <= 200K tokens)"]
    assert pro["input"] == rate_for("gemini-3.1-pro-preview")["input_per_1m"]
    assert pro["output"] == rate_for("gemini-3.1-pro-preview")["output_per_1m"]

    flash = module.RATE_SETS["gemini-3.8-flash introductory (through 2026-12-31)"]
    # The promo scenario must be the promo side of the cliff, not today's side.
    promo = rate_for("gemini-3.8-flash", at=module._FLASH_PROMO_END)
    assert flash["input"] == promo["input_per_1m"]
    assert flash["output"] == promo["output_per_1m"]


@pytest.mark.skipif(not OCR_EVAL.exists(), reason="eval/ocr_eval.py is not present")
def test_the_flash_promo_scenario_is_not_the_list_rate():
    module = _load_ocr_eval()
    flash = module.RATE_SETS["gemini-3.8-flash introductory (through 2026-12-31)"]
    # The list rate from 2027-01-01 is 1.50/7.50; the promo scenario must stay lower.
    assert flash["input"] < 1.50 or flash["output"] < 7.50
