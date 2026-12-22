"""One small marked picture per on-screen text issue, stored once, best effort."""

from __future__ import annotations

import base64
import io

import pytest
from PIL import Image

from intelligence.presenter_faces import _build_repeat_detail
from preprocessor import issue_images

BOX = [0.70, 0.10, 0.76, 0.60]


def issue(ts=30.5, box=BOX):
    values = {"raw_text": "x"}
    if box is not None:
        values.update(box_2d=box, view_ts=ts)
    return {"title": "t", "evidence": {"status": "measured", "values": values}}


@pytest.fixture(autouse=True)
def frame(monkeypatch):
    monkeypatch.setattr(
        issue_images, "grab_frame", lambda _v, _ts: Image.new("RGB", (1080, 1920), (20, 90, 60)),
    )


def test_the_text_is_outlined_and_the_issue_only_keeps_a_key():
    row = issue()
    images = issue_images.attach_issue_images("clip.mp4", [row])
    key = row["evidence"]["values"]["image_key"]
    data = base64.b64decode(images[key].split(",", 1)[1])
    picture = Image.open(io.BytesIO(data))
    assert picture.width == 480
    assert len(data) <= issue_images.IMAGE_MAX_BYTES
    red, green, _blue = picture.getpixel((240, round(0.70 * 853) - 7))
    assert red > green  # the outline, just above the text box


def test_issues_on_the_same_text_share_one_picture_and_the_total_is_capped():
    same = [issue(), issue()]
    assert len(issue_images.attach_issue_images("clip.mp4", same)) == 1
    many = [issue(ts=float(n)) for n in range(15)]
    assert len(issue_images.attach_issue_images("clip.mp4", many)) == issue_images.MAX_IMAGES
    assert "image_key" not in many[-1]["evidence"]["values"]


def test_no_picture_for_a_whole_video_issue_or_a_broken_frame(monkeypatch):
    assert issue_images.attach_issue_images("clip.mp4", [issue(box=None), {"title": "x"}]) == {}
    assert issue_images.attach_issue_images("clip.mp4", [issue()], remaining_sec=60) == {}

    def broken(*_a):
        raise OSError("bad file")

    monkeypatch.setattr(issue_images, "grab_frame", broken)
    row = issue()
    assert issue_images.attach_issue_images("clip.mp4", [row]) == {}
    assert "image_key" not in row["evidence"]["values"]


@pytest.mark.parametrize(("count", "window", "streak", "expected"), [
    (1, 1, 1, "Also in your previous video."),
    (3, 5, 0, "In 3 of your previous 5 videos."),
    (2, 3, 1, "In 2 of your previous 3 videos, including the previous one."),
    (3, 5, 2, "In 3 of your previous 5 videos, the previous 2 in a row."),
])
def test_presenter_text_counts_earlier_videos_only(count, window, streak, expected):
    assert _build_repeat_detail(count, window, streak, []) == expected
