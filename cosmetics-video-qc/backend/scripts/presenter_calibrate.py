from __future__ import annotations

import argparse
import base64
import csv
import os
import sys
import time
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path
from typing import Any

import cv2
import numpy as np

BACKEND_DIR = Path(__file__).resolve().parents[1]
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from intelligence.presenter_faces import (  # noqa: E402
    DEFAULT_MATCH_THRESHOLD,
    PRESENTER_MATCH_THRESHOLD_ENV,
    cosine_similarity,
    detect_and_group_clip,
)

VIDEO_EXTS = {".mp4", ".mov", ".mkv", ".avi", ".webm"}


def _collect_clips(paths: list[str]) -> tuple[Path, list[Path]]:
    base_dir = Path(paths[0]).resolve()
    if base_dir.is_file():
        base_dir = base_dir.parent
    clips: list[Path] = []
    for raw in paths:
        p = Path(raw).resolve()
        if p.is_file() and p.suffix.lower() in VIDEO_EXTS:
            clips.append(p)
        elif p.is_dir():
            videos_sub = p / "videos"
            search_root = videos_sub if videos_sub.is_dir() else p
            for item in sorted(search_root.iterdir()):
                if item.is_file() and item.suffix.lower() in VIDEO_EXTS:
                    clips.append(item)
    deduped = list(dict.fromkeys(clips))
    return base_dir, deduped


def _analyze_one(clip_str: str) -> dict[str, Any]:
    clip = Path(clip_str)
    t0 = time.perf_counter()
    res = detect_and_group_clip(clip)
    dt = round(time.perf_counter() - t0, 2)
    people_out = []
    for idx, p in enumerate(res["people"]):
        scores = p.get("scores") or []
        metrics = p.get("landmark_metrics") or []
        people_out.append({
            "person_index": idx,
            "detections": p["detections"],
            "seconds_on_screen": p["seconds_on_screen"],
            "share_of_video": p["share_of_video"],
            "is_presenter": p["is_presenter"],
            "embedding": p["embedding"].tolist(),
            "thumbnail": p["thumbnail"],
            "scores": scores,
            "landmark_metrics": metrics,
        })
    return {
        "file": clip.name,
        "path": str(clip),
        "duration_sec": res["duration_sec"],
        "sampled_frames": res["sampled_frames"],
        "faces_detected": res["faces_detected"],
        "seconds": dt,
        "people": people_out,
    }


def _write_contact_sheet(out_path: Path, clip_name: str, people: list[dict[str, Any]]) -> None:
    if not people:
        return
    tile_w, tile_h = 128, 148
    canvas = np.full((tile_h, tile_w * len(people), 3), 24, dtype=np.uint8)
    for idx, p in enumerate(people):
        thumb_uri = p.get("thumbnail") or ""
        img = None
        if "," in thumb_uri:
            try:
                raw = base64.b64decode(thumb_uri.split(",", 1)[1])
                arr = np.frombuffer(raw, dtype=np.uint8)
                img = cv2.imdecode(arr, cv2.IMREAD_COLOR)
            except Exception:
                img = None
        x0 = idx * tile_w
        if img is not None:
            resized = cv2.resize(img, (96, 96), interpolation=cv2.INTER_AREA)
            canvas[8:104, x0 + 16 : x0 + 112] = resized
        role = "P" if p["is_presenter"] else "C"
        label1 = f"#{idx} {role} {p['seconds_on_screen']}s"
        label2 = f"{int(round(p['share_of_video'] * 100))}%"
        cv2.putText(canvas, label1, (x0 + 6, 122), cv2.FONT_HERSHEY_SIMPLEX, 0.42, (235, 235, 235), 1, cv2.LINE_AA)
        cv2.putText(canvas, label2, (x0 + 6, 140), cv2.FONT_HERSHEY_SIMPLEX, 0.42, (160, 210, 255), 1, cv2.LINE_AA)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    cv2.imwrite(str(out_path), canvas)


def _evaluate_csv(csv_path: Path, entries: list[dict[str, Any]], current_threshold: float) -> None:
    labels: dict[tuple[str, int], str] = {}
    with csv_path.open("r", encoding="utf-8", newline="") as fh:
        reader = csv.DictReader(fh)
        for row in reader:
            fn = (row.get("file") or "").strip()
            ident = (row.get("identity") or "").strip()
            try:
                pidx = int(row.get("person_index") or "0")
            except ValueError:
                continue
            if fn and ident:
                labels[(fn, pidx)] = ident

    labelled = [e for e in entries if (e["file"], e["person_index"]) in labels]
    if len(labelled) < 2:
        print(f"\nLabels file {csv_path} has fewer than 2 matched entries; skipping threshold evaluation.")
        return

    by_id: dict[str, set[str]] = {}
    for e in labelled:
        ident = labels[(e["file"], e["person_index"])]
        by_id.setdefault(ident, set()).add(e["file"])
    qualifying_ids = [ident for ident, files in by_id.items() if len(files) >= 3]

    pairs: list[tuple[bool, float]] = []
    for i in range(len(labelled)):
        for j in range(i + 1, len(labelled)):
            a, b = labelled[i], labelled[j]
            if a["file"] == b["file"]:
                continue
            same = labels[(a["file"], a["person_index"])] == labels[(b["file"], b["person_index"])]
            sim = cosine_similarity(a["vec"], b["vec"])
            pairs.append((same, sim))

    def _counts(th: float) -> tuple[int, int]:
        fp = sum(1 for same, sim in pairs if (not same) and sim >= th)
        fn = sum(1 for same, sim in pairs if same and sim < th)
        return fp, fn

    cur_fp, cur_fn = _counts(current_threshold)
    best_th = current_threshold
    best_err = (cur_fp + cur_fn, cur_fp, -current_threshold)
    for step in range(20, 81):
        th = round(step * 0.01, 2)
        fp, fn = _counts(th)
        key = (fp + fn, fp, -th)
        if key < best_err:
            best_err = key
            best_th = th
    best_fp, best_fn = _counts(best_th)

    print(f"\n=== Threshold evaluation ({csv_path.name}, {len(pairs)} cross-clip pairs) ===")
    print(f"Current threshold ({current_threshold:.3f}): false_matches={cur_fp}, misses={cur_fn}")
    print(f"Best threshold    ({best_th:.3f}): false_matches={best_fp}, misses={best_fn}")
    if len(qualifying_ids) < 2:
        print(
            f"LOW CONFIDENCE: only {len(qualifying_ids)} identity/identities have >= 3 clips each "
            f"(need >= 2 identities with >= 3 clips). Do not change production threshold yet."
        )


def _print_tracks_table(results: list[dict[str, Any]]) -> None:
    def _med(vals: list[float]) -> float:
        return float(np.median(vals)) if vals else float("nan")

    print("\n=== Per-track detection scores and landmark geometry ===")
    print(
        f"{'TRACK':<12} {'ROLE':<9} {'DET':>3} {'SEC':>5} {'SHR':>4}  "
        f"{'SC_MIN':>6} {'SC_MED':>6} {'SC_MAX':>6}  "
        f"{'EYE/W':>5} {'ROLL°':>6} {'NOSE_V':>6} {'NOSE_H':>6} {'MTH/W':>5} {'E2M/H':>5}"
    )
    for res in results:
        stem = Path(res["file"]).stem
        for p in res["people"]:
            scores = p.get("scores") or []
            metrics = p.get("landmark_metrics") or []
            role = "presenter" if p["is_presenter"] else "cameo"
            s_min = min(scores) if scores else float("nan")
            s_med = _med(scores)
            s_max = max(scores) if scores else float("nan")
            eye_w = _med([m["eye_width_ratio"] for m in metrics])
            roll = _med([m["eye_roll_deg"] for m in metrics])
            nose_v = _med([m["nose_vert_ratio"] for m in metrics])
            nose_h = _med([m["nose_horiz_offset"] for m in metrics])
            mth_w = _med([m["mouth_width_ratio"] for m in metrics])
            e2m_h = _med([m["eye_to_mouth_ratio"] for m in metrics])
            print(
                f"{stem + '#' + str(p['person_index']):<12} {role:<9} {p['detections']:>3d} "
                f"{p['seconds_on_screen']:>5.1f} {int(round(p['share_of_video'] * 100)):>3d}%  "
                f"{s_min:>6.3f} {s_med:>6.3f} {s_max:>6.3f}  "
                f"{eye_w:>5.2f} {roll:>6.1f} {nose_v:>6.2f} {nose_h:>6.2f} {mth_w:>5.2f} {e2m_h:>5.2f}"
            )


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Calibrate presenter face matching on calibration clips.")
    parser.add_argument("paths", nargs="+", help="Calibration directory (containing videos/) and/or extra video paths.")
    parser.add_argument("--workers", type=int, default=min(4, os.cpu_count() or 1), help="Parallel clip workers.")
    parser.add_argument("--tracks", action="store_true", help="Print per-track score and landmark geometry table.")
    args = parser.parse_args(argv)

    base_dir, clips = _collect_clips(args.paths)
    if not clips:
        print("No video clips found.", file=sys.stderr)
        return 1

    t_all = time.perf_counter()
    if args.workers > 1 and len(clips) > 1:
        with ProcessPoolExecutor(max_workers=args.workers) as pool:
            results = list(pool.map(_analyze_one, [str(c) for c in clips]))
    else:
        results = [_analyze_one(str(c)) for c in clips]

    sheets_dir = base_dir / "presenters"
    clips_with_cameos = 0
    presenter_entries: list[dict[str, Any]] = []

    print(f"=== Presenter calibration ({len(results)} clips, {time.perf_counter() - t_all:.1f}s) ===")
    for res in results:
        people = res["people"]
        cameos = [p for p in people if not p["is_presenter"]]
        if cameos:
            clips_with_cameos += 1
        _write_contact_sheet(sheets_dir / f"{Path(res['file']).stem}.png", res["file"], people)
        summary_parts = [
            f"#{p['person_index']}({'presenter' if p['is_presenter'] else 'cameo'} "
            f"{p['seconds_on_screen']}s/{int(round(p['share_of_video'] * 100))}%, det={p['detections']})"
            for p in people
        ]
        summary_str = ", ".join(summary_parts) if summary_parts else "none"
        print(
            f"  {res['file']:<14} dur={res['duration_sec']:5.1f}s  "
            f"frames={res['sampled_frames']:3d}  faces={res['faces_detected']:3d}  "
            f"time={res['seconds']:4.1f}s  people=[{summary_str}]"
        )
        for p in people:
            if p["is_presenter"]:
                presenter_entries.append({
                    "id": f"{Path(res['file']).stem}#{p['person_index']}",
                    "file": res["file"],
                    "person_index": p["person_index"],
                    "vec": np.asarray(p["embedding"], dtype=np.float32),
                })

    print(f"\nClips with non-presenter faces (cameos/packaging/cutouts): {clips_with_cameos}/{len(results)}")
    print(f"Contact sheets written to: {sheets_dir}")

    if args.tracks:
        _print_tracks_table(results)

    if presenter_entries:
        print("\n=== Cross-clip presenter cosine similarity matrix ===")
        header = f"{'':<12}" + "".join(f"{e['id']:>9}" for e in presenter_entries)
        print(header)
        for a in presenter_entries:
            row_vals = []
            for b in presenter_entries:
                sim = cosine_similarity(a["vec"], b["vec"])
                row_vals.append(f"{sim:9.3f}")
            print(f"{a['id']:<12}" + "".join(row_vals))

    csv_path = base_dir / "presenters.csv"
    current_th = float(os.getenv(PRESENTER_MATCH_THRESHOLD_ENV) or DEFAULT_MATCH_THRESHOLD)
    if csv_path.is_file():
        _evaluate_csv(csv_path, presenter_entries, current_th)
    else:
        print(f"\nNo {csv_path.name} found. Create {csv_path} with columns file,person_index,identity to evaluate thresholds.")

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
