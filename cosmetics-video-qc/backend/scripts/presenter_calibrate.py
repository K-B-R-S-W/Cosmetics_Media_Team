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
    EVAL_EMBEDDING_METHODS,
    PRESENTER_MATCH_THRESHOLD_ENV,
    SAME_VIDEO_COSINE_THRESHOLD,
    _bbox_iou,
    build_track_embedding,
    cosine_similarity,
    detect_and_group_clip,
    embedding_pair_similarity,
    presenter_embedding_method,
)

VIDEO_EXTS = {".mp4", ".mov", ".mkv", ".avi", ".webm"}
COMPARE_THRESHOLDS = (0.363, 0.5, 0.6, 0.7, 0.75)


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
        people_out.append({
            "person_index": idx,
            "detections": p["detections"],
            "frames_with_multiple_detections": p.get("frames_with_multiple_detections", 0),
            "seconds_on_screen": p["seconds_on_screen"],
            "share_of_video": p["share_of_video"],
            "is_presenter": p["is_presenter"],
            "embedding": p["embedding"].tolist(),
            "thumbnail": p["thumbnail"],
            "scores": p.get("scores") or [],
            "landmark_metrics": p.get("landmark_metrics") or [],
            "detection_embeddings": [v.tolist() for v in (p.get("detection_embeddings") or [])],
            "detection_scores": list(p.get("detection_scores") or []),
            "detection_timestamps": list(p.get("detection_timestamps") or []),
            "detection_metrics": list(p.get("detection_metrics") or []),
            "detection_bbox_widths": list(p.get("detection_bbox_widths") or []),
            "detection_bboxes": [list(b) for b in (p.get("detection_bboxes") or [])],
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


def _track_items(person: dict[str, Any]) -> list[dict[str, Any]]:
    embs = person.get("detection_embeddings") or []
    scores = person.get("detection_scores") or []
    metrics = person.get("detection_metrics") or []
    widths = person.get("detection_bbox_widths") or []
    items: list[dict[str, Any]] = []
    for idx, emb in enumerate(embs):
        items.append({
            "embedding": np.asarray(emb, dtype=np.float32),
            "score": float(scores[idx]) if idx < len(scores) else 0.0,
            "metrics": metrics[idx] if idx < len(metrics) else None,
            "bbox_width": float(widths[idx]) if idx < len(widths) else 0.0,
        })
    return items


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


def _load_labels_csv(csv_path: Path) -> dict[tuple[str, int], str]:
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
    return labels


def evaluate_method_pairs(
    entries: list[dict[str, Any]],
    labels: dict[tuple[str, int], str],
    *,
    method: str = "mean_all",
    thresholds: tuple[float, ...] = COMPARE_THRESHOLDS,
) -> dict[str, Any]:
    labelled = [e for e in entries if (e["file"], e["person_index"]) in labels]
    if len(labelled) < 2:
        return {
            "method": method,
            "labelled_count": len(labelled),
            "qualifying_identities": 0,
            "same_pairs": 0,
            "diff_pairs": 0,
            "lowest_same": None,
            "highest_diff": None,
            "gap": None,
            "zero_error_range": None,
            "min_error": None,
            "at_thresholds": {th: (0, 0) for th in thresholds},
            "worst_diff": [],
            "worst_same": [],
        }

    by_id: dict[str, set[str]] = {}
    for e in labelled:
        ident = labels[(e["file"], e["person_index"])]
        by_id.setdefault(ident, set()).add(e["file"])
    qualifying_ids = [ident for ident, files in by_id.items() if len(files) >= 3]

    reps: list[np.ndarray | list[np.ndarray]] = []
    for e in labelled:
        items = e.get("items")
        if items:
            reps.append(build_track_embedding(items, method=method))
        else:
            reps.append(np.asarray(e["vec"], dtype=np.float32))

    same_list: list[tuple[str, str, float]] = []
    diff_list: list[tuple[str, str, float]] = []
    for i in range(len(labelled)):
        for j in range(i + 1, len(labelled)):
            a, b = labelled[i], labelled[j]
            id_a = labels[(a["file"], a["person_index"])]
            id_b = labels[(b["file"], b["person_index"])]
            same = id_a == id_b
            # Cross-clip positives only; negatives include same-clip different identities.
            if a["file"] == b["file"] and same:
                continue
            sim = embedding_pair_similarity(reps[i], reps[j])
            if same:
                same_list.append((a["id"], b["id"], sim))
            else:
                diff_list.append((a["id"], b["id"], sim))

    def _counts(th: float) -> tuple[int, int]:
        fp = sum(1 for _a, _b, s in diff_list if s >= th)
        fn = sum(1 for _a, _b, s in same_list if s < th)
        return fp, fn

    lowest_same = min((s for _a, _b, s in same_list), default=None)
    highest_diff = max((s for _a, _b, s in diff_list), default=None)
    gap = (lowest_same - highest_diff) if (lowest_same is not None and highest_diff is not None) else None

    zero_error_range: tuple[float, float, float] | None = None
    min_error: tuple[float, int, int] | None = None
    if gap is not None and gap > 0.0:
        zero_error_range = (highest_diff, lowest_same, 0.5 * (highest_diff + lowest_same))
    elif same_list or diff_list:
        candidates = sorted({round(step * 0.005, 3) for step in range(40, 171)})
        best_th = DEFAULT_MATCH_THRESHOLD
        cur_fp, cur_fn = _counts(best_th)
        best_key = (cur_fp + cur_fn, cur_fp, -best_th)
        for th in candidates:
            fp, fn = _counts(th)
            key = (fp + fn, fp, -th)
            if key < best_key:
                best_key = key
                best_th = th
        b_fp, b_fn = _counts(best_th)
        min_error = (best_th, b_fp, b_fn)

    at_thresholds = {th: _counts(th) for th in thresholds}
    worst_diff = sorted(diff_list, key=lambda t: (-t[2], t[0], t[1]))[:5]
    worst_same = sorted(same_list, key=lambda t: (t[2], t[0], t[1]))[:5]

    return {
        "method": method,
        "labelled_count": len(labelled),
        "qualifying_identities": len(qualifying_ids),
        "same_pairs": len(same_list),
        "diff_pairs": len(diff_list),
        "lowest_same": lowest_same,
        "highest_diff": highest_diff,
        "gap": gap,
        "zero_error_range": zero_error_range,
        "min_error": min_error,
        "at_thresholds": at_thresholds,
        "worst_diff": worst_diff,
        "worst_same": worst_same,
    }


def _evaluate_csv(csv_path: Path, entries: list[dict[str, Any]], current_threshold: float) -> None:
    labels = _load_labels_csv(csv_path)
    method = presenter_embedding_method()
    summary = evaluate_method_pairs(entries, labels, method=method, thresholds=(current_threshold,))
    if summary["labelled_count"] < 2:
        print(f"\nLabels file {csv_path} has fewer than 2 matched entries; skipping threshold evaluation.")
        return

    cur_fp, cur_fn = summary["at_thresholds"][current_threshold]
    total_pairs = summary["same_pairs"] + summary["diff_pairs"]
    print(f"\n=== Threshold evaluation ({csv_path.name}, method={method}, {total_pairs} pairs: {summary['same_pairs']} same, {summary['diff_pairs']} diff) ===")
    print(f"Current threshold ({current_threshold:.3f}): false_matches={cur_fp}, misses={cur_fn}")
    if summary["zero_error_range"] is not None:
        lo, hi, mid = summary["zero_error_range"]
        print(f"Zero-error range  ([{lo:.3f}, {hi:.3f}], midpoint={mid:.3f}): false_matches=0, misses=0")
    elif summary["min_error"] is not None:
        b_th, b_fp, b_fn = summary["min_error"]
        print(f"Zero-error range  : none (min-error threshold {b_th:.3f}: false_matches={b_fp}, misses={b_fn})")
    if summary["qualifying_identities"] < 2:
        print(
            f"LOW CONFIDENCE: only {summary['qualifying_identities']} identity/identities have >= 3 clips each "
            f"(need >= 2 identities with >= 3 clips). Do not change production threshold yet."
        )


def _print_compare_methods(entries: list[dict[str, Any]], labels: dict[tuple[str, int], str]) -> None:
    print("\n=== Track embedding method comparison ===")
    print(
        f"{'METHOD':<18} {'LOW_SAME':>8} {'HI_DIFF':>8} {'GAP':>8}  "
        f"{'0.363':>7} {'0.50':>7} {'0.60':>7} {'0.70':>7} {'0.75':>7}  {'ZERO-ERROR RANGE / MIN-ERR'}"
    )
    summaries: list[dict[str, Any]] = []
    for method in EVAL_EMBEDDING_METHODS:
        s = evaluate_method_pairs(entries, labels, method=method, thresholds=COMPARE_THRESHOLDS)
        summaries.append(s)
        ls = f"{s['lowest_same']:.3f}" if s["lowest_same"] is not None else "n/a"
        hd = f"{s['highest_diff']:.3f}" if s["highest_diff"] is not None else "n/a"
        gp = f"{s['gap']:+.3f}" if s["gap"] is not None else "n/a"
        th_cols = " ".join(f"{s['at_thresholds'][th][0]}/{s['at_thresholds'][th][1]:<2}" for th in COMPARE_THRESHOLDS)
        if s["zero_error_range"] is not None:
            lo, hi, mid = s["zero_error_range"]
            rng_str = f"[{lo:.3f}, {hi:.3f}] mid={mid:.3f}"
        elif s["min_error"] is not None:
            b_th, b_fp, b_fn = s["min_error"]
            rng_str = f"none (min-err@{b_th:.3f}: {b_fp}/{b_fn})"
        else:
            rng_str = "none"
        print(f"{method:<18} {ls:>8} {hd:>8} {gp:>8}  {th_cols}  {rng_str}")

    for s in summaries:
        print(f"\n  [{s['method']}] worst 5 different-person pairs:")
        for a, b, sim in s["worst_diff"]:
            print(f"    {a} vs {b}: {sim:.3f}")
        print(f"  [{s['method']}] worst 5 same-person pairs:")
        for a, b, sim in s["worst_same"]:
            print(f"    {a} vs {b}: {sim:.3f}")

    unlabelled = [e for e in entries if (e["file"], e["person_index"]) not in labels]
    if unlabelled:
        print("\n=== Unlabelled presenter tracks (excluded from --compare-methods) ===")
        for e in unlabelled:
            print(f"  {e['file']},{e['person_index']},<identity>  ({e['id']})")


def _print_multi_det(results: list[dict[str, Any]]) -> None:
    print("\n=== Multi-detection frames per track (--multi-det) ===")
    any_multi = False
    for res in results:
        stem = Path(res["file"]).stem
        for p in res["people"]:
            ts_list = p.get("detection_timestamps") or []
            embs = p.get("detection_embeddings") or []
            bboxes = p.get("detection_bboxes") or []
            by_ts: dict[float, list[int]] = {}
            for idx, ts in enumerate(ts_list):
                by_ts.setdefault(float(ts), []).append(idx)
            multi_ts = sorted(ts for ts, idxs in by_ts.items() if len(idxs) >= 2)
            track_id = f"{stem}#{p['person_index']}"
            if not multi_ts:
                continue
            any_multi = True
            first10 = multi_ts[:10]
            print(
                f"  {track_id:<12} multi_frames={len(multi_ts):2d}  "
                f"first_ts={[round(t, 2) for t in first10]}"
            )
            for ts in first10:
                idxs = by_ts[ts]
                i0, i1 = idxs[0], idxs[1]
                b0 = tuple(float(v) for v in bboxes[i0]) if i0 < len(bboxes) else (0.0, 0.0, 0.0, 0.0)
                b1 = tuple(float(v) for v in bboxes[i1]) if i1 < len(bboxes) else (0.0, 0.0, 0.0, 0.0)
                iou = _bbox_iou(b0, b1)
                cos = cosine_similarity(np.asarray(embs[i0], dtype=np.float32), np.asarray(embs[i1], dtype=np.float32))
                c0 = (round(b0[0] + b0[2] * 0.5, 1), round(b0[1] + b0[3] * 0.5, 1))
                c1 = (round(b1[0] + b1[2] * 0.5, 1), round(b1[1] + b1[3] * 0.5, 1))
                print(
                    f"    t={ts:5.2f}s (n={len(idxs)}): iou={iou:.3f}  cos={cos:.3f}  "
                    f"centres={c0} vs {c1}"
                )
    if not any_multi:
        print("  None (0 tracks have 2+ detections in any frame).")


def pair_diagnostics(track_a: dict[str, Any], track_b: dict[str, Any]) -> dict[str, Any]:
    vecs_a = [np.asarray(v, dtype=np.float32) for v in (track_a.get("detection_embeddings") or [])]
    vecs_b = [np.asarray(v, dtype=np.float32) for v in (track_b.get("detection_embeddings") or [])]
    cross = [cosine_similarity(va, vb) for va in vecs_a for vb in vecs_b]
    mean_a = np.asarray(track_a["embedding"], dtype=np.float32)
    mean_b = np.asarray(track_b["embedding"], dtype=np.float32)
    self_a = [cosine_similarity(v, mean_a) for v in vecs_a]
    self_b = [cosine_similarity(v, mean_b) for v in vecs_b]

    def _stats(vals: list[float]) -> dict[str, float]:
        if not vals:
            return {"min": float("nan"), "p10": float("nan"), "median": float("nan"), "p90": float("nan"), "max": float("nan")}
        arr = np.asarray(vals, dtype=np.float32)
        return {
            "min": float(np.min(arr)),
            "p10": float(np.percentile(arr, 10)),
            "median": float(np.median(arr)),
            "p90": float(np.percentile(arr, 90)),
            "max": float(np.max(arr)),
        }

    return {
        "mean_cosine": cosine_similarity(mean_a, mean_b),
        "cross": _stats(cross),
        "self_a": {"min": min(self_a) if self_a else float("nan"), "median": float(np.median(self_a)) if self_a else float("nan"), "n": len(self_a)},
        "self_b": {"min": min(self_b) if self_b else float("nan"), "median": float(np.median(self_b)) if self_b else float("nan"), "n": len(self_b)},
    }


def _lookup_track(results: list[dict[str, Any]], spec: str) -> dict[str, Any] | None:
    norm = spec.strip()
    for res in results:
        stem = Path(res["file"]).stem
        for p in res["people"]:
            idx = p["person_index"]
            if norm in (f"{stem}#{idx}", f"{res['file']}#{idx}"):
                return p
    return None


def _print_pair_diagnostics(results: list[dict[str, Any]], pairs: list[list[str]]) -> None:
    print("\n=== Per-detection pair diagnostics ===")
    for a_spec, b_spec in pairs:
        ta = _lookup_track(results, a_spec)
        tb = _lookup_track(results, b_spec)
        if ta is None or tb is None:
            print(f"  {a_spec} vs {b_spec}: track not found")
            continue
        diag = pair_diagnostics(ta, tb)
        c = diag["cross"]
        sa, sb = diag["self_a"], diag["self_b"]
        print(
            f"  {a_spec} vs {b_spec}: mean_cos={diag['mean_cosine']:.3f} | "
            f"cross[min={c['min']:.3f}, p10={c['p10']:.3f}, med={c['median']:.3f}, p90={c['p90']:.3f}, max={c['max']:.3f}] | "
            f"{a_spec}->mean(n={sa['n']} min={sa['min']:.3f}, med={sa['median']:.3f}) | "
            f"{b_spec}->mean(n={sb['n']} min={sb['min']:.3f}, med={sb['median']:.3f})"
        )


def within_clip_max_cross_cosine(results: list[dict[str, Any]]) -> list[dict[str, Any]]:
    rows: list[dict[str, Any]] = []
    for res in results:
        presenters = [p for p in res["people"] if p.get("is_presenter")]
        if len(presenters) < 2:
            continue
        stem = Path(res["file"]).stem
        for i in range(len(presenters)):
            for j in range(i + 1, len(presenters)):
                pa, pb = presenters[i], presenters[j]
                va_list = [np.asarray(v, dtype=np.float32) for v in (pa.get("detection_embeddings") or [])]
                vb_list = [np.asarray(v, dtype=np.float32) for v in (pb.get("detection_embeddings") or [])]
                max_sim = max(
                    (cosine_similarity(va, vb) for va in va_list for vb in vb_list),
                    default=0.0,
                )
                rows.append({
                    "clip": res["file"],
                    "track_a": f"{stem}#{pa['person_index']}",
                    "track_b": f"{stem}#{pb['person_index']}",
                    "max_cross_cosine": max_sim,
                    "threshold": SAME_VIDEO_COSINE_THRESHOLD,
                    "margin": SAME_VIDEO_COSINE_THRESHOLD - max_sim,
                })
    return rows


def _print_within_clip(results: list[dict[str, Any]]) -> None:
    rows = within_clip_max_cross_cosine(results)
    print(f"\n=== Within-clip cross-track max per-detection cosine (SAME_VIDEO_COSINE_THRESHOLD={SAME_VIDEO_COSINE_THRESHOLD:.3f}) ===")
    if not rows:
        print("  No clips with 2+ presenter tracks.")
        return
    for row in rows:
        print(
            f"  {row['clip']:<14} {row['track_a']} vs {row['track_b']}: "
            f"max_det_cos={row['max_cross_cosine']:.3f}  threshold={row['threshold']:.3f}  margin={row['margin']:+.3f}"
        )


def _track_connectivity_threshold(vecs: list[np.ndarray]) -> float:
    n = len(vecs)
    if n <= 1:
        return 1.0
    edges: list[tuple[float, int, int]] = []
    for i in range(n):
        for j in range(i + 1, n):
            edges.append((cosine_similarity(vecs[i], vecs[j]), i, j))
    edges.sort(key=lambda item: (-item[0], item[1], item[2]))
    parent = list(range(n))

    def find(x: int) -> int:
        while parent[x] != x:
            parent[x] = parent[parent[x]]
            x = parent[x]
        return x

    merged = 0
    bottleneck = 1.0
    for sim, i, j in edges:
        ri, rj = find(i), find(j)
        if ri != rj:
            parent[rj] = ri
            merged += 1
            bottleneck = sim
            if merged == n - 1:
                break
    return bottleneck


def det_cross_summary(
    entries: list[dict[str, Any]],
    labels: dict[tuple[str, int], str],
) -> dict[str, Any]:
    labelled = [e for e in entries if (e["file"], e["person_index"]) in labels]
    diff_pairs: list[tuple[str, str, float]] = []
    for i in range(len(labelled)):
        for j in range(i + 1, len(labelled)):
            a, b = labelled[i], labelled[j]
            if labels[(a["file"], a["person_index"])] == labels[(b["file"], b["person_index"])]:
                continue
            va_list = [it["embedding"] for it in (a.get("items") or [])] or [a["vec"]]
            vb_list = [it["embedding"] for it in (b.get("items") or [])] or [b["vec"]]
            max_sim = max(cosine_similarity(va, vb) for va in va_list for vb in vb_list)
            diff_pairs.append((a["id"], b["id"], max_sim))
    diff_pairs.sort(key=lambda t: (-t[2], t[0], t[1]))
    overall_max_diff = diff_pairs[0][2] if diff_pairs else None

    track_conn: list[tuple[str, float, int]] = []
    for e in labelled:
        vecs = [it["embedding"] for it in (e.get("items") or [])] or [e["vec"]]
        track_conn.append((e["id"], _track_connectivity_threshold(vecs), len(vecs)))
    track_conn.sort(key=lambda t: (t[1], t[0]))
    conn_vals = [t[1] for t in track_conn]
    lowest_conn = conn_vals[0] if conn_vals else None
    median_conn = float(np.median(conn_vals)) if conn_vals else None
    max_conn = conn_vals[-1] if conn_vals else None

    in_window = (
        overall_max_diff is not None
        and lowest_conn is not None
        and overall_max_diff < SAME_VIDEO_COSINE_THRESHOLD < lowest_conn
    )
    return {
        "top_diff_pairs": diff_pairs[:10],
        "overall_max_diff": overall_max_diff,
        "track_conn_min": lowest_conn,
        "track_conn_median": median_conn,
        "track_conn_max": max_conn,
        "lowest_tracks": track_conn[:5],
        "safe_window": (overall_max_diff, lowest_conn),
        "threshold_in_window": in_window,
    }


def _print_det_cross_summary(entries: list[dict[str, Any]], labels: dict[tuple[str, int], str]) -> None:
    s = det_cross_summary(entries, labels)
    print("\n=== Within-video grouping safety (--det-cross-summary) ===")
    print("  Top 10 different-identity track pairs (max per-detection cross cosine):")
    for a, b, sim in s["top_diff_pairs"]:
        print(f"    {a} vs {b}: {sim:.3f}")
    omd = f"{s['overall_max_diff']:.3f}" if s["overall_max_diff"] is not None else "n/a"
    print(f"  Overall max different-identity per-detection cosine: {omd}")
    if s["track_conn_min"] is not None:
        print(
            f"  Track connectivity threshold (MST bottleneck): "
            f"min={s['track_conn_min']:.3f}, median={s['track_conn_median']:.3f}, max={s['track_conn_max']:.3f}"
        )
        print("  5 lowest-connectivity tracks:")
        for tid, conn, n_det in s["lowest_tracks"]:
            print(f"    {tid} (det={n_det}): {conn:.3f}")
    lo, hi = s["safe_window"]
    lo_s = f"{lo:.3f}" if lo is not None else "n/a"
    hi_s = f"{hi:.3f}" if hi is not None else "n/a"
    inside = "YES" if s["threshold_in_window"] else "NO"
    print(
        f"  SAFE WINDOW for SAME_VIDEO_COSINE_THRESHOLD = ({lo_s}, {hi_s})  "
        f"[0.363 inside: {inside}]"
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
    parser.add_argument("--multi-det", action="store_true", help="Print frames where a track holds 2+ detections.")
    parser.add_argument("--compare-methods", action="store_true", help="Compare track embedding methods over labelled pairs.")
    parser.add_argument("--pair", action="append", nargs=2, metavar=("TRACK_A", "TRACK_B"), help="Per-detection pair diagnostics.")
    parser.add_argument("--within-clip", action="store_true", help="Print max cross-track per-detection cosine for multi-presenter clips.")
    parser.add_argument("--det-cross-summary", action="store_true", help="Measure within-video grouping safe window over labelled tracks.")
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
                    "items": _track_items(p),
                })

    print(f"\nClips with non-presenter faces (cameos/packaging/cutouts): {clips_with_cameos}/{len(results)}")
    print(f"Contact sheets written to: {sheets_dir}")

    if args.tracks:
        _print_tracks_table(results)

    if args.multi_det:
        _print_multi_det(results)

    if args.within_clip:
        _print_within_clip(results)

    if args.pair:
        _print_pair_diagnostics(results, args.pair)

    if presenter_entries and not args.compare_methods:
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
        labels = _load_labels_csv(csv_path)
        _evaluate_csv(csv_path, presenter_entries, current_th)
        if args.compare_methods:
            _print_compare_methods(presenter_entries, labels)
        if args.det_cross_summary:
            _print_det_cross_summary(presenter_entries, labels)
    else:
        print(f"\nNo {csv_path.name} found. Create {csv_path} with columns file,person_index,identity to evaluate thresholds.")

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
