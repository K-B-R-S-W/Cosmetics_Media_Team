"""RUN 4 / Step 3: the Presenter AttributeError, kept after Face++ was removed.

The log line was ``Presenter idempotency store unavailable: AttributeError``. The
root cause: ``maybe_single().execute()`` returns **None** when the filter matched
zero rows (verified in postgrest's SyncMaybeSingleRequestBuilder), and the code
chained ``.data`` on it. Every first analysis of an operation therefore raised
``'NoneType' object has no attribute 'data'`` and the run was told the store was
"unavailable".

Two things are pinned here:
* a missing row is a normal "not seen before", not an error;
* only a genuine transport/API failure may take the "store unavailable" path, and
  a programming error must raise instead of being masked.

The Face++ provider is gone, so the cases that asserted the provider's own
behaviour were removed. Everything below is about the idempotency store and the
neutral signature, which is not provider-specific.
"""

from __future__ import annotations

from types import SimpleNamespace
from unittest.mock import MagicMock

import pytest

from intelligence import presenter as presenter_mod
from intelligence.presenter import (
    NO_PRESENTER_NOTE,
    PresenterRegistry,
    _is_store_outage,
    _single_row_data,
    no_presenter_signature,
)


def test_a_none_execute_result_is_treated_as_no_row():
    # This is exactly what postgrest returns for maybe_single() on zero rows.
    assert _single_row_data(None) is None
    assert presenter_mod._normalize_single_row(_single_row_data(None)) is None


def test_a_present_row_still_reads_its_data():
    result = SimpleNamespace(data={"status": "pending"})
    assert _single_row_data(result) == {"status": "pending"}


def test_only_transport_and_api_errors_count_as_an_outage():
    assert _is_store_outage(ConnectionError("down")) is True
    assert _is_store_outage(TimeoutError("slow")) is True
    assert _is_store_outage(AttributeError("'NoneType' has no attribute 'data'")) is False
    assert _is_store_outage(TypeError("bad")) is False
    assert _is_store_outage(KeyError("missing")) is False
    assert _is_store_outage(ValueError("bad value")) is False


def test_the_AttributeError_from_a_none_result_no_longer_reaches_the_log():
    """A first-time operation must proceed, not report the store as unavailable."""
    now_iso = "2026-11-22T00:00:00+00:00"
    operations = MagicMock()
    # maybe_single() on a missing row returns None, not a response object.
    operations.select.return_value.eq.return_value.maybe_single.return_value.execute.return_value = None

    db = MagicMock()
    db.table.side_effect = lambda name: operations if name == "presenter_operations" else MagicMock()

    result = PresenterRegistry.match_or_register_presenter(
        keyframes=[{"path": "x.jpg"}],
        idempotency_key=f"job-{now_iso}",
        # The `db` seam: without it the registry calls db.client.get_db() and
        # opens a real connection, so this test would depend on the network.
        db=db,
    )

    # The key point is that this is NOT the "store unavailable" deferral.
    assert "idempotency storage is unavailable" not in result.narrative_note
    assert result.narrative_note == NO_PRESENTER_NOTE


def test_a_real_transport_error_still_defers():
    operations = MagicMock()
    operations.select.return_value.eq.return_value.maybe_single.return_value.execute.side_effect = (
        ConnectionError("db unreachable")
    )
    db = MagicMock()
    db.table.side_effect = lambda name: operations if name == "presenter_operations" else MagicMock()

    result = PresenterRegistry.match_or_register_presenter(
        keyframes=[{"path": "x.jpg"}],
        idempotency_key="job-transport",
        db=db,
    )
    assert "idempotency storage is unavailable" in result.narrative_note


def test_a_programming_error_is_not_masked_as_an_outage():
    operations = MagicMock()
    operations.select.return_value.eq.return_value.maybe_single.return_value.execute.side_effect = (
        AttributeError("boom")
    )
    db = MagicMock()
    db.table.side_effect = lambda name: operations if name == "presenter_operations" else MagicMock()

    with pytest.raises(AttributeError):
        PresenterRegistry.match_or_register_presenter(
            keyframes=[{"path": "x.jpg"}],
            idempotency_key="job-programming-error",
            db=db,
        )


def test_the_second_lookup_also_tolerates_a_none_result():
    """The registration-intent lookup had the same bug shape.

    A missing row is "not seen before"; the call must return the neutral signature
    rather than a deferral or an error.
    """
    operations = MagicMock()
    operations.upsert.return_value.execute.return_value = None
    operations.select.return_value.eq.return_value.maybe_single.return_value.execute.return_value = None

    db = MagicMock()
    db.table.side_effect = lambda name: operations if name == "presenter_operations" else MagicMock()

    result = PresenterRegistry.match_or_register_presenter(
        keyframes=[{"path": "x.jpg"}],
        idempotency_key="job-second-lookup",
        db=db,
    )
    assert result.narrative_note == NO_PRESENTER_NOTE
    assert result.is_new_presenter is False


def test_a_completed_operation_still_replays_its_cluster():
    """Removing the provider must not remove the idempotency replay.

    A legacy completed row returns the recorded cluster and its statistics, exactly
    as before, so re-running a job cannot change its prediction inputs.
    """
    operations = MagicMock()
    operations.select.return_value.eq.return_value.maybe_single.return_value.execute.return_value = (
        SimpleNamespace(data={"operation_key": "job-1", "presenter_cluster_id": "c-1", "status": "completed"})
    )
    clusters = MagicMock()
    clusters.select.return_value.eq.return_value.limit.return_value.execute.return_value = SimpleNamespace(
        data=[{"id": "c-1", "sample_count": 4, "avg_views": 1000, "median_views": 900, "avg_engagement": 0.04}]
    )
    db = MagicMock()
    db.table.side_effect = lambda name: operations if name == "presenter_operations" else clusters

    result = PresenterRegistry.match_or_register_presenter(
        keyframes=[{"path": "x.jpg"}],
        idempotency_key="job-1",
        db=db,
    )
    assert result.cluster_id == "c-1"
    assert result.sample_size == 4
    assert result.avg_views == 1000
    assert result.confidence_spread_multiplier == 0.80


def test_the_neutral_signature_is_a_fresh_object_each_time():
    first = no_presenter_signature()
    second = no_presenter_signature()
    assert first is not second
    assert (first.cluster_id, first.is_new_presenter, first.sample_size) == (None, False, 0)
    assert first.confidence_spread_multiplier == 1.0
    assert first.narrative_note == NO_PRESENTER_NOTE
