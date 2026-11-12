import importlib
import sys
from unittest.mock import MagicMock

import pytest

from competitors import scheduler


def test_run_on_start_flag_defaults_on(monkeypatch):
    monkeypatch.delenv("COMPETITOR_SCHEDULER_RUN_ON_START", raising=False)
    importlib.reload(scheduler)
    assert scheduler.COMPETITOR_SCHEDULER_RUN_ON_START is True


@pytest.mark.parametrize("value", ["0", "false", "off", "no"])
def test_run_on_start_flag_can_be_turned_off(monkeypatch, value):
    monkeypatch.setenv("COMPETITOR_SCHEDULER_RUN_ON_START", value)
    importlib.reload(scheduler)
    assert scheduler.COMPETITOR_SCHEDULER_RUN_ON_START is False


def _stop_after_first_loop(monkeypatch):
    monkeypatch.setitem(sys.modules, "schedule", MagicMock())
    monkeypatch.setattr(
        scheduler.time,
        "sleep",
        lambda _seconds: (_ for _ in ()).throw(RuntimeError("stop loop")),
    )


def test_main_calls_the_immediate_run_when_the_flag_is_on(monkeypatch):
    _stop_after_first_loop(monkeypatch)
    monkeypatch.setattr(scheduler, "COMPETITOR_SCHEDULER_RUN_ON_START", True)
    monkeypatch.setattr(scheduler, "run_all", MagicMock())
    with pytest.raises(RuntimeError, match="stop loop"):
        scheduler.main()
    scheduler.run_all.assert_called_once()


def test_main_skips_the_immediate_run_when_the_flag_is_off(monkeypatch):
    _stop_after_first_loop(monkeypatch)
    monkeypatch.setattr(scheduler, "COMPETITOR_SCHEDULER_RUN_ON_START", False)
    monkeypatch.setattr(scheduler, "run_all", MagicMock())
    with pytest.raises(RuntimeError, match="stop loop"):
        scheduler.main()
    scheduler.run_all.assert_not_called()
