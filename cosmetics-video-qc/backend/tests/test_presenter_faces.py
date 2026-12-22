from __future__ import annotations

from dataclasses import dataclass
from typing import Any

import numpy as np

from intelligence import presenter_faces as pf


def _unit_vec(seed: int, dim: int = 128) -> np.ndarray:
    rng = np.random.default_rng(seed)
    vec = rng.standard_normal(dim).astype(np.float32)
    return pf.l2_normalise(vec)


def _vec_with_cosine(base: np.ndarray, target_cos: float, seed: int = 999) -> np.ndarray:
    base = pf.l2_normalise(base)
    orth = _unit_vec(seed, dim=base.size)
    orth = orth - float(np.dot(orth, base)) * base
    orth = pf.l2_normalise(orth)
    sin_part = float(np.sqrt(max(0.0, 1.0 - target_cos * target_cos)))
    return pf.l2_normalise(target_cos * base + sin_part * orth)


def _plausible_face(
    tag_id: int,
    *,
    width: float = 140.0,
    score: float = 0.92,
    x: float | None = None,
) -> pf.FaceDetection:
    x_pos = float(x) if x is not None else (100.0 + tag_id * 10.0)
    y = 100.0
    h = width * 1.2
    re = (x_pos + width * 0.30, y + h * 0.35)
    le = (x_pos + width * 0.70, y + h * 0.35)
    nose = (x_pos + width * 0.50, y + h * 0.55)
    rm = (x_pos + width * 0.35, y + h * 0.75)
    lm = (x_pos + width * 0.65, y + h * 0.75)
    return pf.FaceDetection(
        bbox=(x_pos, y, width, h),
        score=score,
        landmarks=(re, le, nose, rm, lm),
        raw_row=np.array([tag_id], dtype=np.float32),
    )


class _FakeDetector:
    def __init__(self, per_frame: dict[int, list[pf.FaceDetection]]):
        self._per_frame = per_frame

    def detect(self, frame_bgr: np.ndarray) -> list[pf.FaceDetection]:
        frame_id = int(frame_bgr[0, 0, 0])
        return list(self._per_frame.get(frame_id, []))


class _FakeEmbedder:
    def __init__(self, tag_to_vec: dict[int, np.ndarray]):
        self._tag_to_vec = tag_to_vec

    def embed(self, frame_bgr: np.ndarray, detection: pf.FaceDetection) -> np.ndarray:
        tag = int(detection.raw_row[0]) if detection.raw_row is not None else 0
        return self._tag_to_vec[tag].copy()


def _make_frames(count: int) -> list[tuple[int, float, np.ndarray]]:
    frames: list[tuple[int, float, np.ndarray]] = []
    for i in range(count):
        img = np.zeros((320, 320, 3), dtype=np.uint8)
        img[0, 0, 0] = i % 255
        img[100:260, 100:240, :] = (80, 120, 160)
        frames.append((i, float(i), img))
    return frames


@dataclass
class _FakeResult:
    data: list[dict[str, Any]]


class _FakeQuery:
    def __init__(self, store: dict[str, list[dict[str, Any]]], table: str):
        self._store = store
        self._table = table
        self._op = "select"
        self._filters: list[tuple[str, str, Any]] = []
        self._order_col: str | None = None
        self._order_desc = False
        self._payload: dict[str, Any] | None = None
        self._on_conflict: str | None = None

    def select(self, _cols: str) -> _FakeQuery:
        self._op = "select"
        return self

    def insert(self, payload: dict[str, Any]) -> _FakeQuery:
        self._op = "insert"
        self._payload = dict(payload)
        return self

    def upsert(self, payload: dict[str, Any], *, on_conflict: str | None = None) -> _FakeQuery:
        self._op = "upsert"
        self._payload = dict(payload)
        self._on_conflict = on_conflict
        return self

    def update(self, payload: dict[str, Any]) -> _FakeQuery:
        self._op = "update"
        self._payload = dict(payload)
        return self

    def delete(self) -> _FakeQuery:
        self._op = "delete"
        return self

    def eq(self, col: str, val: Any) -> _FakeQuery:
        self._filters.append(("eq", col, val))
        return self

    def is_(self, col: str, val: Any) -> _FakeQuery:
        self._filters.append(("is", col, val))
        return self

    def in_(self, col: str, vals: list[Any]) -> _FakeQuery:
        self._filters.append(("in", col, list(vals)))
        return self

    def order(self, col: str, *, desc: bool = False) -> _FakeQuery:
        self._order_col = col
        self._order_desc = desc
        return self

    def _matches(self, row: dict[str, Any]) -> bool:
        for op, col, val in self._filters:
            if op == "eq" and str(row.get(col)) != str(val):
                return False
            if op == "is" and val == "null" and row.get(col) is not None:
                return False
            if op == "in" and str(row.get(col)) not in {str(v) for v in val}:
                return False
        return True

    def execute(self) -> _FakeResult:
        rows = self._store.setdefault(self._table, [])
        if self._op == "select":
            matched = [dict(r) for r in rows if self._matches(r)]
            if self._order_col:
                indexed = list(enumerate(matched))
                indexed.sort(
                    key=lambda pair: (str(pair[1].get(self._order_col) or ""), pair[0]),
                    reverse=self._order_desc,
                )
                matched = [pair[1] for pair in indexed]
            return _FakeResult(matched)
        if self._op == "insert":
            rows.append(dict(self._payload or {}))
            return _FakeResult([dict(self._payload or {})])
        if self._op == "upsert":
            payload = dict(self._payload or {})
            keys = [k.strip() for k in (self._on_conflict or "").split(",") if k.strip()]
            replaced = False
            if keys:
                for idx, r in enumerate(rows):
                    if all(str(r.get(k)) == str(payload.get(k)) for k in keys):
                        rows[idx] = payload
                        replaced = True
                        break
            if not replaced:
                rows.append(payload)
            return _FakeResult([payload])
        if self._op == "update":
            updated = []
            for r in rows:
                if self._matches(r):
                    r.update(self._payload or {})
                    updated.append(dict(r))
            return _FakeResult(updated)
        if self._op == "delete":
            kept = [r for r in rows if not self._matches(r)]
            removed = [r for r in rows if self._matches(r)]
            self._store[self._table] = kept
            return _FakeResult(removed)
        return _FakeResult([])


class _FakeDB:
    def __init__(self, videos: dict[str, str] | None = None):
        self.store: dict[str, list[dict[str, Any]]] = {
            "presenter_people": [],
            "presenter_appearances": [],
            "videos": [{"id": vid, "filename": fn} for vid, fn in (videos or {}).items()],
        }

    def table(self, name: str) -> _FakeQuery:
        return _FakeQuery(self.store, name)


def _run_clip(
    db: _FakeDB,
    video_id: str,
    tag_to_vec: dict[int, np.ndarray],
    per_frame: dict[int, list[pf.FaceDetection]],
    *,
    num_frames: int = 10,
) -> dict[str, Any]:
    return pf.analyze_presenters(
        f"{video_id}.mp4",
        video_id=video_id,
        job_id=f"job-{video_id}",
        db=db,
        detector=_FakeDetector(per_frame),
        embedder=_FakeEmbedder(tag_to_vec),
        frames_override=_make_frames(num_frames),
        duration_override=float(num_frames),
        step_sec_override=1.0,
    )


def test_five_video_natali_anjali_scenario():
    natali = _unit_vec(1)
    anjali = _unit_vec(2)
    db = _FakeDB({
        "v1": "v1_natali.mp4",
        "v2": "v2_anjali.mp4",
        "v3": "v3_natali.mp4",
        "v4": "v4_natali.mp4",
        "v5": "v5_natali.mp4",
    })

    def frames_for(tag: int) -> dict[int, list[pf.FaceDetection]]:
        return {i: [_plausible_face(tag)] for i in range(6)}

    r1 = _run_clip(db, "v1", {1: natali}, frames_for(1))
    p1 = r1["presenters"][0]
    assert p1["first_seen"] is True
    assert p1["message"] is None
    assert p1["recent_count"] == 0
    assert p1["recent_window"] == 0
    assert p1["in_a_row"] == 0

    r2 = _run_clip(db, "v2", {2: anjali}, frames_for(2))
    p2 = r2["presenters"][0]
    assert p2["first_seen"] is True
    assert p2["message"] is None
    assert p2["person_id"] != p1["person_id"]

    r3 = _run_clip(db, "v3", {1: _vec_with_cosine(natali, 0.72, 10)}, frames_for(1))
    p3 = r3["presenters"][0]
    assert p3["matched"] is True
    assert p3["person_id"] == p1["person_id"]
    assert p3["message"] == pf.REPEAT_MESSAGE
    assert p3["recent_count"] == 1
    assert p3["recent_window"] == 2
    assert p3["in_a_row"] == 0
    assert "in a row" not in (p3["detail"] or "")
    assert "In 1 of your previous 2 videos" in (p3["detail"] or "")

    r4 = _run_clip(db, "v4", {1: _vec_with_cosine(natali, 0.75, 11)}, frames_for(1))
    p4 = r4["presenters"][0]
    assert p4["message"] == pf.REPEAT_MESSAGE
    assert p4["recent_count"] == 2
    assert p4["recent_window"] == 3
    assert p4["in_a_row"] == 1
    assert "including the previous one" in (p4["detail"] or "")

    r5 = _run_clip(db, "v5", {1: _vec_with_cosine(natali, 0.78, 12)}, frames_for(1))
    p5 = r5["presenters"][0]
    assert p5["message"] == pf.REPEAT_MESSAGE
    assert p5["recent_count"] == 3
    assert p5["recent_window"] == 4
    assert p5["in_a_row"] == 2
    assert "the previous 2 in a row" in (p5["detail"] or "")


def test_hands_only_video_has_no_presenters():
    db = _FakeDB({"v_hands": "hands.mp4"})
    res = _run_clip(db, "v_hands", {}, {})
    assert res["status"] == "measured"
    assert res["presenters"] == []
    assert res["warning"] is None
    assert db.store["presenter_people"] == []


def test_cameo_below_seconds_or_share_produces_no_message():
    natali = _unit_vec(1)
    db = _FakeDB({"v1": "v1.mp4", "v2": "v2.mp4", "v3": "v3.mp4"})
    _run_clip(db, "v1", {1: natali}, {i: [_plausible_face(1)] for i in range(6)}, num_frames=10)

    # 2 seconds (< 3s) -> cameo
    r_short = _run_clip(db, "v2", {1: natali}, {0: [_plausible_face(1)], 1: [_plausible_face(1)]}, num_frames=10)
    assert len(r_short["presenters"]) == 1
    assert r_short["presenters"][0]["is_presenter"] is False
    assert r_short["presenters"][0]["message"] is None

    # 3 seconds out of 30s (10% < 15%) -> cameo
    r_low_share = _run_clip(db, "v3", {1: natali}, {0: [_plausible_face(1)], 1: [_plausible_face(1)], 2: [_plausible_face(1)]}, num_frames=30)
    assert len(r_low_share["presenters"]) == 1
    assert r_low_share["presenters"][0]["is_presenter"] is False
    assert r_low_share["presenters"][0]["message"] is None


def test_two_presenters_in_one_video_handled_separately():
    natali = _unit_vec(1)
    anjali = _unit_vec(2)
    db = _FakeDB({"v1": "v1.mp4", "v2": "v2.mp4"})
    _run_clip(db, "v1", {1: natali}, {i: [_plausible_face(1)] for i in range(6)})

    per_frame = {i: [_plausible_face(1, x=10.0), _plausible_face(2, x=170.0)] for i in range(5)}
    r2 = _run_clip(db, "v2", {1: natali, 2: anjali}, per_frame)
    presenters = [p for p in r2["presenters"] if p["is_presenter"]]
    assert len(presenters) == 2
    matched_list = [p for p in presenters if p["matched"]]
    new_list = [p for p in presenters if p["first_seen"]]
    assert len(matched_list) == 1
    assert matched_list[0]["message"] == pf.REPEAT_MESSAGE
    assert len(new_list) == 1
    assert new_list[0]["message"] is None


def test_threshold_near_match_and_min_detections():
    base = _unit_vec(42)
    db = _FakeDB({"v1": "v1.mp4", "v_above": "a.mp4", "v_near": "n.mp4", "v_below": "b.mp4", "v_two_det": "t.mp4"})
    _run_clip(db, "v1", {1: base}, {i: [_plausible_face(1)] for i in range(5)})

    # Above threshold (0.60 >= 0.53) -> match
    r_above = _run_clip(db, "v_above", {1: _vec_with_cosine(base, 0.60, 101)}, {i: [_plausible_face(1)] for i in range(5)})
    assert r_above["presenters"][0]["matched"] is True

    # Near-match (0.515 is within 0.03 below 0.53) -> treated as NEW person, near_match recorded
    r_near = _run_clip(db, "v_near", {1: _vec_with_cosine(base, 0.515, 102)}, {i: [_plausible_face(1)] for i in range(5)})
    p_near = r_near["presenters"][0]
    assert p_near["matched"] is False
    assert p_near["first_seen"] is True
    assert p_near["message"] is None
    assert p_near["near_match"] is not None
    assert 0.50 <= p_near["near_match"]["similarity"] < 0.53

    # Well below threshold (0.10) -> new person, no near_match
    r_below = _run_clip(db, "v_below", {1: _vec_with_cosine(base, 0.10, 103)}, {i: [_plausible_face(1)] for i in range(5)})
    assert r_below["presenters"][0]["matched"] is False
    assert r_below["presenters"][0]["near_match"] is None

    # Fewer than 3 detections (2 frames at 2s step = 4s >= 3s and 40% >= 15%, but only 2 detections) -> never matches
    r_two = pf.analyze_presenters(
        "t.mp4",
        video_id="v_two_det",
        job_id="job-two",
        db=db,
        detector=_FakeDetector({0: [_plausible_face(1)], 1: [_plausible_face(1)]}),
        embedder=_FakeEmbedder({1: base}),
        frames_override=_make_frames(5),
        duration_override=10.0,
        step_sec_override=2.0,
    )
    assert r_two["presenters"][0]["is_presenter"] is True
    assert r_two["presenters"][0]["matched"] is False


def test_rerun_same_video_is_idempotent_and_never_repeats_itself():
    natali = _unit_vec(7)
    db = _FakeDB({"v1": "v1.mp4"})
    r1 = _run_clip(db, "v1", {1: natali}, {i: [_plausible_face(1)] for i in range(5)})
    r2 = _run_clip(db, "v1", {1: natali}, {i: [_plausible_face(1)] for i in range(5)})
    assert r1["presenters"][0]["message"] is None
    assert r2["presenters"][0]["message"] is None
    assert r2["presenters"][0]["recent_count"] == 0
    assert len(db.store["presenter_appearances"]) == 1
    assert len(db.store["presenter_people"]) == 1


def test_window_of_five_drops_older_videos():
    natali = _unit_vec(1)
    others = [_unit_vec(10 + i) for i in range(5)]
    db = _FakeDB({f"v{i}": f"v{i}.mp4" for i in range(7)})

    _run_clip(db, "v0", {1: natali}, {i: [_plausible_face(1)] for i in range(5)})
    for idx, vec in enumerate(others, start=1):
        _run_clip(db, f"v{idx}", {1: vec}, {i: [_plausible_face(1)] for i in range(5)})

    # Now 5 other videos sit between v0 and v6 -> v0 is outside the window of 5
    r6 = _run_clip(db, "v6", {1: natali}, {i: [_plausible_face(1)] for i in range(5)})
    p6 = r6["presenters"][0]
    assert p6["matched"] is True
    assert p6["recent_window"] == 5
    assert p6["recent_count"] == 0
    assert p6["message"] is None


def test_landmark_plausibility_rejects_profiles_and_small_faces():
    good = _plausible_face(1, width=120.0, score=0.9)
    assert pf.landmarks_are_plausible(good) is True

    too_small = _plausible_face(1, width=60.0, score=0.9)
    assert pf.landmarks_are_plausible(too_small) is False

    low_score = _plausible_face(1, width=120.0, score=0.5)
    assert pf.landmarks_are_plausible(low_score) is False

    # Strong profile: nose well outside the eyes
    profile = pf.FaceDetection(
        bbox=(100.0, 100.0, 140.0, 160.0),
        score=0.95,
        landmarks=((150.0, 150.0), (185.0, 150.0), (230.0, 175.0), (160.0, 210.0), (190.0, 210.0)),
    )
    assert pf.landmarks_are_plausible(profile) is False


def test_failure_paths_return_non_invalidating_warning(tmp_path):
    # Missing models in empty directory
    res_missing = pf.analyze_presenters(
        tmp_path / "missing.mp4",
        video_id="v_fail_models",
        job_id="job-1",
        model_dir=tmp_path,
    )
    assert res_missing["status"] == "failed"
    assert res_missing["warning"]["warning_type"] == pf.FAILURE_WARNING
    assert res_missing["warning"]["stage"] == "presenter"

    # DB error (e.g. missing tables before migration)
    class _BrokenDB:
        def table(self, _name: str):
            raise RuntimeError("relation presenter_appearances does not exist")

    res_db = pf.analyze_presenters(
        "clip.mp4",
        video_id="v_fail_db",
        job_id="job-2",
        db=_BrokenDB(),
        detector=_FakeDetector({i: [_plausible_face(1)] for i in range(5)}),
        embedder=_FakeEmbedder({1: _unit_vec(1)}),
        frames_override=_make_frames(5),
        duration_override=5.0,
        step_sec_override=1.0,
    )
    assert res_db["status"] == "failed"
    assert res_db["warning"]["warning_type"] == pf.FAILURE_WARNING
    assert "presenter_appearances" in res_db["warning"]["message"]


def test_prediction_stays_neutral_when_presenter_feeds_prediction_is_false(monkeypatch):
    from intelligence.presenter import PresenterRegistry, no_presenter_signature
    from intelligence.similarity import NoveltyScoreResult
    from prediction.scorer import PerformancePredictor

    monkeypatch.setenv("PRESENTER_FEEDS_PREDICTION", "false")
    assert pf.presenter_feeds_prediction() is False

    sig = PresenterRegistry.match_or_register_presenter(keyframes=[{"path": "f.jpg"}], idempotency_key=None)
    neutral = no_presenter_signature()
    assert sig == neutral

    novelty = NoveltyScoreResult(novelty_score=88.0, repetition_risk="LOW")
    pool = [12000, 15000, 18000, 21000, 25000, 30000]
    f_actual = PerformancePredictor.predict_performance(
        platform="tiktok",
        own_post_views=list(pool),
        competitor_post_views=[],
        novelty_result=novelty,
        presenter_signature=sig,
        timing_score=1.0,
        calibration_factor=1.0,
        qc_passed=True,
        product_category="skincare",
    )
    f_neutral = PerformancePredictor.predict_performance(
        platform="tiktok",
        own_post_views=list(pool),
        competitor_post_views=[],
        novelty_result=novelty,
        presenter_signature=neutral,
        timing_score=1.0,
        calibration_factor=1.0,
        qc_passed=True,
        product_category="skincare",
    )
    assert f_actual == f_neutral


def test_orchestrator_wires_presenter_stage_and_failure_is_non_invalidating(monkeypatch, tmp_path):
    from export.export_pdf import DEGRADED_STAGES
    from worker import orchestrator as orch

    assert "presenter" not in DEGRADED_STAGES

    video_file = tmp_path / "clip.mp4"
    video_file.write_bytes(b"fake")

    events: list[str] = []

    def fake_analyze_presenters(video_path, *, video_id, job_id, db=None, **_kwargs):
        events.append("presenter_ran")
        return {
            "status": "failed",
            "presenters": [],
            "sampled_frames": 0,
            "faces_detected": 0,
            "seconds": 0.01,
            "warning": {
                "agent": "presenter",
                "stage": "presenter",
                "warning_type": "presenter_failure",
                "message": "Presenter tracking could not run: models missing",
                "timestamp": "2026-12-06T00:00:00+00:00",
            },
        }

    monkeypatch.setattr(orch, "analyze_presenters", fake_analyze_presenters)
    monkeypatch.setattr(orch, "presenter_enabled", lambda: True)

    task = orch._PresenterStageTask(str(video_file), video_id="v1", job_id="j1")
    task.start()
    task.join()
    assert events == ["presenter_ran"]
    assert task.result is not None
    assert task.result["status"] == "failed"
    assert task.result["warning"]["warning_type"] == "presenter_failure"


def test_landmark_validity_gate_accepts_faces_and_rejects_hand_like_geometry():
    good = _plausible_face(1, width=140.0, score=0.92)
    assert pf.landmarks_are_plausible(good) is True

    # Collinear 5 points (all on y=150 -> eye_to_mouth_dy == 0)
    collinear = pf.FaceDetection(
        bbox=(100.0, 100.0, 140.0, 168.0),
        score=0.93,
        landmarks=((130.0, 150.0), (190.0, 150.0), (160.0, 150.0), (140.0, 150.0), (180.0, 150.0)),
    )
    assert pf.landmarks_are_plausible(collinear) is False

    # Steep eye roll (> 35 deg, hand/wrist tilted)
    tilted = pf.FaceDetection(
        bbox=(100.0, 100.0, 140.0, 168.0),
        score=0.93,
        landmarks=((135.0, 130.0), (185.0, 185.0), (160.0, 195.0), (145.0, 225.0), (180.0, 225.0)),
    )
    assert pf.landmarks_are_plausible(tilted) is False

    # Nose above the eye line (nose_vert_ratio < 0.25)
    nose_above = pf.FaceDetection(
        bbox=(100.0, 100.0, 140.0, 168.0),
        score=0.93,
        landmarks=((140.0, 160.0), (200.0, 160.0), (170.0, 150.0), (148.0, 220.0), (192.0, 220.0)),
    )
    assert pf.landmarks_are_plausible(nose_above) is False

    # Implausibly narrow mouth (ratio 0.10 < 0.22)
    tiny_mouth = pf.FaceDetection(
        bbox=(100.0, 100.0, 140.0, 168.0),
        score=0.93,
        landmarks=((140.0, 158.0), (200.0, 158.0), (170.0, 192.0), (163.0, 220.0), (177.0, 220.0)),
    )
    assert pf.landmarks_are_plausible(tiny_mouth) is False


def test_four_second_non_face_track_produces_no_person():
    hand_vec = _unit_vec(77)
    db = _FakeDB({"v_hand4s": "hand4s.mp4"})
    # 4s track with collinear hand-like landmarks -> dropped before embedding
    collinear = pf.FaceDetection(
        bbox=(100.0, 100.0, 140.0, 168.0),
        score=0.91,
        landmarks=((130.0, 150.0), (190.0, 150.0), (160.0, 150.0), (140.0, 150.0), (180.0, 150.0)),
        raw_row=np.array([1], dtype=np.float32),
    )
    res_geom = _run_clip(db, "v_hand4s", {1: hand_vec}, {i: [collinear] for i in range(4)}, num_frames=10)
    assert res_geom["presenters"] == []
    assert db.store["presenter_people"] == []

    # 4s track with borderline YuNet score 0.78 (< TRACK_MIN_MEDIAN_SCORE 0.85) -> no person
    low_score = _plausible_face(1, width=140.0, score=0.78)
    res_score = _run_clip(db, "v_hand4s", {1: hand_vec}, {i: [low_score] for i in range(4)}, num_frames=10)
    assert res_score["presenters"] == []
    assert db.store["presenter_people"] == []


def test_long_thirty_percent_hand_like_track_never_becomes_presenter():
    hand_vec = _unit_vec(88)
    db = _FakeDB({"v_long_hand": "long_hand.mp4"})
    # 6s out of 20s (30% >= 15%, 6s >= 3s), but 4/6 fail landmark validity (valid_ratio = 33% < 80%)
    good_det = _plausible_face(1, width=140.0, score=0.90)
    bad_det = pf.FaceDetection(
        bbox=good_det.bbox,
        score=0.90,
        landmarks=((130.0, 150.0), (190.0, 150.0), (160.0, 150.0), (140.0, 150.0), (180.0, 150.0)),
        raw_row=np.array([1], dtype=np.float32),
    )
    per_frame = {0: [good_det], 1: [good_det], 2: [bad_det], 3: [bad_det], 4: [bad_det], 5: [bad_det]}
    res = _run_clip(db, "v_long_hand", {1: hand_vec}, per_frame, num_frames=20)
    assert res["presenters"] == []
    assert db.store["presenter_people"] == []

    # 6s out of 20s (30%) with low median score (0.76 < 0.85) -> never a presenter, no message
    low_det = _plausible_face(1, width=140.0, score=0.76)
    res_low = _run_clip(db, "v_long_hand", {1: hand_vec}, {i: [low_det] for i in range(6)}, num_frames=20)
    assert res_low["presenters"] == []
    assert db.store["presenter_people"] == []


def test_detect_and_group_clip_exposes_aligned_per_detection_data_and_bit_identical_embedding():
    base = _unit_vec(19)
    vecs = {i: _vec_with_cosine(base, 0.85, seed=200 + i) for i in range(5)}
    per_frame = {i: [_plausible_face(i, width=120.0 + i * 10.0, score=0.90 + i * 0.01)] for i in range(5)}
    res = pf.detect_and_group_clip(
        "aligned.mp4",
        detector=_FakeDetector(per_frame),
        embedder=_FakeEmbedder(vecs),
        frames_override=_make_frames(5),
        duration_override=5.0,
        step_sec_override=1.0,
    )
    assert len(res["people"]) == 1
    p = res["people"][0]
    assert len(p["detection_embeddings"]) == 5
    assert len(p["detection_scores"]) == 5
    assert len(p["detection_timestamps"]) == 5
    assert len(p["detection_metrics"]) == 5
    assert len(p["detection_bbox_widths"]) == 5
    assert p["detection_timestamps"] == [0.0, 1.0, 2.0, 3.0, 4.0]
    assert p["detection_bbox_widths"] == [120.0, 130.0, 140.0, 150.0, 160.0]
    items = [
        {"embedding": v, "score": s, "metrics": m, "bbox_width": w}
        for v, s, m, w in zip(
            p["detection_embeddings"],
            p["detection_scores"],
            p["detection_metrics"],
            p["detection_bbox_widths"],
        )
    ]
    expected = pf.build_track_embedding(items, "trimmed_mean")
    assert np.array_equal(p["embedding"], expected)


def test_build_track_embedding_default_top_k_frontality_trimmed_and_determinism(monkeypatch):
    monkeypatch.delenv("PRESENTER_EMBEDDING_METHOD", raising=False)
    assert pf.presenter_embedding_method() == "trimmed_mean"
    # Evaluation-only method is never activated in production env
    monkeypatch.setenv("PRESENTER_EMBEDDING_METHOD", "two_centroids")
    assert pf.presenter_embedding_method() == "trimmed_mean"

    # Frontality monotonicity in yaw, roll, pitch
    f_ideal = pf.detection_frontality({"nose_horiz_offset": 0.0, "eye_roll_deg": 0.0, "nose_vert_ratio": 0.59})
    f_yaw = pf.detection_frontality({"nose_horiz_offset": 0.30, "eye_roll_deg": 0.0, "nose_vert_ratio": 0.59})
    f_roll = pf.detection_frontality({"nose_horiz_offset": 0.0, "eye_roll_deg": 18.0, "nose_vert_ratio": 0.59})
    f_pitch = pf.detection_frontality({"nose_horiz_offset": 0.0, "eye_roll_deg": 0.0, "nose_vert_ratio": 0.75})
    assert f_ideal > f_yaw > 0.0
    assert f_ideal > f_roll > 0.0
    assert f_ideal > f_pitch > 0.0

    # top5_quality picks the 5 highest-quality items over low-quality noise
    v_good = _unit_vec(31)
    v_bad = _unit_vec(32)
    items = []
    for _ in range(5):
        items.append({
            "embedding": v_good,
            "score": 0.96,
            "metrics": {"nose_horiz_offset": 0.02, "eye_roll_deg": 1.0, "nose_vert_ratio": 0.59},
            "bbox_width": 240.0,
        })
    for _ in range(5):
        items.append({
            "embedding": v_bad,
            "score": 0.75,
            "metrics": {"nose_horiz_offset": 0.50, "eye_roll_deg": 28.0, "nose_vert_ratio": 0.80},
            "bbox_width": 90.0,
        })

    emb_default = pf.build_track_embedding(items)
    emb_trimmed = pf.build_track_embedding(items, "trimmed_mean")
    assert np.array_equal(emb_default, emb_trimmed)

    emb_top5 = pf.build_track_embedding(items, "top5_quality")
    assert pf.cosine_similarity(emb_top5, v_good) > 0.9999
    emb_top25 = pf.build_track_embedding(items, "top25pct_quality")
    assert pf.cosine_similarity(emb_top25, v_good) > 0.9999
    emb_top50 = pf.build_track_embedding(items, "top50pct_quality")
    assert pf.cosine_similarity(emb_top50, v_good) > 0.9999

    # trimmed_mean drops an injected outlier
    v_core = _unit_vec(41)
    v_out = _unit_vec(42)
    trim_items = [
        {"embedding": v_core, "score": 0.92, "metrics": None, "bbox_width": 160.0}
        for _ in range(7)
    ] + [{"embedding": v_out, "score": 0.92, "metrics": None, "bbox_width": 160.0}]
    emb_trim = pf.build_track_embedding(trim_items, "trimmed_mean")
    assert pf.cosine_similarity(emb_trim, v_core) > 0.9999

    # N < K falls back safely
    small_items = items[:2]
    for method in pf.PROD_EMBEDDING_METHODS:
        out = pf.build_track_embedding(small_items, method)
        assert out.shape == v_good.shape

    # two_centroids returns 2 deterministic vectors matching the two modes
    c_items = (
        [{"embedding": v_good, "score": 0.95, "metrics": None, "bbox_width": 200.0} for _ in range(4)]
        + [{"embedding": v_bad, "score": 0.95, "metrics": None, "bbox_width": 200.0} for _ in range(4)]
    )
    c_a = pf.build_track_embedding(c_items, "two_centroids")
    c_b = pf.build_track_embedding(c_items, "two_centroids")
    assert isinstance(c_a, list) and len(c_a) == 2
    assert all(np.array_equal(x, y) for x, y in zip(c_a, c_b))
    assert pf.embedding_pair_similarity(c_a, v_bad) > 0.9999


def test_calibrate_evaluate_method_pairs_zero_error_gap_and_edge_cases():
    import importlib.util
    from pathlib import Path

    script_path = Path(__file__).resolve().parents[1] / "scripts" / "presenter_calibrate.py"
    spec = importlib.util.spec_from_file_location("presenter_calibrate", script_path)
    assert spec is not None and spec.loader is not None
    cal = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(cal)

    va = _unit_vec(51)
    vb = _unit_vec(52)
    va2 = _vec_with_cosine(va, 0.80, seed=53)
    vb2 = _vec_with_cosine(vb, 0.85, seed=54)

    def _entry(stem: str, pidx: int, vec: np.ndarray) -> dict[str, Any]:
        return {
            "id": f"{stem}#{pidx}",
            "file": f"{stem}.mp4",
            "person_index": pidx,
            "vec": vec,
            "items": [{"embedding": vec, "score": 0.95, "metrics": None, "bbox_width": 200.0}],
        }

    entries = [
        _entry("clip01", 0, va),
        _entry("clip01", 1, vb),  # same-clip different identity -> extra negative
        _entry("clip02", 0, va2),
        _entry("clip03", 0, vb2),
    ]
    labels = {
        ("clip01.mp4", 0): "A",
        ("clip01.mp4", 1): "B",
        ("clip02.mp4", 0): "A",
        ("clip03.mp4", 0): "B",
    }

    res = cal.evaluate_method_pairs(entries, labels, method="mean_all")
    # 2 cross-clip positives (clip01#0-clip02#0, clip01#1-clip03#0)
    # 4 negatives: clip01#0-clip01#1 (same-clip!), clip01#0-clip03#0, clip01#1-clip02#0, clip02#0-clip03#0
    assert res["same_pairs"] == 2
    assert res["diff_pairs"] == 4
    assert res["gap"] is not None and res["gap"] > 0.3
    assert res["zero_error_range"] is not None
    lo, hi, mid = res["zero_error_range"]
    assert abs(lo - res["highest_diff"]) < 1e-6
    assert abs(hi - res["lowest_same"]) < 1e-6
    assert abs(mid - 0.5 * (lo + hi)) < 1e-6

    # Same-clip same-identity must NOT be counted as a positive pair
    same_clip_entries = [_entry("clip99", 0, va), _entry("clip99", 1, va2)]
    same_clip_labels = {("clip99.mp4", 0): "A", ("clip99.mp4", 1): "A"}
    res_same_clip = cal.evaluate_method_pairs(same_clip_entries, same_clip_labels, method="mean_all")
    assert res_same_clip["same_pairs"] == 0
    assert res_same_clip["diff_pairs"] == 0

    # No-labels case
    res_empty = cal.evaluate_method_pairs(entries, {}, method="mean_all")
    assert res_empty["labelled_count"] == 0
    assert res_empty["gap"] is None
    assert res_empty["zero_error_range"] is None

    # Single-identity case (only positive pairs, no negative pairs)
    single_id_labels = {("clip01.mp4", 0): "A", ("clip02.mp4", 0): "A"}
    res_single = cal.evaluate_method_pairs(entries, single_id_labels, method="mean_all")
    assert res_single["same_pairs"] == 1
    assert res_single["diff_pairs"] == 0
    assert res_single["gap"] is None
    assert res_single["zero_error_range"] is None


def test_same_frame_faces_above_threshold_never_merge_and_bridge_cannot_chain():
    base_a = _unit_vec(71)
    # Person B has cosine 0.45 (> 0.363) to Person A, yet both appear in frames 0..3
    base_b = _vec_with_cosine(base_a, 0.45, seed=72)
    # Bridge detection in frame 4 has high cosine to both A (~0.85) and B (~0.85)
    bridge = pf.l2_normalise(base_a + base_b)
    assert pf.cosine_similarity(base_a, base_b) >= pf.SAME_VIDEO_COSINE_THRESHOLD
    assert pf.cosine_similarity(bridge, base_a) >= pf.SAME_VIDEO_COSINE_THRESHOLD
    assert pf.cosine_similarity(bridge, base_b) >= pf.SAME_VIDEO_COSINE_THRESHOLD

    per_frame = {
        0: [_plausible_face(1, x=10.0), _plausible_face(2, x=170.0)],
        1: [_plausible_face(1, x=10.0), _plausible_face(2, x=170.0)],
        2: [_plausible_face(1, x=10.0), _plausible_face(2, x=170.0)],
        3: [_plausible_face(1, x=10.0), _plausible_face(2, x=170.0)],
        4: [_plausible_face(3, x=10.0)],
    }
    vecs = {1: base_a, 2: base_b, 3: bridge}
    res1 = pf.detect_and_group_clip(
        "two_faces_bridge.mp4",
        detector=_FakeDetector(per_frame),
        embedder=_FakeEmbedder(vecs),
        frames_override=_make_frames(5),
        duration_override=5.0,
        step_sec_override=1.0,
    )
    res2 = pf.detect_and_group_clip(
        "two_faces_bridge.mp4",
        detector=_FakeDetector(per_frame),
        embedder=_FakeEmbedder(vecs),
        frames_override=_make_frames(5),
        duration_override=5.0,
        step_sec_override=1.0,
    )
    assert len(res1["people"]) == 2
    assert all(p["frames_with_multiple_detections"] == 0 for p in res1["people"])
    assert sorted(p["detections"] for p in res1["people"]) == [4, 5]
    # Deterministic output
    assert [p["detections"] for p in res1["people"]] == [p["detections"] for p in res2["people"]]
    assert all(np.array_equal(a["embedding"], b["embedding"]) for a, b in zip(res1["people"], res2["people"]))


def test_dedupe_frame_detections_keeps_highest_score_on_high_iou():
    low = _plausible_face(1, width=140.0, score=0.88, x=100.0)
    high = _plausible_face(2, width=140.0, score=0.96, x=106.0)
    separate = _plausible_face(3, width=140.0, score=0.91, x=260.0)
    assert pf._bbox_iou(low.bbox, high.bbox) >= pf.SAME_FRAME_DEDUPE_IOU
    assert pf._bbox_iou(high.bbox, separate.bbox) < pf.SAME_FRAME_DEDUPE_IOU

    kept = pf.dedupe_frame_detections([low, high, separate])
    assert len(kept) == 2
    assert kept[0].score == 0.96
    assert kept[1].score == 0.91


def test_defaults_are_trimmed_mean_and_053_and_env_overrides_win(monkeypatch):
    monkeypatch.delenv("PRESENTER_EMBEDDING_METHOD", raising=False)
    monkeypatch.delenv("PRESENTER_MATCH_THRESHOLD", raising=False)
    assert pf.DEFAULT_EMBEDDING_METHOD == "trimmed_mean"
    assert pf.DEFAULT_MATCH_THRESHOLD == 0.53
    assert pf.presenter_embedding_method() == "trimmed_mean"

    # Env override for embedding method wins
    monkeypatch.setenv("PRESENTER_EMBEDDING_METHOD", "mean_all")
    assert pf.presenter_embedding_method() == "mean_all"

    # Env override for match threshold wins (0.45 matches when threshold overridden to 0.40, not at 0.53)
    base = _unit_vec(91)
    db = _FakeDB({"v1": "v1.mp4", "v2": "v2.mp4"})
    _run_clip(db, "v1", {1: base}, {i: [_plausible_face(1)] for i in range(5)})

    monkeypatch.setenv("PRESENTER_MATCH_THRESHOLD", "0.40")
    r_override = _run_clip(db, "v2", {1: _vec_with_cosine(base, 0.45, 92)}, {i: [_plausible_face(1)] for i in range(5)})
    assert r_override["presenters"][0]["matched"] is True


def test_det_cross_summary_mst_connectivity_and_safe_window():
    import importlib.util
    from pathlib import Path

    script_path = Path(__file__).resolve().parents[1] / "scripts" / "presenter_calibrate.py"
    spec = importlib.util.spec_from_file_location("presenter_calibrate_det", script_path)
    assert spec is not None and spec.loader is not None
    cal = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(cal)

    va = _unit_vec(81)
    va2 = _vec_with_cosine(va, 0.80, seed=82)
    va3 = _vec_with_cosine(va2, 0.70, seed=83)
    # Chain A -> A2 (0.80) -> A3 (0.70): MST bottleneck is 0.70
    conn = cal._track_connectivity_threshold([va, va2, va3])
    assert abs(conn - 0.70) < 1e-3

    vb = _unit_vec(84)
    entries = [
        {
            "id": "c1#0",
            "file": "c1.mp4",
            "person_index": 0,
            "vec": va,
            "items": [{"embedding": v} for v in (va, va2, va3)],
        },
        {
            "id": "c2#0",
            "file": "c2.mp4",
            "person_index": 0,
            "vec": vb,
            "items": [{"embedding": vb}],
        },
    ]
    labels = {("c1.mp4", 0): "A", ("c2.mp4", 0): "B"}
    s = cal.det_cross_summary(entries, labels)
    assert len(s["top_diff_pairs"]) == 1
    assert abs(s["track_conn_min"] - 0.70) < 1e-3
    assert s["overall_max_diff"] < 0.363 < s["track_conn_min"]
    assert s["threshold_in_window"] is True


def test_presenter_join_timeout_default_env_override_and_invalid(monkeypatch):
    monkeypatch.delenv("PRESENTER_JOIN_TIMEOUT_SEC", raising=False)
    assert pf.presenter_join_timeout_sec() == 60

    monkeypatch.setenv("PRESENTER_JOIN_TIMEOUT_SEC", "15")
    assert pf.presenter_join_timeout_sec() == 15

    monkeypatch.setenv("PRESENTER_JOIN_TIMEOUT_SEC", "abc")
    assert pf.presenter_join_timeout_sec() == 60

    monkeypatch.setenv("PRESENTER_JOIN_TIMEOUT_SEC", "0")
    assert pf.presenter_join_timeout_sec() == 1


def test_presenter_task_join_with_timeout_does_not_delay_a_finished_thread(monkeypatch):
    import time
    from worker import orchestrator as orch

    monkeypatch.setattr(
        orch,
        "analyze_presenters",
        lambda *_a, **_kw: {"status": "ok", "presenters": []},
    )
    task = orch._PresenterStageTask("clip.mp4", video_id="v1", job_id="j1").start()
    time.sleep(0.2)
    t0 = time.perf_counter()
    task.join(60)
    elapsed = time.perf_counter() - t0
    assert elapsed < 1.0
    assert task.timed_out is False
    assert task.result == {"status": "ok", "presenters": []}


def test_presenter_task_join_gives_up_on_a_stuck_thread_and_ignores_it(monkeypatch):
    import threading
    import time
    from worker import orchestrator as orch

    release = threading.Event()

    def _stuck(*_a, **_kw):
        release.wait(10.0)
        return {"status": "ok", "presenters": [{"person_id": "late"}]}

    monkeypatch.setattr(orch, "analyze_presenters", _stuck)
    task = orch._PresenterStageTask("clip.mp4", video_id="v1", job_id="j1").start()
    try:
        t0 = time.perf_counter()
        task.join(0.3)
        elapsed = time.perf_counter() - t0
        assert 0.25 <= elapsed <= 2.0
        assert task.timed_out is True
        assert task.result is None
        assert task._thread.daemon is True
    finally:
        release.set()
        task._thread.join(2.0)








