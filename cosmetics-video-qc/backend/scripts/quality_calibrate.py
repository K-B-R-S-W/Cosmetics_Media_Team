from __future__ import annotations

import argparse
import csv
import math
import os
import subprocess
import sys
import tempfile
import time
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path
from typing import Any

import cv2
import numpy as np

BACKEND_ROOT = Path(__file__).resolve().parent.parent
if str(BACKEND_ROOT) not in sys.path:
    sys.path.insert(0, str(BACKEND_ROOT))

from preprocessor import video_quality as vq  # noqa: E402
from worker.subprocess_flags import no_window_creationflags  # noqa: E402

VIDEO_EXTENSIONS = {".mp4", ".mov", ".mkv", ".webm", ".avi", ".m4v"}

SHARPNESS_LABELS = {"sharp": "sharp", "acceptable": "acceptable", "soft": "soft"}
GENERAL_LABELS = {
    "ok": "good",
    "good": "good",
    "acceptable": "fair",
    "fair": "fair",
    "poor": "poor",
}
NOISE_LABELS = {**GENERAL_LABELS, "low": "good", "medium": "fair", "high": "poor"}
EXPOSURE_LABELS = {
    **GENERAL_LABELS,
    "balanced": "good",
    "slightly overexposed": "fair",
    "slightly underexposed": "fair",
    "overexposed": "poor",
    "underexposed": "poor",
}

COLUMN_LABEL_MAPS: dict[str, dict[str, str]] = {
    "sharpness": SHARPNESS_LABELS,
    "noise": NOISE_LABELS,
    "exposure": EXPOSURE_LABELS,
    "bitrate": GENERAL_LABELS,
    "compression": GENERAL_LABELS,
    "framerate": GENERAL_LABELS,
}

CALIBRATION_SPECS: tuple[dict[str, Any], ...] = (
    {"col": "sharpness", "metric_id": "sharpness", "poor_label": "soft", "higher_is_worse": True, "current_cut": vq.SOFT_COVERAGE_POOR},
    {"col": "noise", "metric_id": "noise", "poor_label": "poor", "higher_is_worse": True, "current_cut": vq.NOISE_GOOD_MAX},
    {"col": "exposure", "metric_id": "exposure", "poor_label": "poor", "higher_is_worse": True, "current_cut": vq.EXPOSURE_POOR_PCT},
    {"col": "bitrate", "metric_id": "bitrate", "poor_label": "poor", "higher_is_worse": False, "current_cut": vq.BPPF_POOR_MAX},
    {"col": "compression", "metric_id": "compression", "poor_label": "poor", "higher_is_worse": True, "current_cut": vq.BLOCK_FAIR_MAX},
    {"col": "framerate", "metric_id": "frame_rate", "poor_label": "poor", "higher_is_worse": True, "current_cut": vq.REPEAT_FAIR_MAX / 100.0},
)


def normalise_label(column: str, raw: Any, warnings: list[str] | None = None) -> str | None:
    text = " ".join(str(raw or "").strip().lower().split())
    if not text:
        return None
    mapping = COLUMN_LABEL_MAPS.get(column, GENERAL_LABELS)
    normalised = mapping.get(text)
    if normalised is None:
        msg = f"Unknown label {raw!r} for column {column!r}; treating as unlabelled."
        if warnings is not None:
            warnings.append(msg)
        print(f"WARNING: {msg}", file=sys.stderr)
        return None
    return normalised


def load_labels(path: Path | None, warnings: list[str] | None = None) -> dict[str, dict[str, str | None]]:
    if path is None or not path.exists():
        return {}
    rows: dict[str, dict[str, str | None]] = {}
    with open(path, encoding="utf-8-sig", newline="") as handle:
        reader = csv.DictReader(handle)
        for row in reader:
            filename = str(row.get("file") or "").strip()
            if not filename:
                continue
            rows[filename] = {
                col: normalise_label(col, row.get(col), warnings)
                for col in COLUMN_LABEL_MAPS
            }
    return rows


def measure_sharpness_at_width(video_path: Path, target_width: int, duration: float) -> float | None:
    if target_width <= 0 or duration <= 0:
        return None
    info = vq._probe(video_path)
    src_w = int(info.get("width") or 0)
    src_h = int(info.get("height") or 0)
    if src_w <= 0 or src_h <= 0:
        return None
    target_h = max(2, int(round(src_h * target_width / src_w)))
    if target_h % 2 == 1:
        target_h += 1
    command = [
        vq.FFMPEG_BIN, "-v", "error", "-i", str(video_path),
        "-vf", f"scale={target_width}:{target_h},fps={vq.SHARPNESS_SAMPLES_PER_SEC}",
        "-pix_fmt", "gray", "-f", "rawvideo", "-",
    ]
    frame_bytes = target_width * target_h
    samples: dict[int, list[float]] = {}
    process = subprocess.Popen(
        command, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
        creationflags=no_window_creationflags(),
    )
    try:
        index = 0
        while True:
            buf = process.stdout.read(frame_bytes)
            if len(buf) < frame_bytes:
                break
            frame = np.frombuffer(buf, dtype=np.uint8).reshape(target_h, target_width)
            samples.setdefault(index // vq.SHARPNESS_SAMPLES_PER_SEC, []).append(
                float(cv2.Laplacian(frame, cv2.CV_32F).var())
            )
            index += 1
    finally:
        if process.stdout is not None:
            process.stdout.close()
        process.wait(timeout=vq.PROBE_TIMEOUT_SEC)
    if not samples:
        return None
    _per_sec, runs = vq._soft_runs(samples)
    counted = sum(len(run) for run in runs)
    return round(counted / duration, 3)


def _metric_map(result: dict[str, Any]) -> dict[str, dict[str, Any]]:
    return {row["id"]: row for row in (result.get("metrics") or [])}


def _is_flagged_by_cut(value: float, cut: float, higher_is_worse: bool) -> bool:
    return value >= cut if higher_is_worse else value < cut


def _best_threshold(
    pairs: list[tuple[float, bool]],
    higher_is_worse: bool,
) -> tuple[float, float, float]:
    values = sorted({v for v, _ in pairs})
    candidates = list(values)
    for idx in range(len(values) - 1):
        candidates.append((values[idx] + values[idx + 1]) / 2.0)
    best_key = (-1.0, -1.0, -1.0)
    best_out = (candidates[0], 0.0, 0.0)
    for thr in candidates:
        tp = fp = fn = 0
        for val, is_poor in pairs:
            pred = _is_flagged_by_cut(val, thr, higher_is_worse)
            if pred and is_poor:
                tp += 1
            elif pred and not is_poor:
                fp += 1
            elif not pred and is_poor:
                fn += 1
        prec = tp / (tp + fp) if (tp + fp) else 0.0
        rec = tp / (tp + fn) if (tp + fn) else 0.0
        f1 = (2 * prec * rec / (prec + rec)) if (prec + rec) else 0.0
        key = (f1, prec, rec)
        if key > best_key:
            best_key = key
            best_out = (round(thr, 5), round(prec, 3), round(rec, 3))
    return best_out


def _run_stability_one(args: tuple[Path, int]) -> tuple[int, float, dict[str, Any]]:
    clip, count = args
    cv2.setNumThreads(1)
    os.environ["QUALITY_WINDOW_COUNT"] = str(count)
    vq.WINDOW_COUNT = count
    started = time.perf_counter()
    row = vq.measure_quality(clip)
    return count, round(time.perf_counter() - started, 3), row


def _run_window_stability(clips: list[Path], counts: tuple[int, ...] = (10, 20, 30)) -> dict[str, Any]:
    sample_clip = min(clips, key=lambda c: float(vq._probe(c).get("duration") or 9999.0))
    per_count_results: dict[int, dict[str, Any]] = {}
    per_count_seconds: dict[int, float] = {}
    with ProcessPoolExecutor(max_workers=min(3, len(counts))) as pool:
        for count, sec, row in pool.map(_run_stability_one, [(sample_clip, c) for c in counts]):
            per_count_seconds[count] = sec
            per_count_results[count] = row

    drift: dict[str, dict[str, float | None]] = {}
    base_row = _metric_map(per_count_results[counts[0]])
    for metric_id, _label, _unit in vq.METRIC_DEFINITIONS:
        drift[metric_id] = {}
        v0 = base_row[metric_id]["value"]
        for count in counts[1:]:
            v1 = _metric_map(per_count_results[count])[metric_id]["value"]
            drift[metric_id][f"{counts[0]}_vs_{count}"] = (
                round(abs(float(v1) - float(v0)), 4) if (v0 is not None and v1 is not None) else None
            )
    return {
        "clips_tested": [sample_clip.name],
        "seconds": per_count_seconds,
        "max_drift": drift,
    }


def run_synthetic_checks(video_path: Path) -> list[str]:
    lines: list[str] = ["## Synthetic Direction & Width-Consistency Checks", ""]
    with tempfile.TemporaryDirectory(prefix="qc_calib_syn_") as tmp:
        out_dir = Path(tmp)

        def make_variant(name: str, vf: str | None = None, crf: int = 18) -> Path:
            dest = out_dir / name
            cmd = [vq.FFMPEG_BIN, "-hide_banner", "-y", "-i", str(video_path)]
            if vf:
                cmd += ["-vf", vf]
            cmd += ["-c:v", "libx264", "-preset", "ultrafast", "-crf", str(crf), "-an", str(dest)]
            subprocess.run(cmd, capture_output=True, check=True, creationflags=no_window_creationflags())
            return dest

        base_m = _metric_map(vq.measure_quality(video_path))
        blur1 = _metric_map(vq.measure_quality(make_variant("blur_low.mp4", "gblur=sigma=2")))
        blur2 = _metric_map(vq.measure_quality(make_variant("blur_med.mp4", "gblur=sigma=5")))
        blur3 = _metric_map(vq.measure_quality(make_variant("blur_high.mp4", "gblur=sigma=9")))
        noisy = _metric_map(vq.measure_quality(make_variant("noisy.mp4", "noise=alls=25:allf=t+u")))
        over = _metric_map(vq.measure_quality(make_variant("over.mp4", "eq=brightness=0.35:saturation=0")))
        under = _metric_map(vq.measure_quality(make_variant("under.mp4", "eq=brightness=-0.45:saturation=0")))
        low_br = _metric_map(vq.measure_quality(make_variant("low_br.mp4", crf=42)))
        w720_path = make_variant("w720.mp4", "scale=720:-2")
        w1080_path = make_variant("w1080.mp4", "scale=1080:-2")
        dur = float(vq._probe(video_path).get("duration") or 0.0)
        s720 = measure_sharpness_at_width(w720_path, 720, dur)
        s1080 = measure_sharpness_at_width(w1080_path, 1080, dur)

        b_vals = [blur1["sharpness"]["value"], blur2["sharpness"]["value"], blur3["sharpness"]["value"]]
        blur_ok = all(v is not None for v in b_vals) and (b_vals[0] <= b_vals[1] <= b_vals[2]) and (b_vals[2] >= (base_m["sharpness"]["value"] or 0.0))
        noise_ok = (noisy["noise"]["value"] or 0.0) > (base_m["noise"]["value"] or 0.0)
        over_ok = (over["exposure"]["value"] or 0.0) > (base_m["exposure"]["value"] or 0.0)
        under_ok = (under["exposure"]["value"] or 0.0) > (base_m["exposure"]["value"] or 0.0)
        br_ok = (low_br["bitrate"]["value"] or 1.0) < (base_m["bitrate"]["value"] or 0.0)
        comp_ok = (low_br["compression"]["value"] or 0.0) > (base_m["compression"]["value"] or 0.0)
        width_diff = abs((s720 or 0.0) - (s1080 or 0.0)) if (s720 is not None and s1080 is not None) else None
        width_ok = width_diff is not None and width_diff <= 0.15

        checks = [
            ("blur_monotonic (sigma 2/5/9)", blur_ok, f"base={base_m['sharpness']['value']} -> {b_vals}"),
            ("noise_increase", noise_ok, f"{base_m['noise']['value']} -> {noisy['noise']['value']}"),
            ("overexposure_increase", over_ok, f"{base_m['exposure']['value']} -> {over['exposure']['value']}"),
            ("underexposure_increase", under_ok, f"{base_m['exposure']['value']} -> {under['exposure']['value']}"),
            ("low_bitrate_decrease", br_ok, f"{base_m['bitrate']['value']} -> {low_br['bitrate']['value']}"),
            ("low_bitrate_compression_increase", comp_ok, f"{base_m['compression']['value']} -> {low_br['compression']['value']}"),
            ("sharpness_width_consistency (720 vs 1080)", width_ok, f"720={s720}, 1080={s1080}, diff={width_diff}"),
        ]
        for name, ok, detail in checks:
            lines.append(f"- [{'PASS' if ok else 'FAIL'}] {name}: {detail}")
    lines.append("")
    return lines


def _measure_clip_record(clip_and_labels: tuple[Path, dict[str, str | None]]) -> dict[str, Any]:
    cv2.setNumThreads(1)
    clip, clip_labels = clip_and_labels
    info = vq._probe(clip)
    result = vq.measure_quality(clip)
    duration = float(info.get("duration") or 0.0)
    width = int(info.get("width") or 0)
    m = _metric_map(result)
    s720 = m["sharpness"]["value"] if (width == 720 and m["sharpness"]["value"] is not None) else measure_sharpness_at_width(clip, 720, duration)
    s1080 = m["sharpness"]["value"] if (width == 1080 and m["sharpness"]["value"] is not None) else measure_sharpness_at_width(clip, 1080, duration)
    return {
        "file": clip.name,
        "path": clip,
        "width": width,
        "height": int(info.get("height") or 0),
        "duration": round(duration, 1),
        "metrics": m,
        "sharpness_720": s720,
        "sharpness_1080": s1080,
        "labels": clip_labels,
    }


def calibrate_directory(
    calibration_dir: Path,
    labels_path: Path | None = None,
    *,
    run_stability: bool = True,
) -> tuple[str, dict[str, Any]]:
    videos_dir = calibration_dir / "videos"
    if labels_path is None:
        cand1 = calibration_dir / "labels.csv"
        cand2 = videos_dir / "labels.csv"
        labels_path = cand1 if cand1.exists() else (cand2 if cand2.exists() else cand1)

    warnings: list[str] = []
    labels = load_labels(labels_path, warnings)
    clips = sorted(
        p for p in (videos_dir.iterdir() if videos_dir.exists() else [])
        if p.is_file() and p.suffix.lower() in VIDEO_EXTENSIONS
    )

    work_items = [(clip, labels.get(clip.name, {})) for clip in clips]
    workers = max(1, min(8, len(work_items), os.cpu_count() or 2))
    if workers > 1 and len(work_items) >= 4:
        with ProcessPoolExecutor(max_workers=workers) as pool:
            records = list(pool.map(_measure_clip_record, work_items))
    else:
        records = [_measure_clip_record(item) for item in work_items]

    lines: list[str] = ["# Technical Quality Calibration Report", ""]
    lines.append(f"- Clips measured: {len(records)}")
    lines.append(f"- Labels file: `{labels_path}` ({len(labels)} labelled rows)")
    if warnings:
        lines.append(f"- Label warnings: {len(warnings)}")
        for w in warnings:
            lines.append(f"  - {w}")
    lines.append("")

    lines.append("## Per-Clip Measurements")
    lines.append("")
    header = "| File | Res | Dur (s) | Bitrate | Compression | Sharpness | Sharp@720 | Sharp@1080 | Noise | Exposure | Frame rate | Shake |"
    sep = "|---|---|---:|---|---|---|---:|---:|---|---|---|---|"
    lines.extend([header, sep])
    for rec in records:
        m = rec["metrics"]

        def fmt(mid: str) -> str:
            row = m[mid]
            val = row["value"]
            rat = row["rating"] or "-"
            return f"{val} ({rat})" if val is not None else f"null ({rat})"

        lines.append(
            f"| {rec['file']} | {rec['width']}x{rec['height']} | {rec['duration']} "
            f"| {fmt('bitrate')} | {fmt('compression')} | {fmt('sharpness')} "
            f"| {rec['sharpness_720']} | {rec['sharpness_1080']} "
            f"| {fmt('noise')} | {fmt('exposure')} | {fmt('frame_rate')} | {fmt('camera_shake')} |"
        )
    lines.append("")

    sharp_count = sum(1 for r in records if r["labels"].get("sharpness") == "sharp")
    soft_count = sum(1 for r in records if r["labels"].get("sharpness") == "soft")
    clips_at_720 = sum(1 for r in records if r["width"] == 720)

    lines.append("## Per-Metric Calibration Analysis (Labelled Clips)")
    lines.append("")
    summary_metrics: dict[str, Any] = {}
    for spec in CALIBRATION_SPECS:
        col = spec["col"]
        mid = spec["metric_id"]
        poor_label = spec["poor_label"]
        higher_is_worse = spec["higher_is_worse"]
        current_cut = spec["current_cut"]

        labelled = [
            (r["metrics"][mid]["value"], r["labels"].get(col))
            for r in records
            if r["labels"].get(col) is not None and r["metrics"][mid]["value"] is not None
        ]
        by_label: dict[str, list[float]] = {}
        for val, lbl in labelled:
            by_label.setdefault(str(lbl), []).append(float(val))

        tp = fp = tn = fn = 0
        for val, lbl in labelled:
            is_poor = lbl == poor_label
            flagged = _is_flagged_by_cut(float(val), current_cut, higher_is_worse)
            if flagged and is_poor:
                tp += 1
            elif flagged and not is_poor:
                fp += 1
            elif not flagged and is_poor:
                fn += 1
            else:
                tn += 1

        poor_count = sum(1 for _v, lbl in labelled if lbl == poor_label)
        non_poor_count = len(labelled) - poor_count
        if col == "sharpness":
            can_calibrate = sharp_count >= 4 and soft_count >= 4 and clips_at_720 >= 6
        else:
            can_calibrate = poor_count >= 3 and non_poor_count >= 1

        lines.append(f"### {mid} (column `{col}`)")
        if not labelled:
            lines.append("- No labelled clips with measured values.")
        else:
            lines.append("- Distributions by label:")
            for lbl, vals in sorted(by_label.items()):
                arr = np.asarray(vals, dtype=np.float64)
                lines.append(
                    f"  - `{lbl}` (n={len(vals)}): min={arr.min():.4g}, median={np.median(arr):.4g}, max={arr.max():.4g}"
                )
            lines.append(
                f"- Current Poor cut-off (`{'>=' if higher_is_worse else '<'} {current_cut}`): "
                f"flagged={tp + fp}/{len(labelled)}, confusion(TP={tp}, FP={fp}, TN={tn}, FN={fn})"
            )

        if can_calibrate:
            pairs = [(float(v), lbl == poor_label) for v, lbl in labelled]
            thr, prec, rec_score = _best_threshold(pairs, higher_is_worse)
            lines.append(f"- Calibratable: **YES** — best threshold `{thr}` (precision={prec}, recall={rec_score})")
            summary_metrics[mid] = {"calibratable": True, "best_threshold": thr, "precision": prec, "recall": rec_score}
        else:
            msg = (
                f"LOW CONFIDENCE: need >=4 sharp, >=4 soft, >=6 clips at 720 px, "
                f">=3 poor examples per metric; have {sharp_count} sharp / {soft_count} soft / "
                f"{clips_at_720} clips@720px / {poor_count} poor for {mid}"
            )
            lines.append(f"- Calibratable: **NO** — {msg}")
            summary_metrics[mid] = {"calibratable": False, "reason": msg}
        lines.append("")

    shake_vals = [float(r["metrics"]["camera_shake"]["value"]) for r in records if r["metrics"]["camera_shake"]["value"] is not None]
    lines.append("## Camera Shake Summary")
    if shake_vals:
        arr = np.asarray(shake_vals, dtype=np.float64)
        lines.append(f"- Measured on {len(shake_vals)}/{len(records)} clips: min={arr.min():.2f}%, median={np.median(arr):.2f}%, max={arr.max():.2f}%")
    else:
        lines.append("- No camera shake values measured.")
    lines.append("")

    stability: dict[str, Any] = {}
    if run_stability and clips:
        stability = _run_window_stability(clips)
        lines.append("## QUALITY_WINDOW_COUNT Stability (10 vs 20 vs 30)")
        lines.append(f"- Sampled clips: {', '.join(stability['clips_tested'])}")
        lines.append(
            "- Timing: "
            + ", ".join(f"N={k}: {v:.2f}s" for k, v in stability["seconds"].items())
        )
        for mid, drifts in stability["max_drift"].items():
            parts = ", ".join(f"{k}={v}" for k, v in drifts.items())
            lines.append(f"  - `{mid}` max drift: {parts}")
        lines.append("")

    report_text = "\n".join(lines).rstrip() + "\n"
    calibration_dir.mkdir(parents=True, exist_ok=True)
    (calibration_dir / "report.md").write_text(report_text, encoding="utf-8")
    return report_text, {"records": len(records), "metrics": summary_metrics, "stability": stability}


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Calibrate technical-quality thresholds on labelled clips.")
    parser.add_argument("calibration_dir", nargs="?", default="calibration", help="Calibration directory containing videos/ and labels.csv")
    parser.add_argument("--labels", type=Path, default=None, help="Optional path to labels CSV")
    parser.add_argument("--synthetic", type=Path, default=None, help="Optional video to generate controlled synthetic variants")
    parser.add_argument("--skip-stability", action="store_true", help="Skip 10/20/30 window stability pass")
    args = parser.parse_args(argv)

    calib_dir = Path(args.calibration_dir)
    report_parts: list[str] = []
    if (calib_dir / "videos").exists():
        text, _meta = calibrate_directory(calib_dir, args.labels, run_stability=not args.skip_stability)
        report_parts.append(text)
    if args.synthetic is not None:
        syn_lines = run_synthetic_checks(args.synthetic)
        syn_text = "\n".join(syn_lines)
        report_parts.append(syn_text)
        if report_parts and calib_dir.exists():
            report_path = calib_dir / "report.md"
            existing = report_path.read_text(encoding="utf-8") if report_path.exists() else ""
            report_path.write_text(existing + "\n" + syn_text, encoding="utf-8")

    output = "\n".join(report_parts)
    print(output)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
