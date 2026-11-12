import sys

from worker.subprocess_flags import CREATE_NO_WINDOW, no_window_creationflags


def test_windows_gets_create_no_window(monkeypatch):
    monkeypatch.setattr(sys, "platform", "win32")
    assert no_window_creationflags() == CREATE_NO_WINDOW
    assert CREATE_NO_WINDOW != 0


def test_non_windows_is_a_no_op(monkeypatch):
    monkeypatch.setattr(sys, "platform", "linux")
    assert no_window_creationflags() == 0
