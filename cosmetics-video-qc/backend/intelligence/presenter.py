"""
intelligence/presenter.py — Presenter & Talent Signature Clustering
Master Spec v1 (§13, §15)
"""
from __future__ import annotations

import logging
import uuid
from dataclasses import dataclass
from typing import Any

from intelligence.facepp_client import FacePPClient

logger = logging.getLogger("intelligence.presenter")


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
    """Manages presenter identification, 1:N clustering via Face++, and DB synchronizations."""

    @staticmethod
    def match_or_register_presenter(
        keyframes: list[dict] | None = None,
        visual_features: dict[str, Any] | None = None,
        facepp_client: FacePPClient | None = None,
        idempotency_key: str | None = None,
        db: Any = None,
    ) -> PresenterSignature:
        client = facepp_client or FacePPClient()
        frames = keyframes or []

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

        # If client not configured or no frames passed, return graceful fallback
        if not client.is_configured() or not frames:
            return PresenterSignature(
                cluster_id=None,
                is_new_presenter=False,
                sample_size=0,
                confidence_spread_multiplier=1.0,
                narrative_note="No on-camera presenter detected or face recognition unconfigured."
            )

        # 1. Sequentially scan keyframes until first clear face detection
        face_token = None
        for kf in frames:
            p = kf.get("path")
            if p:
                face_token = client.detect_face(p)
                if face_token:
                    break

        # No face detected across all keyframes (product-only / voiceover)
        if not face_token:
            return PresenterSignature(
                cluster_id=None,
                is_new_presenter=False,
                sample_size=10,
                confidence_spread_multiplier=1.0,
                narrative_note="No on-camera presenter detected (product-only / voiceover format)."
            )

        # 2. Ensure global FaceSet exists
        faceset_token = client.ensure_faceset()
        if not faceset_token:
            return PresenterSignature(
                cluster_id=None,
                is_new_presenter=True,
                sample_size=0,
                confidence_spread_multiplier=1.45,
                narrative_note="Presenter detected but FaceSet container unavailable."
            )

        # 3. Search 1:N against FaceSet
        matched_user_id, confidence, thresh_1e4 = client.search_face(face_token, faceset_token)

        # 4. Handle Match
        if matched_user_id and confidence >= thresh_1e4:
            try:
                if db is None:
                    from db.client import get_db
                    db = get_db()
                if idempotency_key:
                    rows = db.rpc("record_presenter_match", {
                        "p_operation_key": idempotency_key,
                        "p_cluster_id": matched_user_id,
                    }).execute().data or []
                    if not rows:
                        return PresenterSignature(
                            cluster_id=None,
                            is_new_presenter=False,
                            narrative_note="Presenter match requires database reconciliation.",
                        )
                    row = rows[0]
                    return PresenterSignature(
                        cluster_id=matched_user_id,
                        is_new_presenter=False,
                        sample_size=int(row.get("sample_count") or 0),
                        avg_views=int(row.get("avg_views") or 0),
                        median_views=int(row.get("median_views") or 0),
                        avg_engagement=float(row.get("avg_engagement") or 0.0),
                        confidence_spread_multiplier=0.80,
                        narrative_note=f"Known presenter ({row.get('cluster_label', matched_user_id[:8])}) with historical track record.",
                    )
                res = db.table("presenter_clusters").select("*").eq("id", matched_user_id).execute()
                rows = res.data or []

                if not rows:
                    logger.warning("Face++ matched user_id %s but no corresponding presenter_clusters row exists. Falling back.", matched_user_id)
                    return PresenterSignature(
                        cluster_id=None,
                        is_new_presenter=False,
                        sample_size=0,
                        confidence_spread_multiplier=1.0,
                        narrative_note="Presenter match found but record missing in database."
                    )

                row = rows[0]
                logger.warning("Presenter match without idempotency key; using atomic increment for user_id=%s", matched_user_id[:8])
                db.table("presenter_clusters").update({
                    "sample_count": row.get("sample_count", 0) + 1
                }).eq("id", matched_user_id).eq("sample_count", row.get("sample_count", 0)).execute()
                new_sample_count = (row.get("sample_count") or 0) + 1

                return PresenterSignature(
                    cluster_id=matched_user_id,
                    is_new_presenter=False,
                    sample_size=new_sample_count,
                    avg_views=int(row.get("avg_views") or 0),
                    median_views=int(row.get("median_views") or 0),
                    avg_engagement=float(row.get("avg_engagement") or 0.0),
                    confidence_spread_multiplier=0.80,
                    narrative_note=f"Known presenter ({row.get('cluster_label', matched_user_id[:8])}) with historical track record."
                )
            except Exception as e:
                logger.warning("Matched presenter requires database reconciliation: %s", type(e).__name__)
                return PresenterSignature(
                    cluster_id=None,
                    is_new_presenter=False,
                    sample_size=0,
                    confidence_spread_multiplier=1.0,
                    narrative_note="Presenter match requires database reconciliation."
                )

        # 5. Handle Unrecognized / New Presenter (Register-First Safe Ordering)
        new_id = str(uuid.uuid5(uuid.NAMESPACE_URL, f"cosmetics-presenter:{idempotency_key}")) if idempotency_key else str(uuid.uuid4())
        if idempotency_key:
            try:
                db.table("presenter_operations").upsert({
                    "operation_key": idempotency_key,
                    "presenter_cluster_id": new_id,
                    "status": "pending",
                    "sample_counted": False,
                }, on_conflict="operation_key", ignore_duplicates=True).execute()
                operation_result = db.table("presenter_operations").select(
                    "presenter_cluster_id,status"
                ).eq("operation_key", idempotency_key).maybe_single().execute()
                operation = _single_row_data(operation_result) or {}
                new_id = str(operation.get("presenter_cluster_id") or new_id)
                if operation.get("status") == "completed":
                    return PresenterSignature(
                        cluster_id=new_id, is_new_presenter=False, sample_size=1,
                        confidence_spread_multiplier=0.80,
                        narrative_note="Presenter result reused from this analysis operation.",
                    )
            except Exception as exc:
                if not _is_store_outage(exc):
                    logger.exception(
                        "Presenter registration intent failed with a non-transport error"
                    )
                    raise
                logger.warning(
                    "Failed to persist presenter registration intent: %s: %s",
                    type(exc).__name__, exc,
                )
                return PresenterSignature(
                    cluster_id=None, is_new_presenter=True, sample_size=0,
                    confidence_spread_multiplier=1.45,
                    narrative_note="Presenter registration deferred because its intent could not be persisted.",
                )
        registered = client.register_face(face_token, user_id=new_id, faceset_token=faceset_token)

        if registered:
            try:
                if db is None:
                    from db.client import get_db
                    db = get_db()
                if idempotency_key:
                    rows = db.rpc("complete_presenter_registration", {
                        "p_operation_key": idempotency_key,
                        "p_cluster_id": new_id,
                    }).execute().data or []
                    if not rows:
                        raise RuntimeError("Presenter registration reconciliation returned no cluster")
                else:
                    db.table("presenter_clusters").upsert({
                        "id": new_id,
                        "cluster_label": f"talent_{new_id.replace('-', '')}",
                        "sample_count": 1,
                        "confidence": 0.75,
                    }, on_conflict="id", ignore_duplicates=True).execute()
            except Exception as e:
                logger.error("Failed to reconcile registered presenter: %s", type(e).__name__)
                if idempotency_key:
                    try:
                        db.table("presenter_operations").update({
                            "status": "recoverable_error", "error_code": "local_reconciliation_failed",
                        }).eq("operation_key", idempotency_key).execute()
                    except Exception:
                        logger.exception("Failed to persist presenter reconciliation error")
                return PresenterSignature(
                    cluster_id=None, is_new_presenter=True, sample_size=0,
                    confidence_spread_multiplier=1.45,
                    narrative_note="Presenter registration requires database reconciliation.",
                )

            return PresenterSignature(
                cluster_id=new_id,
                is_new_presenter=True,
                sample_size=1,
                confidence_spread_multiplier=1.45,
                narrative_note="New presenter with no prior track record — prediction range is wider than usual."
            )

        return PresenterSignature(
            cluster_id=None,
            is_new_presenter=True,
            sample_size=0,
            confidence_spread_multiplier=1.45,
            narrative_note="New presenter detected (unregistered)."
        )
