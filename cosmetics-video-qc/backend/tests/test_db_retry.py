"""P29: a DB connection drop is retried once with a fresh client."""

import httpx
from db.retry import retry_db_call


class Boom(httpx.RemoteProtocolError):
    pass


def test_a_remote_protocol_error_retries_once_and_rebuilds():
    calls = []
    fresh = []

    def call():
        calls.append(1)
        if len(calls) == 1:
            raise Boom("ConnectionTerminated")
        return "ok"

    assert retry_db_call(call, fresh_client=lambda: fresh.append(1)) == "ok"
    assert len(calls) == 2
    assert fresh == [1]


def test_a_normal_error_is_not_retried():
    calls = []

    def call():
        calls.append(1)
        raise ValueError("bad")

    try:
        retry_db_call(call)
    except ValueError:
        pass
    assert len(calls) == 1
