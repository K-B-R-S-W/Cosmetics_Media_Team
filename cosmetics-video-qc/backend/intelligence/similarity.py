"""
intelligence/similarity.py — Novelty Engine, Deduplication & Repetition Risk Scoring
Master Spec v1 (§12, §15)
"""
from __future__ import annotations

import hashlib
import logging
import math
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

logger = logging.getLogger("intelligence.similarity")


@dataclass
class NoveltyScoreResult:
    novelty_score: float                # 0 - 100 (100 = completely novel/fresh)
    repetition_risk: str                # 'LOW', 'MODERATE', 'HIGH'
    is_exact_duplicate: bool = False
    is_near_duplicate: bool = False
    closest_post_id: str | None = None
    closest_post_type: str | None = None   # 'own', 'competitor', or 'analyzed_video'
    closest_post_days_ago: int | None = None
    similarity_pct: float = 0.0
    risk_factors: list[str] = field(default_factory=list)


def calculate_cosine_similarity(vec_a: list[float], vec_b: list[float]) -> float:
    """Computes cosine similarity between two float vectors."""
    if not vec_a or not vec_b or len(vec_a) != len(vec_b):
        return 0.0

    dot = sum(a * b for a, b in zip(vec_a, vec_b))
    norm_a = math.sqrt(sum(a * a for a in vec_a))
    norm_b = math.sqrt(sum(b * b for b in vec_b))

    if norm_a == 0.0 or norm_b == 0.0:
        return 0.0

    return max(0.0, min(1.0, dot / (norm_a * norm_b)))


class SimilarityEngine:
    """Calculates SHA-256 hashes, perceptual hashes, vector cosine similarity, and composite novelty scores."""

    @staticmethod
    def compute_sha256(file_path: str | Path) -> str:
        h = hashlib.sha256()
        with open(file_path, "rb") as f:
            while chunk := f.read(65536):
                h.update(chunk)
        return h.hexdigest()

    @staticmethod
    def compute_quick_dhash(image_path: str, hash_size: int = 8) -> str:
        """Computes difference hash (dHash) for visual frame fingerprinting."""
        try:
            import cv2
            img = cv2.imread(str(image_path), cv2.IMREAD_GRAYSCALE)
            if img is None:
                return "0" * 16
            resized = cv2.resize(img, (hash_size + 1, hash_size))
            diff = resized[:, 1:] > resized[:, :-1]
            return hex(int("".join(["1" if b else "0" for b in diff.flatten()]), 2))[2:].zfill(16)
        except Exception as e:
            logger.warning("dHash computation error: %s", e)
            return "0" * 16

    @staticmethod
    def check_duplicate_in_db(sha256_hash: str, exclude_post_id: str | None = None, exclude_post_ids: set[str] | None = None) -> tuple[bool, str | None, str | None]:
        """
        Checks if sha256_hash exists in content_features table.
        Returns (is_duplicate, closest_post_id, post_type)
        """
        if not sha256_hash:
            return False, None, None

        try:
            from db.client import get_db
            db = get_db()
            query = db.table("content_features").select("post_id, post_type").eq("content_sha256", sha256_hash)
            if exclude_post_id:
                query = query.neq("post_id", exclude_post_id)
            if exclude_post_ids:
                query = query.not_.in_("post_id", sorted(exclude_post_ids))
            res = query.limit(1).execute()
            rows = res.data or []
            if rows:
                match = rows[0]
                return True, str(match.get("post_id")), match.get("post_type")
        except Exception as e:
            logger.warning("Failed to query duplicate sha256 from content_features: %s", e)

        return False, None, None

    @staticmethod
    def evaluate_novelty(
        candidate_features: dict[str, Any],
        candidate_embedding: list[float] | None = None,
        historical_posts: list[dict[str, Any]] | None = None,
        historical_embeddings: dict[str, list[float]] | None = None,
        sha256_hash: str | None = None,
        candidate_post_id: str | None = None,
        exclude_post_ids: set[str] | None = None,
    ) -> NoveltyScoreResult:
        """
        Evaluates candidate video features against recent own, competitor, and prior analyzed posts.
        Weights:
        - 35% Semantic embedding similarity
        - 25% Product category overlap
        - 15% Hook pattern similarity
        - 15% Creative format similarity
        - 10% Visual motion / dHash style similarity
        """
        posts = historical_posts or []
        embeddings = historical_embeddings or {}

        # 1. Exact duplicate check by SHA-256
        is_exact = False
        exact_match_id = None
        exact_post_type = None

        if sha256_hash:
            is_exact, exact_match_id, exact_post_type = SimilarityEngine.check_duplicate_in_db(
                sha256_hash, candidate_post_id,
                **({"exclude_post_ids": exclude_post_ids} if exclude_post_ids else {}),
            )

        if is_exact:
            return NoveltyScoreResult(
                novelty_score=0.0,
                repetition_risk="HIGH",
                is_exact_duplicate=True,
                closest_post_id=exact_match_id,
                closest_post_type=exact_post_type or "analyzed_video",
                similarity_pct=100.0,
                risk_factors=["Exact SHA-256 duplicate of previously analyzed content"]
            )

        if not posts:
            return NoveltyScoreResult(
                novelty_score=100.0,
                repetition_risk="LOW",
                similarity_pct=0.0
            )

        c_product = str(candidate_features.get("product_category", candidate_features.get("product", ""))).lower().strip()
        c_format = str(candidate_features.get("creative_format", "")).lower().strip()
        c_hook = str(candidate_features.get("hook_pattern", candidate_features.get("hook", ""))).lower().strip()
        c_topic = str(candidate_features.get("topic", "")).lower().strip()
        c_presenter = candidate_features.get("presenter_cluster_id")

        max_similarity = 0.0
        closest_post = None
        risk_reasons = []

        for p in posts:
            sim = 0.0
            reasons = []
            pid = str(p.get("id") or p.get("post_id", ""))
            if candidate_post_id and pid == str(candidate_post_id):
                continue

            # 1. Semantic Embedding Similarity (35%)
            if candidate_embedding and pid in embeddings:
                hist_vec = embeddings[pid]
                sem_sim = calculate_cosine_similarity(candidate_embedding, hist_vec)
                sim += 0.35 * sem_sim
                if sem_sim > 0.85:
                    reasons.append(f"high semantic transcript similarity ({int(sem_sim*100)}%)")
            else:
                p_caption = str(p.get("caption", "")).lower()
                if c_topic and c_topic in p_caption:
                    sim += 0.25
                    reasons.append("topic overlap")

            # 2. Product Category Overlap (25%)
            p_features = p.get("features", {}) if isinstance(p.get("features"), dict) else {}
            p_product = str(p_features.get("product_category", p.get("product_category", ""))).lower().strip()
            if not p_product:
                p_caption = str(p.get("caption", "")).lower()
                if c_product and c_product in p_caption:
                    p_product = c_product

            if c_product and p_product and c_product == p_product:
                sim += 0.25
                reasons.append(f"identical product category ({c_product})")

            # 3. Hook Pattern Similarity (15%)
            p_hook = str(p_features.get("hook_pattern", "")).lower().strip()
            if c_hook and p_hook and c_hook == p_hook and c_hook != "other":
                sim += 0.15
                reasons.append(f"same hook pattern ({c_hook})")

            # 4. Creative Format Similarity (15%)
            p_format = str(p_features.get("creative_format", p.get("content_type", ""))).lower().strip()
            if c_format and p_format and c_format == p_format:
                sim += 0.15
                reasons.append(f"same creative format ({c_format})")

            # 5. Visual Motion / Style Similarity (10%)
            if c_presenter and p.get("presenter_cluster_id") == c_presenter and c_presenter is not None:
                sim += 0.10
                reasons.append("same presenter")

            if sim > max_similarity:
                max_similarity = sim
                closest_post = p
                risk_reasons = reasons

        sim_pct = round(min(100.0, max_similarity * 100.0), 1)
        novelty_score = round(max(0.0, 100.0 - sim_pct), 1)

        if novelty_score < 40.0:
            risk = "HIGH"
        elif novelty_score < 70.0:
            risk = "MODERATE"
        else:
            risk = "LOW"

        return NoveltyScoreResult(
            novelty_score=novelty_score,
            repetition_risk=risk,
            similarity_pct=sim_pct,
            closest_post_id=str(closest_post.get("id") or closest_post.get("post_id")) if closest_post else None,
            closest_post_type=closest_post.get("post_type", "own") if closest_post else None,
            risk_factors=risk_reasons
        )
