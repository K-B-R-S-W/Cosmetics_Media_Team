"""
prediction/calibration.py — Prediction Calibration, Error Tracking & 3-Tier Cascading Engine
Master Spec v1 (§17, §18) + Phase 12
"""
from __future__ import annotations

import logging
from collections import defaultdict
from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Any

from db.client import get_db
from prediction.retrieval import normalize_platform

logger = logging.getLogger("prediction.calibration")


@dataclass
class CalibrationMetrics:
    platform: str
    content_type: str
    product_category: str
    sample_count: int
    mape: float                     # Mean Absolute Percentage Error
    median_error_pct: float
    underprediction_rate: float     # Percentage of actuals > p75
    overprediction_rate: float      # Percentage of actuals < p25
    calibration_factor: float       # Multiplicative correction for future predictions
    updated_at: str = field(default_factory=lambda: datetime.now(timezone.utc).isoformat())


class PredictionCalibrator:
    """Computes calibration accuracy metrics from logged post checkpoints."""

    @staticmethod
    def compute_calibration(
        platform: str,
        content_type: str,
        checkpoint_records: list[dict[str, Any]],
        product_category: str = "__ALL__",
    ) -> CalibrationMetrics:
        if not checkpoint_records:
            return CalibrationMetrics(
                platform=platform,
                content_type=content_type,
                product_category=product_category,
                sample_count=0,
                mape=0.0,
                median_error_pct=0.0,
                underprediction_rate=0.0,
                overprediction_rate=0.0,
                calibration_factor=1.0,
            )

        errors = [float(r["error_pct"]) for r in checkpoint_records if r.get("error_pct") is not None]
        under = sum(1 for r in checkpoint_records if r.get("within_predicted_range") is False and (r.get("actual_views") or 0) > (r.get("predicted_p75") or 0))
        over = sum(1 for r in checkpoint_records if r.get("within_predicted_range") is False and (r.get("actual_views") or 0) < (r.get("predicted_p25") or 0))
        total = len(checkpoint_records)

        valid_errors = [e for e in errors if e is not None]
        mape = round(sum(valid_errors) / len(valid_errors), 2) if valid_errors else 0.0
        sorted_errors = sorted(valid_errors)
        median_err = round(sorted_errors[len(sorted_errors) // 2], 2) if sorted_errors else 0.0

        under_rate = round((under / total) * 100.0, 1) if total > 0 else 0.0
        over_rate = round((over / total) * 100.0, 1) if total > 0 else 0.0

        # Dynamic corrective calibration factor:
        factor = 1.0
        if under_rate > 35.0:
            factor = 1.12
        elif over_rate > 35.0:
            factor = 0.88

        metrics = CalibrationMetrics(
            platform=platform,
            content_type=content_type,
            product_category=product_category,
            sample_count=total,
            mape=mape,
            median_error_pct=median_err,
            underprediction_rate=under_rate,
            overprediction_rate=over_rate,
            calibration_factor=factor,
        )

        logger.info("Calibration computed for %s/%s/%s: MAPE=%.1f%% factor=%.2f (samples=%d)",
                    platform, content_type, product_category, mape, factor, total)
        return metrics

    @staticmethod
    def fetch_calibration_factor(
        platform: str,
        content_type: str = "product",
        product_category: str = "general",
        db: Any = None,
    ) -> float:
        """
        Retrieves calibration factor using 3-tier cascade:
          1. platform + content_type + product_category (sample_count >= 5)
          2. platform + content_type + '__ALL__' (sample_count >= 5)
          3. platform + '__ALL__' + '__ALL__' (sample_count >= 5)
          Fallback: 1.0
        """
        norm_plat = normalize_platform(platform)
        c_type = str(content_type or "product").strip().lower()
        p_cat = str(product_category or "general").strip().lower()

        if db is None:
            try:
                db = get_db()
            except Exception as e:
                logger.warning("Database unavailable in fetch_calibration_factor: %s", e)
                return 1.0

        try:
            # Query all relevant calibration rows for this platform in one fast query
            res = (
                db.table("prediction_calibration")
                .select("content_type, product_category, sample_count, calibration_factor, calibration_weights")
                .eq("platform", norm_plat)
                .execute()
            )
            rows = res.data or []
        except Exception as e:
            logger.warning("Failed to query prediction_calibration: %s", e)
            return 1.0

        def _extract_factor(r: dict) -> float | None:
            if r.get("calibration_factor") is not None:
                return float(r["calibration_factor"])
            weights = r.get("calibration_weights") or {}
            if weights.get("factor") is not None:
                return float(weights["factor"])
            return None

        # Build lookup table: (content_type, product_category) -> row
        lookup = {(r.get("content_type"), r.get("product_category", "__ALL__")): r for r in rows}

        # Tier 1: exact platform + content_type + product_category
        t1 = lookup.get((c_type, p_cat))
        if t1 and t1.get("sample_count", 0) >= 5:
            fac = _extract_factor(t1)
            if fac is not None:
                return fac

        # Tier 2: platform + content_type + '__ALL__'
        t2 = lookup.get((c_type, "__ALL__"))
        if t2 and t2.get("sample_count", 0) >= 5:
            fac = _extract_factor(t2)
            if fac is not None:
                return fac

        # Tier 3: platform + '__ALL__' + '__ALL__'
        t3 = lookup.get(("__ALL__", "__ALL__"))
        if t3 and t3.get("sample_count", 0) >= 5:
            fac = _extract_factor(t3)
            if fac is not None:
                return fac

        return 1.0

    @staticmethod
    def recompute_all_calibrations(db: Any = None) -> int:
        """
        Recalculates 3-tier calibration records from prediction_actuals joined with prediction_runs
        and content_features.
        """
        if db is None:
            try:
                db = get_db()
            except Exception as e:
                logger.error("Database unavailable in recompute_all_calibrations: %s", e)
                return 0

        try:
            # 1. Fetch actuals with prediction run metadata
            actuals_res = (
                db.table("prediction_actuals")
                .select("prediction_run_id, actual_views, within_predicted_range, error_pct, link_generation, status")
                .execute()
            )
            actuals_data = actuals_res.data or []
            if not actuals_data:
                return 0

            runs_res = (
                db.table("prediction_runs")
                .select("id, video_id, platform, p25_views, p75_views, content_type, product_category, link_generation, is_test")
                .execute()
            )
            runs_dict = {str(r["id"]): r for r in (runs_res.data or [])}

            # 2. Fetch content_features for legacy fallback
            features_res = (
                db.table("content_features")
                .select("post_id, features")
                .eq("post_type", "analyzed_video")
                .execute()
            )
            features_dict = {}
            for f in (features_res.data or []):
                pid = str(f.get("post_id") or "")
                feats = f.get("features") or {}
                features_dict[pid] = {
                    "content_type": feats.get("content_type"),
                    "product_category": feats.get("product_category"),
                }

        except Exception as e:
            logger.error("Failed to query records for recompute_all_calibrations: %s", e)
            return 0

        # Group actuals by 3 tiers
        tier1_groups = defaultdict(list)
        tier2_groups = defaultdict(list)
        tier3_groups = defaultdict(list)

        for act in actuals_data:
            run_id = str(act.get("prediction_run_id") or "")
            run = runs_dict.get(run_id)
            if not run or run.get("is_test"):
                continue
            if act.get("status") != "on_time":
                continue
            if int(act.get("link_generation") or 0) != int(run.get("link_generation") or 0):
                continue

            platform = normalize_platform(run.get("platform"))
            v_id = str(run.get("video_id") or "")
            feat = features_dict.get(v_id, {})

            c_type = str(run.get("content_type") or feat.get("content_type") or "product").strip().lower()
            p_cat = str(run.get("product_category") or feat.get("product_category") or "general").strip().lower()

            record_item = {
                "actual_views": act.get("actual_views", 0),
                "within_predicted_range": act.get("within_predicted_range"),
                "error_pct": act.get("error_pct"),
                "predicted_p25": run.get("p25_views", 0),
                "predicted_p75": run.get("p75_views", 0),
            }

            tier1_groups[(platform, c_type, p_cat)].append(record_item)
            tier2_groups[(platform, c_type, "__ALL__")].append(record_item)
            tier3_groups[(platform, "__ALL__", "__ALL__")].append(record_item)

        upsert_count = 0
        all_calibrations = []

        # Compute metrics for all 3 tiers
        for (plat, c_type, p_cat), recs in tier1_groups.items():
            metrics = PredictionCalibrator.compute_calibration(plat, c_type, recs, product_category=p_cat)
            all_calibrations.append(metrics)

        for (plat, c_type, p_cat), recs in tier2_groups.items():
            metrics = PredictionCalibrator.compute_calibration(plat, c_type, recs, product_category=p_cat)
            all_calibrations.append(metrics)

        for (plat, c_type, p_cat), recs in tier3_groups.items():
            metrics = PredictionCalibrator.compute_calibration(plat, c_type, recs, product_category=p_cat)
            all_calibrations.append(metrics)

        for m in all_calibrations:
            row = {
                "platform": m.platform,
                "content_type": m.content_type,
                "product_category": m.product_category,
                "sample_count": m.sample_count,
                "mean_absolute_percentage_error": m.mape,
                "median_error": m.median_error_pct,
                "underprediction_rate": m.underprediction_rate,
                "overprediction_rate": m.overprediction_rate,
                "calibration_factor": m.calibration_factor,
                "calibration_weights": {"factor": m.calibration_factor},
                "updated_at": datetime.now(timezone.utc).isoformat(),
            }
            try:
                db.table("prediction_calibration").upsert(
                    row,
                    on_conflict="platform,content_type,product_category"
                ).execute()
                upsert_count += 1
            except Exception as e:
                logger.error("Failed to upsert calibration for %s/%s/%s: %s",
                             m.platform, m.content_type, m.product_category, e)

        logger.info("Recomputed %d calibration records across 3 tiers.", upsert_count)
        return upsert_count

    @staticmethod
    def get_diagnostic_breakdown(db: Any = None) -> dict[str, Any]:
        """
        Generates 5-dimensional diagnostic error breakdown:
          1. Presenter Tier (is_new_presenter: Established vs New)
          2. Novelty Risk (3-state repetition_risk: LOW vs MODERATE vs HIGH)
          3. Content Format (content_type)
          4. Timing Fit (timing_score: Peak >1.05, Baseline 0.95-1.05, Off-Peak <0.95)
          5. Platform (platform)
        """
        if db is None:
            try:
                db = get_db()
            except Exception as e:
                logger.error("Database unavailable in get_diagnostic_breakdown: %s", e)
                return {}

        try:
            actuals_res = (
                db.table("prediction_actuals")
                .select("prediction_run_id, actual_views, within_predicted_range, error_pct, link_generation, status")
                .execute()
            )
            actuals_data = actuals_res.data or []

            runs_res = (
                db.table("prediction_runs")
                .select("id, video_id, platform, p25_views, p75_views, is_new_presenter, content_type, product_category, timing_score, novelty_penalty_applied, link_generation, is_test")
                .execute()
            )
            runs_dict = {str(r["id"]): r for r in (runs_res.data or [])}

            features_res = (
                db.table("content_features")
                .select("post_id, repetition_risk, features")
                .eq("post_type", "analyzed_video")
                .execute()
            )
            features_dict = {}
            for f in (features_res.data or []):
                pid = str(f.get("post_id") or "")
                features_dict[pid] = {
                    "repetition_risk": f.get("repetition_risk") or "LOW",
                    "content_type": (f.get("features") or {}).get("content_type"),
                }
        except Exception as e:
            logger.error("Failed to query data for diagnostic breakdown: %s", e)
            return {}

        if not actuals_data:
            return {
                "total_checkpoints": 0,
                "global_mape": 0.0,
                "median_error": 0.0,
                "within_range_pct": 0.0,
                "underpredicted_pct": 0.0,
                "overpredicted_pct": 0.0,
                "by_presenter_tier": [],
                "by_novelty_risk": [],
                "by_content_format": [],
                "by_timing_fit": [],
                "by_platform": [],
            }

        def _calc_group_stats(records_list: list[dict]) -> dict:
            if not records_list:
                return {"sample_count": 0, "mape": 0.0, "within_range_pct": 0.0, "underpredicted_pct": 0.0, "overpredicted_pct": 0.0}
            total = len(records_list)
            errors = [float(r["error_pct"]) for r in records_list if r.get("error_pct") is not None]
            mape = round(sum(errors) / len(errors), 1) if errors else 0.0
            in_range = sum(1 for r in records_list if r.get("within_predicted_range") is True)
            under = sum(1 for r in records_list if r.get("within_predicted_range") is False and (r.get("actual_views") or 0) > (r.get("predicted_p75") or 0))
            over = sum(1 for r in records_list if r.get("within_predicted_range") is False and (r.get("actual_views") or 0) < (r.get("predicted_p25") or 0))
            return {
                "sample_count": total,
                "mape": mape,
                "within_range_pct": round((in_range / total) * 100.0, 1),
                "underpredicted_pct": round((under / total) * 100.0, 1),
                "overpredicted_pct": round((over / total) * 100.0, 1),
            }

        groups_presenter = defaultdict(list)
        groups_novelty = defaultdict(list)
        groups_format = defaultdict(list)
        groups_timing = defaultdict(list)
        groups_platform = defaultdict(list)
        all_records = []

        for act in actuals_data:
            run_id = str(act.get("prediction_run_id") or "")
            run = runs_dict.get(run_id)
            if not run or run.get("is_test"):
                continue
            if act.get("status") != "on_time":
                continue
            if int(act.get("link_generation") or 0) != int(run.get("link_generation") or 0):
                continue

            v_id = str(run.get("video_id") or "")
            feat = features_dict.get(v_id, {})

            p25 = int(run.get("p25_views") or 0)
            p75 = int(run.get("p75_views") or 0)
            item = {
                "actual_views": act.get("actual_views", 0),
                "within_predicted_range": act.get("within_predicted_range"),
                "error_pct": act.get("error_pct"),
                "predicted_p25": p25,
                "predicted_p75": p75,
            }
            all_records.append(item)

            # 1. Presenter tier
            is_new = bool(run.get("is_new_presenter"))
            groups_presenter["New Talent" if is_new else "Established Talent"].append(item)

            # 2. Novelty risk (3-state)
            nov_risk = feat.get("repetition_risk") or ("MODERATE" if run.get("novelty_penalty_applied") else "LOW")
            groups_novelty[nov_risk.upper()].append(item)

            # 3. Content format
            c_type = str(run.get("content_type") or feat.get("content_type") or "product").strip().lower()
            groups_format[c_type].append(item)

            # 4. Timing fit bucket
            t_score = float(run.get("timing_score") or 1.0)
            if t_score > 1.05:
                timing_bucket = "Peak Window"
            elif t_score < 0.95:
                timing_bucket = "Off-Peak Window"
            else:
                timing_bucket = "Baseline Window"
            groups_timing[timing_bucket].append(item)

            # 5. Platform
            plat = normalize_platform(run.get("platform"))
            groups_platform[plat].append(item)

        global_stats = _calc_group_stats(all_records)

        return {
            "total_checkpoints": len(all_records),
            "global_mape": global_stats["mape"],
            "within_range_pct": global_stats["within_range_pct"],
            "underpredicted_pct": global_stats["underpredicted_pct"],
            "overpredicted_pct": global_stats["overpredicted_pct"],
            "by_presenter_tier": [
                {"tier": k, **_calc_group_stats(v)} for k, v in groups_presenter.items()
            ],
            "by_novelty_risk": [
                {"risk_level": k, **_calc_group_stats(v)} for k, v in groups_novelty.items()
            ],
            "by_content_format": [
                {"format": k, **_calc_group_stats(v)} for k, v in groups_format.items()
            ],
            "by_timing_fit": [
                {"timing_window": k, **_calc_group_stats(v)} for k, v in groups_timing.items()
            ],
            "by_platform": [
                {"platform": k, **_calc_group_stats(v)} for k, v in groups_platform.items()
            ],
        }


fetch_calibration_factor = PredictionCalibrator.fetch_calibration_factor
compute_calibration = PredictionCalibrator.compute_calibration
recompute_all_calibrations = PredictionCalibrator.recompute_all_calibrations
get_diagnostic_breakdown = PredictionCalibrator.get_diagnostic_breakdown

