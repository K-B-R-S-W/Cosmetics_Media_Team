"""Idempotent cleanup for generated artifacts only."""
from __future__ import annotations

import os
import shutil
from pathlib import Path
from typing import Any


def cleanup_job_artifacts(db: Any, job_id: str, video_id: str, local_video: Path | None = None, *, database: bool = True) -> None:
    if database:
        for table in ("findings", "reports", "analysis_stages"):
            db.table(table).delete().eq("job_id", job_id).execute()
        db.table("prediction_runs").delete().eq("job_id", job_id).eq("run_type", "automated_post_qc").execute()
        for table in ("content_features", "content_embeddings"):
            db.table(table).delete().eq("post_id", str(video_id)).eq("post_type", "analyzed_video").execute()

    data_dir = Path(os.getenv("WORKER_DATA_DIR", Path(__file__).resolve().parent.parent / "data")).resolve()
    downloads = (data_dir / "downloads").resolve()
    if local_video:
        candidate = local_video.resolve()
        if downloads in candidate.parents and candidate.is_file():
            candidate.unlink(missing_ok=True)
        generated_audio = candidate.with_name(f"{candidate.stem}_full_audio.wav")
        if generated_audio.is_file():
            generated_audio.unlink(missing_ok=True)

    frames_root = Path(os.getenv("FRAMES_DIR", data_dir / "frames")).resolve()
    frame_keys = {video_id, f"{video_id}_fps24"}
    if local_video:
        frame_keys.update({local_video.stem, f"{local_video.stem}_fps24"})
    for name in frame_keys:
        candidate = (frames_root / name).resolve()
        if candidate.parent == frames_root and candidate.is_dir():
            shutil.rmtree(candidate)
