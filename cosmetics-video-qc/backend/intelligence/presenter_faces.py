from __future__ import annotations

import base64
import json
import logging
import math
import os
import time
import uuid
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Protocol

import cv2
import numpy as np

from intelligence.face_models import (
    SFACE_MODEL,
    YUNET_MODEL,
    model_paths,
    verify_model_file,
)

logger = logging.getLogger("intelligence.presenter_faces")

PRESENTER_ENABLED_ENV = "PRESENTER_ENABLED"
PRESENTER_MIN_SECONDS_ENV = "PRESENTER_MIN_SECONDS"
PRESENTER_MIN_SHARE_ENV = "PRESENTER_MIN_SHARE"
PRESENTER_MATCH_THRESHOLD_ENV = "PRESENTER_MATCH_THRESHOLD"
PRESENTER_RECENT_WINDOW_ENV = "PRESENTER_RECENT_WINDOW"
PRESENTER_REPEAT_MIN_ENV = "PRESENTER_REPEAT_MIN"
PRESENTER_FEEDS_PREDICTION_ENV = "PRESENTER_FEEDS_PREDICTION"
PRESENTER_EMBEDDING_METHOD_ENV = "PRESENTER_EMBEDDING_METHOD"
PRESENTER_JOIN_TIMEOUT_ENV = "PRESENTER_JOIN_TIMEOUT_SEC"

DEFAULT_MIN_SECONDS = 3.0
DEFAULT_MIN_SHARE = 0.15
# Calibrated on 25 clips / 23 presenter tracks / 231 labelled pairs with trimmed_mean:
# lowest same-person pair = 0.578 (clip11 vs clip24), highest different-person pair = 0.472,
# zero-error range [0.472, 0.578] (gap +0.105, midpoint 0.525).
# Margin at 0.53: +0.058 above highest different-person pair, -0.048 below lowest same-person pair.
DEFAULT_MATCH_THRESHOLD = 0.53
DEFAULT_RECENT_WINDOW = 5
DEFAULT_REPEAT_MIN = 1
# Calibrated on 25 clips / 23 presenter tracks / 231 labelled pairs:
# trimmed_mean widens the zero-error gap to +0.105 ([0.472, 0.578]) vs mean_all +0.070 ([0.493, 0.563]).
DEFAULT_EMBEDDING_METHOD = "trimmed_mean"
# How long the orchestrator keeps waiting for the presenter thread AFTER every
# other stage has finished; a healthy thread has long since finished, so this
# never delays a normal job, it only bounds a stuck thread.
DEFAULT_JOIN_TIMEOUT_SEC = 60

# Track embedding aggregation constants.
# Frontality terms are each clipped to [0, 1] using existing landmark metrics:
#   yaw:   1 - nose_horiz_offset / LANDMARK_NOSE_HORIZ_MAX_OFFSET (0.62)
#   roll:  1 - eye_roll_deg / LANDMARK_MAX_EYE_ROLL_DEG (35.0)
#   pitch: 1 - |nose_vert_ratio - 0.59| / 0.30 (0.59 = presenter median nose_vert)
# Size term saturates at 240 px face width (clip(bbox_width / 240, 0, 1)).
QUALITY_PITCH_TARGET_NOSE_VERT = 0.59
QUALITY_PITCH_SCALE = 0.30
QUALITY_SIZE_REF_WIDTH_PX = 240.0
QUALITY_FALLBACK_FRONTALITY = 0.5
TOP_QUALITY_MIN_K = 3
TOP5_QUALITY_K = 5
TOP25PCT_QUALITY_FRAC = 0.25
TOP50PCT_QUALITY_FRAC = 0.50
TRIMMED_MEAN_DROP_FRAC = 0.25
TWO_CENTROIDS_MAX_ITERS = 15
PROD_EMBEDDING_METHODS = (
    "mean_all",
    "top5_quality",
    "top25pct_quality",
    "top50pct_quality",
    "trimmed_mean",
)
EVAL_EMBEDDING_METHODS = (*PROD_EMBEDDING_METHODS, "two_centroids")

SAME_VIDEO_COSINE_THRESHOLD = 0.363
AMBIGUOUS_MARGIN = 0.03
MIN_DETECTIONS_FOR_MATCH = 3
MAX_EXEMPLARS_PER_PERSON = 10

# Calibrated on 18 real clips (13 presenter tracks vs 15 non-face/cameo tracks).
# DET_SCORE_MIN=0.72 keeps 22/23 (95.7%) on lowest-min presenter clip15#0 and 100%
# on all other 12 presenters; raising further would drop real presenter frames.
DET_SCORE_MIN = 0.72
MIN_FACE_WIDTH_PX = 80.0
# Track-level gates: lowest presenter median score is 0.888 (clip11#0), highest
# non-face/cameo median is 0.824 (clip17#1; clip08#1=0.781, clip18#0=0.738).
# Margin: +0.038 below lowest presenter, +0.026 above highest non-face track.
TRACK_MIN_MEDIAN_SCORE = 0.85
TRACK_MIN_VALID_RATIO = 0.80
TRACK_REJECT_IOU_THRESHOLD = 0.30
# Per-frame box de-duplication before embedding: overlapping boxes on one face
# (IoU >= 0.50) keep only the highest-scoring detection.
SAME_FRAME_DEDUPE_IOU = 0.50
# YuNet 5-point landmarks: right eye, left eye, nose tip, right mouth, left mouth.
# Bounds chosen from all 13 presenter tracks with explicit margins to both sides:
#   eye_width_ratio:   presenters [0.29, 0.54]  (clip18#1 non-face=0.25) -> [0.26, 0.65]
#   eye_roll_deg:      presenters max 28.7 deg  -> <= 35.0 deg
#   nose_vert_ratio:   presenters [0.47, 0.77]  (0=eyes, 1=mouth)        -> [0.25, 0.85]
#   nose_horiz_offset: presenters max 0.57      -> <= 0.62
#   mouth_width_ratio: presenters [0.23, 0.50]  (non-faces 0.19, 0.21)   -> [0.22, 0.65]
#   eye_to_mouth_ratio:presenters [0.30, 0.41]  (non-faces 0.54, 0.60)   -> [0.20, 0.50]
LANDMARK_EYE_DIST_MIN_RATIO = 0.26
LANDMARK_EYE_DIST_MAX_RATIO = 0.65
LANDMARK_MAX_EYE_ROLL_DEG = 35.0
LANDMARK_NOSE_VERT_MIN_RATIO = 0.25
LANDMARK_NOSE_VERT_MAX_RATIO = 0.85
LANDMARK_NOSE_HORIZ_MAX_OFFSET = 0.62
LANDMARK_MOUTH_WIDTH_MIN_RATIO = 0.22
LANDMARK_MOUTH_WIDTH_MAX_RATIO = 0.65
LANDMARK_EYE_TO_MOUTH_MIN_RATIO = 0.20
LANDMARK_EYE_TO_MOUTH_MAX_RATIO = 0.50

SAMPLE_FPS_NORMAL = 1.0
SAMPLE_FPS_LONG = 0.5
LONG_VIDEO_SEC = 90.0
MAX_SAMPLED_FRAMES = 120

THUMBNAIL_SIZE_PX = 96
THUMBNAIL_MAX_BYTES = 12 * 1024

REPEAT_MESSAGE = "Same presenter detected. For the next video, change the presenter."
FAILURE_WARNING = "presenter_failure"


class PresenterUnavailableError(RuntimeError):
    pass


def _env_bool(name: str, default: bool) -> bool:
    raw = (os.getenv(name) or "").strip().lower()
    if not raw:
        return default
    if raw in ("1", "true", "yes", "on"):
        return True
    if raw in ("0", "false", "no", "off"):
        return False
    return default


def _env_float(name: str, default: float) -> float:
    raw = (os.getenv(name) or "").strip()
    if not raw:
        return default
    try:
        val = float(raw)
        return val if math.isfinite(val) else default
    except ValueError:
        return default


def _env_int(name: str, default: int, *, minimum: int = 1) -> int:
    raw = (os.getenv(name) or "").strip()
    if not raw:
        return default
    try:
        val = int(raw)
        return max(minimum, val)
    except ValueError:
        return default


def presenter_enabled() -> bool:
    return _env_bool(PRESENTER_ENABLED_ENV, True)


def presenter_join_timeout_sec() -> int:
    return _env_int(PRESENTER_JOIN_TIMEOUT_ENV, DEFAULT_JOIN_TIMEOUT_SEC, minimum=1)


def presenter_feeds_prediction() -> bool:
    return _env_bool(PRESENTER_FEEDS_PREDICTION_ENV, False)


@dataclass
class FaceDetection:
    bbox: tuple[float, float, float, float]  # x, y, w, h
    score: float
    landmarks: tuple[tuple[float, float], ...] | None = None
    raw_row: np.ndarray | None = None


class FaceDetector(Protocol):
    def detect(self, frame_bgr: np.ndarray) -> list[FaceDetection]: ...


class FaceEmbedder(Protocol):
    def embed(self, frame_bgr: np.ndarray, detection: FaceDetection) -> np.ndarray: ...


class YuNetDetector:
    def __init__(self, model_path: Path, *, score_threshold: float = DET_SCORE_MIN):
        if not hasattr(cv2, "FaceDetectorYN"):
            raise PresenterUnavailableError("OpenCV build lacks cv2.FaceDetectorYN")
        self._detector = cv2.FaceDetectorYN.create(
            str(model_path),
            "",
            (320, 320),
            score_threshold=score_threshold,
            nms_threshold=0.3,
            top_k=5000,
        )

    def detect(self, frame_bgr: np.ndarray) -> list[FaceDetection]:
        h, w = frame_bgr.shape[:2]
        self._detector.setInputSize((w, h))
        _ok, faces = self._detector.detect(frame_bgr)
        if faces is None or len(faces) == 0:
            return []
        out: list[FaceDetection] = []
        for row in faces:
            x, y, fw, fh = float(row[0]), float(row[1]), float(row[2]), float(row[3])
            score = float(row[14])
            landmarks = (
                (float(row[4]), float(row[5])),
                (float(row[6]), float(row[7])),
                (float(row[8]), float(row[9])),
                (float(row[10]), float(row[11])),
                (float(row[12]), float(row[13])),
            )
            out.append(FaceDetection(bbox=(x, y, fw, fh), score=score, landmarks=landmarks, raw_row=row))
        return out


class SFaceEmbedder:
    def __init__(self, model_path: Path):
        if not hasattr(cv2, "FaceRecognizerSF"):
            raise PresenterUnavailableError("OpenCV build lacks cv2.FaceRecognizerSF")
        self._recognizer = cv2.FaceRecognizerSF.create(str(model_path), "")

    def embed(self, frame_bgr: np.ndarray, detection: FaceDetection) -> np.ndarray:
        if detection.raw_row is not None:
            aligned = self._recognizer.alignCrop(frame_bgr, detection.raw_row)
        else:
            x, y, fw, fh = detection.bbox
            h, w = frame_bgr.shape[:2]
            x0, y0 = max(0, int(x)), max(0, int(y))
            x1, y1 = min(w, int(x + fw)), min(h, int(y + fh))
            crop = frame_bgr[y0:y1, x0:x1]
            aligned = cv2.resize(crop, (112, 112)) if crop.size else np.zeros((112, 112, 3), dtype=np.uint8)
        feat = self._recognizer.feature(aligned)
        return l2_normalise(np.asarray(feat, dtype=np.float32).reshape(-1))


def load_real_models(model_dir: str | Path | None = None) -> tuple[YuNetDetector, SFaceEmbedder]:
    paths = model_paths(model_dir)
    for spec in (YUNET_MODEL, SFACE_MODEL):
        ok, reason = verify_model_file(paths[spec.key], spec)
        if not ok:
            raise PresenterUnavailableError(reason)
    return YuNetDetector(paths["yunet"]), SFaceEmbedder(paths["sface"])


def l2_normalise(vec: np.ndarray) -> np.ndarray:
    arr = np.asarray(vec, dtype=np.float32).reshape(-1)
    norm = float(np.linalg.norm(arr))
    if norm <= 1e-12 or not math.isfinite(norm):
        return np.zeros_like(arr, dtype=np.float32)
    return arr / norm


def cosine_similarity(a: np.ndarray, b: np.ndarray) -> float:
    va = l2_normalise(a)
    vb = l2_normalise(b)
    if va.size == 0 or va.size != vb.size:
        return 0.0
    return float(np.dot(va, vb))


def _clip01(value: float) -> float:
    if not math.isfinite(value):
        return 0.0
    return max(0.0, min(1.0, float(value)))


def detection_frontality(metrics: dict[str, float] | None) -> float:
    if not metrics:
        return QUALITY_FALLBACK_FRONTALITY
    yaw = _clip01(1.0 - float(metrics.get("nose_horiz_offset", 0.0)) / LANDMARK_NOSE_HORIZ_MAX_OFFSET)
    roll = _clip01(1.0 - float(metrics.get("eye_roll_deg", 0.0)) / LANDMARK_MAX_EYE_ROLL_DEG)
    pitch = _clip01(
        1.0 - abs(float(metrics.get("nose_vert_ratio", QUALITY_PITCH_TARGET_NOSE_VERT)) - QUALITY_PITCH_TARGET_NOSE_VERT) / QUALITY_PITCH_SCALE
    )
    return yaw * roll * pitch


def detection_quality(item: dict[str, Any]) -> float:
    score = _clip01(float(item.get("score", 0.0)))
    frontality = detection_frontality(item.get("metrics"))
    size = _clip01(float(item.get("bbox_width", 0.0)) / QUALITY_SIZE_REF_WIDTH_PX)
    return score * frontality * size


def _two_centroids_spherical(vecs: list[np.ndarray]) -> list[np.ndarray]:
    n = len(vecs)
    if n == 0:
        return []
    if n == 1:
        return [l2_normalise(vecs[0])]

    best_pair = (0, 1)
    min_sim = float("inf")
    for i in range(n):
        for j in range(i + 1, n):
            sim = cosine_similarity(vecs[i], vecs[j])
            if sim < min_sim:
                min_sim = sim
                best_pair = (i, j)

    c0 = l2_normalise(vecs[best_pair[0]])
    c1 = l2_normalise(vecs[best_pair[1]])
    labels = [0] * n
    for _ in range(TWO_CENTROIDS_MAX_ITERS):
        new_labels = [
            0 if cosine_similarity(v, c0) >= cosine_similarity(v, c1) else 1
            for v in vecs
        ]
        if new_labels == labels:
            break
        labels = new_labels
        g0 = [vecs[i] for i, lb in enumerate(labels) if lb == 0]
        g1 = [vecs[i] for i, lb in enumerate(labels) if lb == 1]
        if not g0 or not g1:
            return [l2_normalise(np.mean(vecs, axis=0))]
        c0 = l2_normalise(np.mean(g0, axis=0))
        c1 = l2_normalise(np.mean(g1, axis=0))

    g0_idx = [i for i, lb in enumerate(labels) if lb == 0]
    g1_idx = [i for i, lb in enumerate(labels) if lb == 1]
    if not g0_idx or not g1_idx:
        return [l2_normalise(np.mean(vecs, axis=0))]
    clusters = [(len(g0_idx), g0_idx[0], c0), (len(g1_idx), g1_idx[0], c1)]
    clusters.sort(key=lambda tup: (-tup[0], tup[1]))
    return [clusters[0][2], clusters[1][2]]


def build_track_embedding(
    items: list[dict[str, Any]],
    method: str = DEFAULT_EMBEDDING_METHOD,
) -> np.ndarray | list[np.ndarray]:
    if not items:
        return np.zeros((0,), dtype=np.float32)
    vecs = [item["embedding"] for item in items]
    norm_method = (method or DEFAULT_EMBEDDING_METHOD).strip().lower()

    if norm_method == "mean_all":
        return l2_normalise(np.mean(vecs, axis=0))

    n = len(items)
    if norm_method in ("top5_quality", "top25pct_quality", "top50pct_quality"):
        if norm_method == "top5_quality":
            raw_k = TOP5_QUALITY_K
        elif norm_method == "top25pct_quality":
            raw_k = math.ceil(TOP25PCT_QUALITY_FRAC * n)
        else:
            raw_k = math.ceil(TOP50PCT_QUALITY_FRAC * n)
        k = min(n, max(TOP_QUALITY_MIN_K, raw_k))
        ranked = sorted(
            range(n),
            key=lambda idx: (-detection_quality(items[idx]), idx),
        )
        selected = [vecs[idx] for idx in ranked[:k]]
        return l2_normalise(np.mean(selected, axis=0))

    if norm_method == "trimmed_mean":
        prelim = l2_normalise(np.mean(vecs, axis=0))
        drop_n = int(n * TRIMMED_MEAN_DROP_FRAC)
        keep_n = max(min(n, TOP_QUALITY_MIN_K), n - drop_n)
        ranked = sorted(
            range(n),
            key=lambda idx: (-cosine_similarity(vecs[idx], prelim), idx),
        )
        selected = [vecs[idx] for idx in ranked[:keep_n]]
        return l2_normalise(np.mean(selected, axis=0))

    if norm_method == "two_centroids":
        return _two_centroids_spherical(vecs)

    raise ValueError(f"Unknown track embedding method: {method}")


def embedding_pair_similarity(
    a: np.ndarray | list[np.ndarray],
    b: np.ndarray | list[np.ndarray],
) -> float:
    list_a = a if isinstance(a, list) else [a]
    list_b = b if isinstance(b, list) else [b]
    if not list_a or not list_b:
        return 0.0
    return max(cosine_similarity(va, vb) for va in list_a for vb in list_b)


def presenter_embedding_method() -> str:
    raw = (os.getenv(PRESENTER_EMBEDDING_METHOD_ENV) or "").strip().lower()
    if raw in PROD_EMBEDDING_METHODS:
        return raw
    return DEFAULT_EMBEDDING_METHOD


def landmark_geometry_metrics(detection: FaceDetection) -> dict[str, float] | None:
    if not detection.landmarks or len(detection.landmarks) < 5:
        return None
    _x, _y, fw, fh = detection.bbox
    if fw <= 0 or fh <= 0:
        return None
    re_x, re_y = detection.landmarks[0]
    le_x, le_y = detection.landmarks[1]
    nose_x, nose_y = detection.landmarks[2]
    rm_x, rm_y = detection.landmarks[3]
    lm_x, lm_y = detection.landmarks[4]
    eye_dx = abs(le_x - re_x)
    eye_dy = abs(le_y - re_y)
    eye_dist = math.hypot(le_x - re_x, le_y - re_y)
    eye_mid_x = 0.5 * (re_x + le_x)
    eye_mid_y = 0.5 * (re_y + le_y)
    mouth_mid_y = 0.5 * (rm_y + lm_y)
    mouth_dist = math.hypot(lm_x - rm_x, lm_y - rm_y)
    eye_to_mouth_dy = mouth_mid_y - eye_mid_y
    nose_vert_ratio = (nose_y - eye_mid_y) / eye_to_mouth_dy if eye_to_mouth_dy > 1e-6 else -1.0
    return {
        "eye_width_ratio": eye_dist / fw,
        "eye_roll_deg": math.degrees(math.atan2(eye_dy, max(eye_dx, 1e-6))),
        "nose_vert_ratio": nose_vert_ratio,
        "nose_horiz_offset": abs(nose_x - eye_mid_x) / max(eye_dx, 1.0),
        "mouth_width_ratio": mouth_dist / fw,
        "eye_to_mouth_ratio": eye_to_mouth_dy / fh,
    }


def landmarks_are_plausible(detection: FaceDetection) -> bool:
    _x, _y, fw, fh = detection.bbox
    if fw < MIN_FACE_WIDTH_PX or fh <= 0:
        return False
    if detection.score < DET_SCORE_MIN:
        return False
    if not detection.landmarks:
        return True
    metrics = landmark_geometry_metrics(detection)
    if metrics is None:
        return False
    if not (LANDMARK_EYE_DIST_MIN_RATIO <= metrics["eye_width_ratio"] <= LANDMARK_EYE_DIST_MAX_RATIO):
        return False
    if metrics["eye_roll_deg"] > LANDMARK_MAX_EYE_ROLL_DEG:
        return False
    if not (LANDMARK_NOSE_VERT_MIN_RATIO <= metrics["nose_vert_ratio"] <= LANDMARK_NOSE_VERT_MAX_RATIO):
        return False
    if metrics["nose_horiz_offset"] > LANDMARK_NOSE_HORIZ_MAX_OFFSET:
        return False
    if not (LANDMARK_MOUTH_WIDTH_MIN_RATIO <= metrics["mouth_width_ratio"] <= LANDMARK_MOUTH_WIDTH_MAX_RATIO):
        return False
    if not (LANDMARK_EYE_TO_MOUTH_MIN_RATIO <= metrics["eye_to_mouth_ratio"] <= LANDMARK_EYE_TO_MOUTH_MAX_RATIO):
        return False
    return True


def _is_side_profile_only(detection: FaceDetection) -> bool:
    metrics = landmark_geometry_metrics(detection)
    if metrics is None:
        return False
    vertical_ok = (
        LANDMARK_NOSE_VERT_MIN_RATIO <= metrics["nose_vert_ratio"] <= LANDMARK_NOSE_VERT_MAX_RATIO
        and LANDMARK_EYE_TO_MOUTH_MIN_RATIO <= metrics["eye_to_mouth_ratio"] <= LANDMARK_EYE_TO_MOUTH_MAX_RATIO
    )
    if not vertical_ok:
        return False
    if metrics["eye_width_ratio"] > LANDMARK_EYE_DIST_MAX_RATIO or metrics["mouth_width_ratio"] > LANDMARK_MOUTH_WIDTH_MAX_RATIO:
        return False
    return (
        metrics["eye_width_ratio"] < LANDMARK_EYE_DIST_MIN_RATIO
        or metrics["nose_horiz_offset"] > LANDMARK_NOSE_HORIZ_MAX_OFFSET
        or metrics["mouth_width_ratio"] < LANDMARK_MOUTH_WIDTH_MIN_RATIO
    )


def _bbox_iou(a: tuple[float, float, float, float], b: tuple[float, float, float, float]) -> float:
    ax, ay, aw, ah = a
    bx, by, bw, bh = b
    x0 = max(ax, bx)
    y0 = max(ay, by)
    x1 = min(ax + aw, bx + bw)
    y1 = min(ay + ah, by + bh)
    inter = max(0.0, x1 - x0) * max(0.0, y1 - y0)
    if inter <= 0.0:
        return 0.0
    union = aw * ah + bw * bh - inter
    return inter / union if union > 0.0 else 0.0


def dedupe_frame_detections(
    detections: list[FaceDetection],
    *,
    iou_threshold: float = SAME_FRAME_DEDUPE_IOU,
) -> list[FaceDetection]:
    if len(detections) <= 1:
        return list(detections)
    ordered = sorted(enumerate(detections), key=lambda pair: (-float(pair[1].score), pair[0]))
    kept: list[FaceDetection] = []
    for _idx, det in ordered:
        if any(_bbox_iou(det.bbox, prev.bbox) >= iou_threshold for prev in kept):
            continue
        kept.append(det)
    return kept


def make_face_thumbnail(frame_bgr: np.ndarray, bbox: tuple[float, float, float, float]) -> str | None:
    if frame_bgr is None or frame_bgr.size == 0:
        return None
    h, w = frame_bgr.shape[:2]
    x, y, fw, fh = bbox
    pad_x, pad_y = fw * 0.2, fh * 0.2
    x0 = max(0, int(round(x - pad_x)))
    y0 = max(0, int(round(y - pad_y)))
    x1 = min(w, int(round(x + fw + pad_x)))
    y1 = min(h, int(round(y + fh + pad_y)))
    if x1 <= x0 or y1 <= y0:
        return None
    crop = frame_bgr[y0:y1, x0:x1]
    resized = cv2.resize(crop, (THUMBNAIL_SIZE_PX, THUMBNAIL_SIZE_PX), interpolation=cv2.INTER_AREA)
    for quality in (80, 65, 50, 35):
        ok, encoded = cv2.imencode(".jpg", resized, [int(cv2.IMWRITE_JPEG_QUALITY), quality])
        if not ok:
            return None
        raw = encoded.tobytes()
        if len(raw) <= THUMBNAIL_MAX_BYTES:
            return "data:image/jpeg;base64," + base64.b64encode(raw).decode("ascii")
    return None


def sample_video_frames(video_path: str | Path) -> tuple[list[tuple[int, float, np.ndarray]], float, float]:
    cap = cv2.VideoCapture(str(video_path))
    if not cap.isOpened():
        raise PresenterUnavailableError(f"Could not open video: {video_path}")
    try:
        fps = float(cap.get(cv2.CAP_PROP_FPS) or 0.0)
        if not math.isfinite(fps) or fps <= 0:
            fps = 25.0
        total_frames = int(cap.get(cv2.CAP_PROP_FRAME_COUNT) or 0)
        duration = total_frames / fps if total_frames > 0 else 0.0
        target_fps = SAMPLE_FPS_LONG if duration > LONG_VIDEO_SEC else SAMPLE_FPS_NORMAL
        step_sec = 1.0 / target_fps
        if duration > 0 and (duration / step_sec) > MAX_SAMPLED_FRAMES:
            step_sec = duration / float(MAX_SAMPLED_FRAMES)

        sampled: list[tuple[int, float, np.ndarray]] = []
        frame_idx = 0
        next_ts = 0.0
        while len(sampled) < MAX_SAMPLED_FRAMES:
            ts = frame_idx / fps
            if ts + 1e-6 < next_ts:
                if not cap.grab():
                    break
                frame_idx += 1
                continue
            ok, frame = cap.read()
            if not ok:
                break
            sampled.append((len(sampled), round(ts, 3), frame))
            next_ts += step_sec
            frame_idx += 1
        actual_duration = duration if duration > 0 else (frame_idx / fps if frame_idx > 0 else 0.0)
        return sampled, actual_duration, step_sec
    finally:
        cap.release()


def _parse_embedding(value: Any) -> np.ndarray | None:
    if value is None:
        return None
    if isinstance(value, np.ndarray):
        return l2_normalise(value)
    if isinstance(value, str):
        text = value.strip()
        if text.startswith("[") and text.endswith("]"):
            try:
                value = json.loads(text)
            except Exception:
                return None
        else:
            return None
    if isinstance(value, (list, tuple)) and value:
        try:
            return l2_normalise(np.asarray([float(x) for x in value], dtype=np.float32))
        except (TypeError, ValueError):
            return None
    return None


def _embedding_literal(vec: np.ndarray) -> str:
    return "[" + ",".join(f"{float(x):.6f}" for x in l2_normalise(vec)) + "]"


@dataclass
class _EmbeddedFace:
    sample_index: int
    timestamp_sec: float
    detection: FaceDetection
    embedding: np.ndarray
    frame_bgr: np.ndarray | None = None


def cluster_within_video(
    faces: list[_EmbeddedFace],
    *,
    threshold: float = SAME_VIDEO_COSINE_THRESHOLD,
) -> list[list[_EmbeddedFace]]:
    n = len(faces)
    if n == 0:
        return []
    parent = list(range(n))
    comp_frames: dict[int, set[int]] = {i: {faces[i].sample_index} for i in range(n)}

    def find(i: int) -> int:
        while parent[i] != i:
            parent[i] = parent[parent[i]]
            i = parent[i]
        return i

    pairs: list[tuple[float, int, int]] = []
    for i in range(n):
        for j in range(i + 1, n):
            if faces[i].sample_index == faces[j].sample_index:
                continue
            sim = cosine_similarity(faces[i].embedding, faces[j].embedding)
            if sim >= threshold:
                pairs.append((sim, i, j))
    pairs.sort(key=lambda item: (-item[0], item[1], item[2]))

    for _sim, i, j in pairs:
        ri, rj = find(i), find(j)
        if ri == rj:
            continue
        # Cannot-link: detections from the same frame can never belong to one person.
        if not comp_frames[ri].isdisjoint(comp_frames[rj]):
            continue
        parent[rj] = ri
        comp_frames[ri] |= comp_frames.pop(rj)

    groups: dict[int, list[_EmbeddedFace]] = {}
    for i in range(n):
        groups.setdefault(find(i), []).append(faces[i])
    ordered = sorted(
        groups.values(),
        key=lambda g: (-len({f.sample_index for f in g}), min(f.sample_index for f in g)),
    )
    return ordered


def _format_date(ts: Any) -> str:
    text = str(ts or "").strip()
    if len(text) >= 10 and text[4:5] == "-" and text[7:8] == "-":
        return text[:10]
    return "unknown"


def _build_repeat_detail(
    recent_count: int,
    recent_window: int,
    in_a_row: int,
    earlier_videos: list[dict[str, Any]],
) -> str:
    parts = [f"{v.get('filename') or v.get('video_id')}, {v.get('date') or 'unknown'}" for v in earlier_videos[:5]]
    inside = f" ({'; '.join(parts)})" if parts else ""
    # Every count is about EARLIER videos; the video being checked is not included.
    if recent_window <= 1:
        return f"Also in your previous video{inside}."
    streak = ""
    if in_a_row == 1:
        streak = ", including the previous one"
    elif in_a_row > 1:
        streak = f", the previous {in_a_row} in a row"
    return f"In {recent_count} of your previous {recent_window} videos{inside}{streak}."


def detect_and_group_clip(
    video_path: str | Path,
    *,
    detector: FaceDetector | None = None,
    embedder: FaceEmbedder | None = None,
    model_dir: str | Path | None = None,
    frames_override: list[tuple[int, float, np.ndarray]] | None = None,
    duration_override: float | None = None,
    step_sec_override: float | None = None,
) -> dict[str, Any]:
    cv2.setNumThreads(1)
    if detector is None or embedder is None:
        real_det, real_emb = load_real_models(model_dir)
        detector = detector or real_det
        embedder = embedder or real_emb

    if frames_override is not None:
        sampled = frames_override
        step_sec = float(step_sec_override or 1.0)
        duration = float(duration_override if duration_override is not None else max(len(sampled) * step_sec, 1.0))
    else:
        sampled, duration, step_sec = sample_video_frames(video_path)

    min_seconds = _env_float(PRESENTER_MIN_SECONDS_ENV, DEFAULT_MIN_SECONDS)
    min_share = _env_float(PRESENTER_MIN_SHARE_ENV, DEFAULT_MIN_SHARE)

    embedded: list[_EmbeddedFace] = []
    rejected_candidates: list[tuple[int, FaceDetection]] = []
    for sample_idx, ts, frame_bgr in sampled:
        frame_dets = dedupe_frame_detections(detector.detect(frame_bgr))
        for det in frame_dets:
            _x, _y, fw, fh = det.bbox
            if fw < MIN_FACE_WIDTH_PX or fh <= 0 or det.score < DET_SCORE_MIN:
                continue
            if not landmarks_are_plausible(det):
                # Side profiles of a real presenter are dropped before embedding
                # but do not penalize the frontal track's non-face valid_ratio.
                if not _is_side_profile_only(det):
                    rejected_candidates.append((sample_idx, det))
                continue
            vec = l2_normalise(embedder.embed(frame_bgr, det))
            if float(np.linalg.norm(vec)) <= 1e-6:
                continue
            embedded.append(_EmbeddedFace(sample_idx, ts, det, vec, frame_bgr))

    groups = cluster_within_video(embedded)
    people: list[dict[str, Any]] = []
    for group in groups:
        scores = [float(item.detection.score) for item in group]
        median_score = float(np.median(scores)) if scores else 0.0
        if median_score < TRACK_MIN_MEDIAN_SCORE:
            continue
        valid_frames = {item.sample_index for item in group}
        rejected_near_track = sum(
            1
            for r_idx, r_det in rejected_candidates
            if r_idx not in valid_frames
            and any(_bbox_iou(r_det.bbox, item.detection.bbox) >= TRACK_REJECT_IOU_THRESHOLD for item in group)
        )
        valid_ratio = len(group) / float(len(group) + rejected_near_track)
        if valid_ratio < TRACK_MIN_VALID_RATIO:
            continue
        unique_samples = len(valid_frames)
        seconds_on_screen = round(unique_samples * step_sec, 2)
        share_of_video = round(min(1.0, seconds_on_screen / duration), 4) if duration > 0 else 0.0
        is_presenter = (seconds_on_screen >= min_seconds) and (share_of_video >= min_share)
        detection_metrics = [landmark_geometry_metrics(item.detection) for item in group]
        metrics = [m for m in detection_metrics if m is not None]
        track_items = [
            {
                "embedding": item.embedding,
                "score": float(item.detection.score),
                "metrics": m,
                "bbox_width": float(item.detection.bbox[2]),
            }
            for item, m in zip(group, detection_metrics)
        ]
        mean_vec = build_track_embedding(track_items, method=presenter_embedding_method())
        best_face = max(group, key=lambda item: (item.detection.score, item.detection.bbox[2]))
        thumb = make_face_thumbnail(best_face.frame_bgr, best_face.detection.bbox) if best_face.frame_bgr is not None else None
        frame_counts: dict[int, int] = {}
        for item in group:
            frame_counts[item.sample_index] = frame_counts.get(item.sample_index, 0) + 1
        frames_with_multiple = sum(1 for c in frame_counts.values() if c >= 2)
        people.append({
            "detections": len(group),
            "frames_seen": unique_samples,
            "frames_with_multiple_detections": frames_with_multiple,
            "seconds_on_screen": seconds_on_screen,
            "share_of_video": share_of_video,
            "is_presenter": is_presenter,
            "embedding": mean_vec,
            "thumbnail": thumb,
            "scores": scores,
            "landmark_metrics": metrics,
            "valid_ratio": round(valid_ratio, 4),
            "detection_embeddings": [item.embedding for item in group],
            "detection_scores": list(scores),
            "detection_timestamps": [float(item.timestamp_sec) for item in group],
            "detection_metrics": detection_metrics,
            "detection_bbox_widths": [float(item.detection.bbox[2]) for item in group],
            "detection_bboxes": [tuple(float(v) for v in item.detection.bbox) for item in group],
        })

    return {
        "sampled_frames": len(sampled),
        "faces_detected": len(embedded),
        "duration_sec": round(duration, 3),
        "step_sec": round(step_sec, 3),
        "people": people,
    }


def _load_store_state(db: Any, current_video_id: str) -> tuple[list[dict[str, Any]], dict[str, list[np.ndarray]], list[dict[str, Any]]]:
    people_rows = (
        db.table("presenter_people")
        .select("id, label, thumbnail, exemplar_count, video_count, first_seen_at, last_seen_at, deleted_at")
        .is_("deleted_at", "null")
        .execute()
        .data
        or []
    )
    app_rows = (
        db.table("presenter_appearances")
        .select("person_id, video_id, job_id, embedding, created_at")
        .order("created_at", desc=True)
        .execute()
        .data
        or []
    )
    exemplars: dict[str, list[np.ndarray]] = {}
    other_appearances: list[dict[str, Any]] = []
    for row in app_rows:
        if str(row.get("video_id") or "") == str(current_video_id):
            continue
        other_appearances.append(row)
        pid = str(row.get("person_id") or "")
        if not pid:
            continue
        bucket = exemplars.setdefault(pid, [])
        if len(bucket) < MAX_EXEMPLARS_PER_PERSON:
            vec = _parse_embedding(row.get("embedding"))
            if vec is not None:
                bucket.append(vec)
    return people_rows, exemplars, other_appearances


def _lookup_video_filenames(db: Any, video_ids: list[str]) -> dict[str, str]:
    if not video_ids:
        return {}
    try:
        rows = (
            db.table("videos")
            .select("id, filename")
            .in_("id", video_ids)
            .execute()
            .data
            or []
        )
        return {str(r["id"]): str(r.get("filename") or r["id"]) for r in rows if r.get("id")}
    except Exception:
        return {}


def _next_person_label(people_rows: list[dict[str, Any]]) -> str:
    highest = 0
    for row in people_rows:
        label = str(row.get("label") or "")
        if label.startswith("Person "):
            try:
                highest = max(highest, int(label.split(" ", 1)[1]))
            except ValueError:
                pass
    return f"Person {highest + 1}"


def analyze_presenters(
    video_path: str | Path,
    *,
    video_id: str,
    job_id: str,
    db: Any = None,
    detector: FaceDetector | None = None,
    embedder: FaceEmbedder | None = None,
    model_dir: str | Path | None = None,
    frames_override: list[tuple[int, float, np.ndarray]] | None = None,
    duration_override: float | None = None,
    step_sec_override: float | None = None,
) -> dict[str, Any]:
    started = time.perf_counter()
    if not presenter_enabled():
        return {
            "status": "disabled",
            "presenters": [],
            "models": {"detector": YUNET_MODEL.filename, "embedder": SFACE_MODEL.filename},
            "sampled_frames": 0,
            "faces_detected": 0,
            "seconds": round(time.perf_counter() - started, 3),
            "warning": None,
        }

    try:
        clip_info = detect_and_group_clip(
            video_path,
            detector=detector,
            embedder=embedder,
            model_dir=model_dir,
            frames_override=frames_override,
            duration_override=duration_override,
            step_sec_override=step_sec_override,
        )
        groups = clip_info["people"]
        if not groups:
            return {
                "status": "measured",
                "presenters": [],
                "models": {"detector": YUNET_MODEL.filename, "embedder": SFACE_MODEL.filename},
                "sampled_frames": clip_info["sampled_frames"],
                "faces_detected": 0,
                "seconds": round(time.perf_counter() - started, 3),
                "warning": None,
            }

        if db is None:
            from db.client import get_db
            db = get_db()

        match_threshold = _env_float(PRESENTER_MATCH_THRESHOLD_ENV, DEFAULT_MATCH_THRESHOLD)
        recent_window = _env_int(PRESENTER_RECENT_WINDOW_ENV, DEFAULT_RECENT_WINDOW, minimum=1)
        repeat_min = _env_int(PRESENTER_REPEAT_MIN_ENV, DEFAULT_REPEAT_MIN, minimum=1)

        # Idempotency: remove prior appearances for this video_id and any person
        # rows that only existed for this video_id before matching.
        prior_for_video = (
            db.table("presenter_appearances")
            .select("person_id")
            .eq("video_id", str(video_id))
            .execute()
            .data
            or []
        )
        prior_person_ids = {str(r.get("person_id") or "") for r in prior_for_video if r.get("person_id")}
        if prior_person_ids:
            db.table("presenter_appearances").delete().eq("video_id", str(video_id)).execute()

        people_rows, exemplars, other_appearances = _load_store_state(db, str(video_id))
        if prior_person_ids:
            other_person_ids = {str(r.get("person_id") or "") for r in other_appearances if r.get("person_id")}
            orphaned_ids = prior_person_ids - other_person_ids
            for orphan_id in orphaned_ids:
                db.table("presenter_people").delete().eq("id", orphan_id).execute()
            if orphaned_ids:
                people_rows = [p for p in people_rows if str(p.get("id") or "") not in orphaned_ids]

        recent_videos_ordered: list[tuple[str, str]] = []
        seen_vids: set[str] = set()
        video_people_map: dict[str, set[str]] = {}
        for row in other_appearances:
            vid = str(row.get("video_id") or "")
            pid = str(row.get("person_id") or "")
            if not vid or not pid:
                continue
            video_people_map.setdefault(vid, set()).add(pid)
            if vid not in seen_vids:
                seen_vids.add(vid)
                recent_videos_ordered.append((vid, _format_date(row.get("created_at"))))

        window_videos = recent_videos_ordered[:recent_window]
        filename_map = _lookup_video_filenames(db, [vid for vid, _d in window_videos])

        now_iso = datetime.now(timezone.utc).isoformat()
        results: list[dict[str, Any]] = []
        matched_ids_this_video: set[str] = set()

        for group in groups:
            if not group["is_presenter"]:
                results.append({
                    "person_id": None,
                    "thumbnail": group["thumbnail"],
                    "seconds_on_screen": group["seconds_on_screen"],
                    "share_of_video": group["share_of_video"],
                    "is_presenter": False,
                    "matched": False,
                    "similarity": None,
                    "near_match": None,
                    "recent_count": 0,
                    "recent_window": len(window_videos),
                    "in_a_row": 0,
                    "earlier_videos": [],
                    "message": None,
                    "detail": None,
                    "first_seen": False,
                })
                continue

            best_pid: str | None = None
            best_sim: float | None = None
            if group["detections"] >= MIN_DETECTIONS_FOR_MATCH:
                for pid, vecs in exemplars.items():
                    if pid in matched_ids_this_video or not vecs:
                        continue
                    sim = max(cosine_similarity(group["embedding"], v) for v in vecs)
                    if best_sim is None or sim > best_sim:
                        best_sim = sim
                        best_pid = pid

            matched = best_pid is not None and best_sim is not None and best_sim >= match_threshold
            near_match: dict[str, Any] | None = None
            if matched:
                person_id = best_pid
                matched_ids_this_video.add(person_id)
                existing_person = next((p for p in people_rows if str(p.get("id")) == person_id), {})
                other_vids_for_person = {
                    str(r.get("video_id") or "")
                    for r in other_appearances
                    if str(r.get("person_id") or "") == person_id and r.get("video_id")
                }
                new_ex = min(MAX_EXEMPLARS_PER_PERSON, len(exemplars.get(person_id, [])) + 1)
                new_vc = len(other_vids_for_person) + 1
                update_fields: dict[str, Any] = {
                    "exemplar_count": new_ex,
                    "video_count": new_vc,
                    "last_seen_at": now_iso,
                }
                if not existing_person.get("thumbnail") and group["thumbnail"]:
                    update_fields["thumbnail"] = group["thumbnail"]
                db.table("presenter_people").update(update_fields).eq("id", person_id).execute()
                person_thumb = existing_person.get("thumbnail") or group["thumbnail"]
            else:
                if best_pid is not None and best_sim is not None and best_sim >= (match_threshold - AMBIGUOUS_MARGIN):
                    near_match = {"person_id": best_pid, "similarity": round(best_sim, 4)}
                person_id = str(uuid.uuid4())
                label = _next_person_label(people_rows)
                new_row = {
                    "id": person_id,
                    "label": label,
                    "thumbnail": group["thumbnail"],
                    "exemplar_count": 1,
                    "video_count": 1,
                    "first_seen_at": now_iso,
                    "last_seen_at": now_iso,
                    "created_at": now_iso,
                }
                db.table("presenter_people").insert(new_row).execute()
                people_rows.append(new_row)
                matched_ids_this_video.add(person_id)
                person_thumb = group["thumbnail"]

            app_row = {
                "id": str(uuid.uuid4()),
                "person_id": person_id,
                "video_id": str(video_id),
                "job_id": str(job_id),
                "embedding": _embedding_literal(group["embedding"]),
                "seconds_on_screen": group["seconds_on_screen"],
                "share_of_video": group["share_of_video"],
                "similarity": round(best_sim, 4) if best_sim is not None else None,
                "created_at": now_iso,
            }
            db.table("presenter_appearances").upsert(app_row, on_conflict="person_id,video_id").execute()

            earlier_videos: list[dict[str, Any]] = []
            for vid, dt in window_videos:
                if person_id in video_people_map.get(vid, set()):
                    earlier_videos.append({
                        "video_id": vid,
                        "filename": filename_map.get(vid, vid),
                        "date": dt,
                    })
            recent_count = len(earlier_videos)
            window_size = len(window_videos)
            in_a_row = 0
            for vid, _dt in window_videos:
                if person_id in video_people_map.get(vid, set()):
                    in_a_row += 1
                else:
                    break

            first_seen = not matched
            message = REPEAT_MESSAGE if (matched and recent_count >= repeat_min) else None
            detail = (
                _build_repeat_detail(recent_count, window_size, in_a_row, earlier_videos)
                if message
                else None
            )
            results.append({
                "person_id": person_id,
                "thumbnail": person_thumb,
                "seconds_on_screen": group["seconds_on_screen"],
                "share_of_video": group["share_of_video"],
                "is_presenter": True,
                "matched": matched,
                "similarity": round(best_sim, 4) if best_sim is not None else None,
                "near_match": near_match,
                "recent_count": recent_count,
                "recent_window": window_size,
                "in_a_row": in_a_row,
                "earlier_videos": earlier_videos,
                "message": message,
                "detail": detail,
                "first_seen": first_seen,
            })

        return {
            "status": "measured",
            "presenters": results,
            "models": {"detector": YUNET_MODEL.filename, "embedder": SFACE_MODEL.filename},
            "sampled_frames": clip_info["sampled_frames"],
            "faces_detected": clip_info["faces_detected"],
            "seconds": round(time.perf_counter() - started, 3),
            "warning": None,
        }
    except Exception as exc:  # noqa: BLE001 - non-invalidating warning only
        logger.warning("Presenter tracking failed: %s: %s", type(exc).__name__, exc)
        return {
            "status": "failed",
            "presenters": [],
            "models": {"detector": YUNET_MODEL.filename, "embedder": SFACE_MODEL.filename},
            "sampled_frames": 0,
            "faces_detected": 0,
            "seconds": round(time.perf_counter() - started, 3),
            "warning": {
                "agent": "presenter",
                "stage": "presenter",
                "warning_type": FAILURE_WARNING,
                "message": f"Presenter tracking could not run: {type(exc).__name__}: {exc}",
                "timestamp": datetime.now(timezone.utc).isoformat(),
            },
        }
