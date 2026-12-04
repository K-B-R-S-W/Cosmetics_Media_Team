from __future__ import annotations

from preprocessor import qc_checks
from preprocessor.qc_checks import build_overlays


def _text_obs(
    raw_text: str,
    ts: float,
    *,
    box: tuple[float, float, float, float] = (0.4, 0.2, 0.5, 0.8),
    span_sec: float = 0.5,
    frame_index: int | None = None,
    clipped_by_edge: bool = False,
) -> dict:
    return {
        "raw_text": raw_text,
        "box_2d": box,
        "language": "en",
        "legibility": "clear",
        "clipped_by_edge": clipped_by_edge,
        "edge_contact": clipped_by_edge,
        "text_kind": "overlay",
        "timestamp_sec": ts,
        "span_sec": span_sec,
        "frame_index": frame_index if frame_index is not None else int(round(ts * 2)),
    }


def test_failed_frame_between_sightings_keeps_single_track():
    facts = {
        "status": "degraded",
        "frames_failed": [{"index": 6, "timestamp_sec": 3.0}],
        "texts": [
            _text_obs("Shop Now", 2.0),
            _text_obs("Shop Now", 2.5),
            _text_obs("Shop Now", 3.5),
            _text_obs("Shop Now", 4.0),
        ],
        "watermarks": [],
    }
    tracks = build_overlays(facts, "texts")
    assert len(tracks) == 1
    assert tracks[0]["first_ts"] == 2.0
    assert tracks[0]["last_ts"] == 4.0
    assert tracks[0]["frame_count"] == 4
    assert tracks[0]["persistent"] is True


def test_read_but_empty_frame_still_splits_track():
    facts = {
        "status": "measured",
        "frames_failed": [],
        "texts": [
            _text_obs("Shop Now", 2.0),
            _text_obs("Shop Now", 2.5),
            _text_obs("Shop Now", 3.5),
            _text_obs("Shop Now", 4.0),
        ],
        "watermarks": [],
    }
    tracks = build_overlays(facts, "texts")
    assert len(tracks) == 2
    assert (tracks[0]["first_ts"], tracks[0]["last_ts"]) == (2.0, 2.5)
    assert (tracks[1]["first_ts"], tracks[1]["last_ts"]) == (3.5, 4.0)


def test_no_frames_failed_key_behaves_identically():
    facts = {
        "status": "measured",
        "texts": [
            _text_obs("Shop Now", 2.0),
            _text_obs("Shop Now", 2.5),
            _text_obs("Shop Now", 3.5),
            _text_obs("Shop Now", 4.0),
        ],
        "watermarks": [],
    }
    tracks = build_overlays(facts, "texts")
    assert len(tracks) == 2
    assert (tracks[0]["first_ts"], tracks[0]["last_ts"]) == (2.0, 2.5)
    assert (tracks[1]["first_ts"], tracks[1]["last_ts"]) == (3.5, 4.0)
