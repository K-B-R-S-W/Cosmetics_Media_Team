"""P18 — network calls must be bounded.

Before the fix, one stalled response blocked a whole competitor scan: py-spy showed the
process parked in SSLSocket.read under Gemini's generate_content, and the Apify client
used its 360 s default with no overall deadline. These tests pin the ceilings and the
ApifyStallError path. No network is used.
"""
import threading
import time
from datetime import timedelta
from unittest.mock import MagicMock, patch

import pytest

from competitors import apify_client as ac


def _blocking_dataset_client():
    client = MagicMock()
    actor = MagicMock()
    client.actor.return_value = actor
    actor.call.return_value = {"defaultDatasetId": "ds-1"}
    dataset = MagicMock()

    def never_returns():
        time.sleep(30)
        return []

    dataset.iterate_items.side_effect = never_returns
    client.dataset.return_value = dataset
    return client


def test_the_http_ceilings_are_bounded():
    assert 0 < ac.APIFY_HTTP_TIMEOUT_SEC <= 120
    assert 1 <= ac.APIFY_MAX_RETRIES <= 5
    assert 0 < ac.APIFY_WAIT_TIMEOUT_SEC <= 120
    assert 0 < ac.APIFY_RUN_DEADLINE_SEC <= 900


def test_the_client_is_created_with_timeouts():
    with patch("apify_client.ApifyClient", autospec=True) as client_cls:
        ac._get_client_for_token("token")
    kwargs = client_cls.call_args.kwargs
    assert kwargs["max_retries"] == ac.APIFY_MAX_RETRIES
    assert kwargs["timeout_short"] == timedelta(seconds=ac.APIFY_HTTP_TIMEOUT_SEC)
    assert kwargs["timeout_long"] == timedelta(seconds=max(ac.APIFY_HTTP_TIMEOUT_SEC, 60))


def test_an_older_client_signature_falls_back_without_crashing():
    calls = []

    def legacy(token, **kwargs):
        calls.append(kwargs)
        if "timeout_short" in kwargs or "timeout_secs" in kwargs:
            raise TypeError("unexpected keyword argument")
        return "legacy-client"

    with patch("apify_client.ApifyClient", side_effect=legacy):
        assert ac._get_client_for_token("token") == "legacy-client"
    assert len(calls) == 3, "timedelta form, seconds form, then bare"


def test_a_stalled_dataset_fetch_raises_apify_stall_error():
    with patch.object(ac, "APIFY_RUN_DEADLINE_SEC", 1), \
         patch("competitors.apify_client._get_tokens", return_value=("t1", "")), \
         patch("competitors.apify_client._get_client_for_token", return_value=_blocking_dataset_client()):
        started = time.monotonic()
        with pytest.raises(ac.ApifyStallError) as excinfo:
            ac._call_actor_with_failover("youtube", "streamers/youtube-scraper", {"k": 1})
    assert time.monotonic() - started < 10, "the deadline, not the stalled call, ends the wait"
    assert excinfo.value.phase == "dataset-fetch"
    assert "token" not in str(excinfo.value).lower()


def test_a_stalled_actor_call_raises_apify_stall_error():
    client = MagicMock()
    client.actor.return_value.call.side_effect = lambda **_: time.sleep(30)
    with patch.object(ac, "APIFY_RUN_DEADLINE_SEC", 1), \
         patch("competitors.apify_client._get_tokens", return_value=("t1", "")), \
         patch("competitors.apify_client._get_client_for_token", return_value=client):
        with pytest.raises(ac.ApifyStallError) as excinfo:
            ac._call_actor_with_failover("youtube", "streamers/youtube-scraper", {"k": 1})
    assert excinfo.value.phase == "actor-call"


def test_a_stall_is_reported_not_swallowed():
    client = MagicMock()
    client.actor.return_value.call.side_effect = lambda **_: time.sleep(30)
    with patch.object(ac, "APIFY_RUN_DEADLINE_SEC", 1), \
         patch("competitors.apify_client._get_tokens", return_value=("t1", "t2")), \
         patch("competitors.apify_client._get_client_for_token", return_value=client):
        with pytest.raises(ac.ApifyStallError):
            ac._call_actor_with_failover("youtube", "streamers/youtube-scraper", {"k": 1})
    assert client.actor.return_value.call.call_count >= 1, "a stall never silently becomes a success"


def test_the_worker_thread_returns_a_value_or_re_raises():
    assert ac._run_with_deadline(lambda: 42, 5, "actor", "phase") == 42
    with pytest.raises(ValueError):
        ac._run_with_deadline(lambda: (_ for _ in ()).throw(ValueError("boom")), 5, "actor", "phase")


def test_concurrent_calls_do_not_share_state():
    results = []
    # Every worker thread blocks here until all four are alive: thread idents
    # can be reused after a thread exits, which made the old version flaky.
    barrier = threading.Barrier(4)

    def call():
        ident = ac._run_with_deadline(
            lambda: (barrier.wait(timeout=5), threading.get_ident())[1],
            10,
            "a",
            "p",
        )
        results.append(ident)

    threads = [threading.Thread(target=call) for _ in range(4)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()
    assert len(set(results)) == 4
