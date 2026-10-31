from worker.cleanup import cleanup_job_artifacts


class Query:
    def __init__(self, calls):
        self.calls = calls

    def delete(self):
        return self

    def eq(self, field, value):
        self.calls.append((field, value))
        return self

    def execute(self):
        return self


class DB:
    def __init__(self):
        self.calls = []

    def table(self, name):
        self.calls.append(("table", name))
        return Query(self.calls)


def test_cleanup_removes_only_download_and_exact_frame_directories(tmp_path, monkeypatch):
    data = tmp_path / "worker-data"
    downloads = data / "downloads"
    frames = data / "frames"
    uploads = tmp_path / "uploads"
    downloads.mkdir(parents=True)
    frames.mkdir(parents=True)
    uploads.mkdir()
    downloaded = downloads / "video-1_clip.mp4"
    downloaded.write_bytes(b"video")
    original = uploads / "clip.mp4"
    original.write_bytes(b"original")
    (frames / downloaded.stem).mkdir()
    unrelated = frames / "video-10"
    unrelated.mkdir()
    monkeypatch.setenv("WORKER_DATA_DIR", str(data))
    monkeypatch.setenv("FRAMES_DIR", str(frames))

    db = DB()
    cleanup_job_artifacts(db, "job-1", "video-1", downloaded)

    assert not downloaded.exists()
    assert not (frames / downloaded.stem).exists()
    assert original.exists()
    assert unrelated.exists()
    assert {call[1] for call in db.calls if call[0] == "table"} == {
        "findings", "reports", "analysis_stages", "prediction_runs",
        "content_features", "content_embeddings",
    }
    assert ("run_type", "automated_post_qc") in db.calls
    assert ("post_type", "analyzed_video") in db.calls
