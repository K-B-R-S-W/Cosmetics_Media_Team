from unittest.mock import MagicMock, patch

import pytest

from worker.deploy_gate import drain, is_pause_value
from worker.runner import WorkerService


def test_pause_parser_is_strict():
    assert is_pause_value(True)
    assert is_pause_value({"paused": True})
    for value in (False, None, "true", 1, {"paused": "true"}):
        assert not is_pause_value(value)


def test_drain_requires_pause_and_two_stable_zero_observations():
    pauses = iter([True, True, True, True, True])
    work = iter([
        {"analyses": [], "scrapers": []},
        {"analyses": [{"id": "new-job"}], "scrapers": []},
        {"analyses": [], "scrapers": []},
        {"analyses": [], "scrapers": []},
    ])
    sleeps = []
    result = drain(
        30,
        2,
        pause_reader=lambda: next(pauses),
        work_reader=lambda: next(work),
        sleep=sleeps.append,
        monotonic=lambda: 0,
    )
    assert result == {"analyses": [], "scrapers": []}
    assert sleeps == [2, 2, 2, 2]


def test_drain_fails_closed_if_pause_missing_or_disappears():
    with pytest.raises(RuntimeError, match="not set"):
        drain(10, 1, pause_reader=lambda: False, sleep=lambda _: None)

    pauses = iter([True, True, False])
    with pytest.raises(RuntimeError, match="disappeared"):
        drain(
            10,
            1,
            pause_reader=lambda: next(pauses),
            work_reader=lambda: {"analyses": [{"id": "active"}], "scrapers": []},
            sleep=lambda _: None,
            monotonic=lambda: 0,
        )


def test_runner_rechecks_pause_at_each_claim_boundary():
    service = WorkerService()
    db = MagicMock()
    with patch.object(service, "_deploy_paused", return_value=True):
        service._process_pending_scrapers(db)
    db.rpc.assert_not_called()
