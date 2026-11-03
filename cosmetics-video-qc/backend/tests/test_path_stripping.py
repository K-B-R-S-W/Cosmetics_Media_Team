from worker.runner import _is_absolute_path_string, _sanitize_paths_recursive


def _write_fake_pdf(report, out_path, **kwargs):
    """P4.3: the worker renders a PDF on save; keep this test offline."""
    from pathlib import Path

    Path(out_path).write_bytes(b"%PDF-1.4 fake")
    return Path(out_path)



def test_is_absolute_path_string():
    assert _is_absolute_path_string("/home/ubuntu/cosmetics-video-qc/audio.wav") is True
    assert _is_absolute_path_string("/tmp/frame_001.jpg") is True
    assert _is_absolute_path_string("C:\\Users\\admin\\video.mp4") is True
    assert _is_absolute_path_string("E:/projects/media/test.mp4") is True
    assert _is_absolute_path_string("\\\\server\\share\\video.mp4") is True

    # Non-path strings or relative paths
    assert _is_absolute_path_string("frame_001.jpg") is False
    assert _is_absolute_path_string("assets/logo.png") is False
    assert _is_absolute_path_string("Shop Now") is False
    assert _is_absolute_path_string("https://instagram.com/reel/123") is False
    assert _is_absolute_path_string("") is False


def test_sanitize_paths_recursive_walks_entire_json():
    nested_report = {
        "status": "completed",
        "artifacts": {
            "preprocessor": {
                "keyframes": [
                    {"timestamp_sec": 0.0, "path": "/home/ubuntu/frames/frame_000.jpg"},
                    {"timestamp_sec": 3.0, "path": "C:\\data\\frames\\frame_001.jpg"},
                ],
                "extracted_dir": "E:/temp/extracted",
            },
            "audio": {
                "audio_path": "/tmp/speech_and_music_full.wav",
                "loudness": {"integrated_lufs": -10.5},
            },
            "music": {
                "clip_path": "/var/lib/music/snippet.wav",
            },
            "findings": {
                "items": [
                    {"title": "Valid Finding", "category": "visual", "description": "Normal description."}
                ]
            },
            "warnings": [
                {"agent": "brand", "message": "Brand compliance review skipped or failed."}
            ],
            "video_url": "https://instagram.com/reel/abc123xyz",
        }
    }

    sanitized = _sanitize_paths_recursive(nested_report)

    # Check key replacements
    assert sanitized["artifacts"]["preprocessor"]["keyframes"][0]["path"] == "frame_000.jpg"
    assert sanitized["artifacts"]["preprocessor"]["keyframes"][1]["path"] == "frame_001.jpg"
    assert sanitized["artifacts"]["preprocessor"]["extracted_dir"] == "extracted"
    assert sanitized["artifacts"]["audio"]["audio_path"] == "speech_and_music_full.wav"
    assert sanitized["artifacts"]["music"]["clip_path"] == "snippet.wav"
    assert sanitized["artifacts"]["video_url"] == "https://instagram.com/reel/abc123xyz"

    # Walk the entire structure and verify no absolute path string exists
    def walk_and_assert_no_paths(obj):
        if isinstance(obj, dict):
            for k, v in obj.items():
                walk_and_assert_no_paths(v)
        elif isinstance(obj, list):
            for item in obj:
                walk_and_assert_no_paths(item)
        elif isinstance(obj, str):
            assert not _is_absolute_path_string(obj), f"Found absolute path in sanitized report: {obj}"

    walk_and_assert_no_paths(sanitized)


def test_runner_confidence_clamping_omits_invalid():
    from unittest.mock import MagicMock, patch
    from pathlib import Path
    from worker.runner import WorkerService

    service = WorkerService()
    captured_findings = []

    mock_db = MagicMock()
    mock_table = MagicMock()
    mock_table.insert.side_effect = lambda row: MagicMock(execute=lambda: captured_findings.append(row))
    mock_table.upsert.return_value = MagicMock(execute=lambda: None)
    mock_db.table.return_value = mock_table

    result_data = {
        "artifacts": {
            "findings": {
                "items": [
                    {"title": "Valid confidence", "confidence": 0.85},
                    {"title": "Overflow 95", "confidence": 95},
                    {"title": "Above 1.0", "confidence": 1.5},
                    {"title": "Negative", "confidence": -0.1},
                    {"title": "Missing confidence", "confidence": None},
                    {"title": "String invalid", "confidence": "unknown"},
                ]
            }
        }
    }

    with patch("db.client.get_db", return_value=mock_db), \
            patch("export.export_pdf.build_report_pdf", side_effect=_write_fake_pdf), \
            patch("storage.s3.upload_file", return_value="reports/pdf-key.pdf"):
        service._save_results_to_supabase(
            video_id="00000000-0000-0000-0000-000000000001",
            job_id="00000000-0000-0000-0000-000000000002",
            video_path=Path("test.mp4"),
            platforms=["tiktok"],
            result_data=result_data,
        )

    # First finding row inserted was reports (or videos), followed by finding rows
    findings_rows = [r for r in captured_findings if "title" in r]
    assert len(findings_rows) == 6
    assert findings_rows[0]["confidence"] == 0.85
    assert "confidence" not in findings_rows[1]  # 95 omitted
    assert "confidence" not in findings_rows[2]  # 1.5 omitted
    assert "confidence" not in findings_rows[3]  # -0.1 omitted
    assert "confidence" not in findings_rows[4]  # None omitted
    assert "confidence" not in findings_rows[5]  # invalid string omitted

