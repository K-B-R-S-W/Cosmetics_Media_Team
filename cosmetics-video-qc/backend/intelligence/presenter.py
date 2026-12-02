"""
intelligence/presenter.py — Presenter & Talent Signature Clustering
Master Spec v1 (§13, §15)

Face identification is gone: it was the Face++ Cloud API, and removing the provider
means there is no face-recognition mechanism left. ``PresenterSignature`` stays
because prediction consumes it (``prediction/scorer.py``, ``prediction/what_if.py``)
and calibration groups by ``is_new_presenter`` (``prediction/calibration.py``).

That class is a plain value object, so the pipeline keeps working with the SAME
signature a video received before this change whenever face recognition was not
configured — which is the only state this deployment has ever run in:

    cluster_id=None, is_new_presenter=False, sample_size=0,
    confidence_spread_multiplier=1.0,
    narrative_note="No on-camera presenter detected or face recognition unconfigured."

Nothing here invents a "new presenter" or an "established presenter": the scorer
therefore emits exactly the signals it emitted before, and calibration keeps filing
these videos under "Established Talent", unchanged.

The idempotency store (``presenter_operations`` / ``presenter_clusters``) is kept
as-is: it is not Face++-specific, it replays a previously recorded result, and
removing it would change the signature a legacy row produces.
"""
from __future__ import annotations

import logging
from dataclasses import dataclass
from typing import Any

logger = logging.getLogger("intelligence.presenter")

#: The one signature a video gets when no face can be identified.
#:
#: This is exactly what the pipeline produced while Face++ was unconfigured, so
#: prediction ranges, confidence and calibration grouping do not move. It is a
#: function rather than a module constant so no caller can mutate a shared object.
NO_PRESENTER_NOTE = "No on-camera presenter detected or face recognition unconfigured."


def no_presenter_signature() -> "PresenterSignature":
    """The neutral signature: no cluster, not new, neutral uncertainty."""
    return PresenterSignature(
        cluster_id=None,
        is_new_presenter=False,
        sample_size=0,
        confidence_spread_multiplier=1.0,
        narrative_note=NO_PRESENTER_NOTE,
    )


def _normalize_single_row(value: Any) -> dict[str, Any] | None:
    """Normalize PostgREST single-row responses across client versions."""
    if isinstance(value, dict):
        return value
    if isinstance(value, list) and value and isinstance(value[0], dict):
        return value[0]
    return None


def _single_row_data(result: Any) -> Any:
    """``.data`` of a maybe_single() result, or None when there is no row.

    ``maybe_single().execute()`` returns **None** (not an empty response) when the
    filter matched zero rows. Chaining ``.data`` on that raises
    ``AttributeError: 'NoneType' object has no attribute 'data'`` — the RUN 4
    Step 3 bug — which was then misreported as "idempotency store unavailable".
    """
    return getattr(result, "data", None)


# Genuine transport / API failures that justify "store unavailable". A programming
# error (AttributeError, TypeError, KeyError) is NOT in this set: it must surface
# with a traceback instead of being swallowed as a transient outage.
def _is_store_outage(exc: BaseException) -> bool:
    if isinstance(exc, (ConnectionError, TimeoutError)):
        return True
    try:
        import httpx
        from postgrest.exceptions import APIError

        if isinstance(exc, (httpx.HTTPError, httpx.TransportError, APIError)):
            return True
    except Exception:  # imports unavailable: fall back to the name heuristic
        pass
    return type(exc).__name__ in {
        "APIError", "HTTPError", "TransportError", "ConnectError", "ReadTimeout",
        "ConnectTimeout", "WriteTimeout", "PoolTimeout", "RemoteProtocolError",
    }


@dataclass
class PresenterSignature:
    cluster_id: str | None              # UUID string if matched/registered, else None
    is_new_presenter: bool
    sample_size: int = 0
    avg_views: int = 0
    median_views: int = 0
    avg_engagement: float = 0.0
    confidence_spread_multiplier: float = 1.0  # 1.0=normal, 0.80=tight (known), 1.45=wide (new)
    narrative_note: str = ""


class PresenterRegistry:
    """Presenter identification, without a face-recognition provider.

    ``match_or_register_presenter`` keeps the idempotency contract it had (same
    arguments, same replay of a completed operation) and otherwise returns
    ``no_presenter_signature()``. No registration, no FaceSet, no external call.
    """

    @staticmethod
    def match_or_register_presenter(
        keyframes: list[dict] | None = None,
        visual_features: dict[str, Any] | None = None,
        idempotency_key: str | None = None,
        db: Any = None,
    ) -> PresenterSignature:
        # `keyframes` and `visual_features` are accepted for call-site compatibility;
        # no provider consumes them, so nothing reads them any more.
        del keyframes, visual_features

        if db is None and idempotency_key:
            try:
                from db.client import get_db
                db = get_db()
            except Exception as exc:
                if not _is_store_outage(exc):
                    logger.exception("Presenter idempotency client could not be created")
                    raise
                logger.warning(
                    "Presenter idempotency store unavailable: %s: %s",
                    type(exc).__name__, exc,
                )
                return PresenterSignature(
                    cluster_id=None,
                    is_new_presenter=False,
                    narrative_note="Presenter processing deferred because idempotency storage is unavailable.",
                )

        if idempotency_key:
            try:
                existing_result = db.table("presenter_operations").select(
                    "operation_key,presenter_cluster_id,status"
                ).eq("operation_key", idempotency_key).maybe_single().execute()
                existing = _normalize_single_row(_single_row_data(existing_result))
                if existing and existing.get("status") == "completed":
                    cluster_id = str(existing["presenter_cluster_id"])
                    clusters = db.table("presenter_clusters").select("*").eq(
                        "id", cluster_id
                    ).limit(1).execute().data or []
                    if clusters:
                        row = clusters[0]
                        return PresenterSignature(
                            cluster_id=cluster_id,
                            is_new_presenter=False,
                            sample_size=int(row.get("sample_count") or 0),
                            avg_views=int(row.get("avg_views") or 0),
                            median_views=int(row.get("median_views") or 0),
                            avg_engagement=float(row.get("avg_engagement") or 0.0),
                            confidence_spread_multiplier=0.80,
                            narrative_note="Presenter result reused from this analysis operation.",
                        )
                    db.table("presenter_operations").update({
                        "status": "recoverable_error", "error_code": "cluster_missing",
                    }).eq("operation_key", idempotency_key).execute()
            except Exception as exc:
                if not _is_store_outage(exc):
                    # A programming error is not an outage. Log the full traceback
                    # and let it surface; masking it hid the real bug for a run.
                    logger.exception(
                        "Presenter idempotency lookup failed with a non-transport error"
                    )
                    raise
                logger.warning(
                    "Presenter idempotency store unavailable: %s: %s",
                    type(exc).__name__, exc,
                )
                return PresenterSignature(
                    cluster_id=None,
                    is_new_presenter=False,
                    narrative_note="Presenter processing deferred because idempotency storage is unavailable.",
                )

        # No face-recognition provider: exactly the answer the pipeline gave when
        # the provider was unconfigured, so nothing downstream changes.
        return no_presenter_signature()
