"""In-memory no-op database client.

The golden harness default mode installs this sink so the worker can run the
full pipeline without opening a database connection or creating any rows.
Every query is a no-op and returns an empty result.
"""

from __future__ import annotations


class NoopResult:
    def __init__(self, data=None):
        self.data = [] if data is None else data
        self.count = len(self.data)


class NoopQuery:
    def __getattr__(self, _name):
        return self

    def __call__(self, *_args, **_kwargs):
        return self

    def execute(self):
        return NoopResult()

    def maybe_single(self):
        return self

    def single(self):
        return self


class NoopClient:
    def table(self, _name):
        return NoopQuery()

    def rpc(self, _name, _params=None):
        return NoopQuery()
