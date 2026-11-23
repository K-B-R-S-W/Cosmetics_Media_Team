"""
preprocessor/scene_detect.py

Detects scene cuts in a video using PySceneDetect (scenedetect package).
Returns a list of {"start": float, "end": float} dicts — matches
the Preprocessor output contract in design/02.

ContentDetector is used (threshold=27.0) rather than AdaptiveDetector
because it's faster and more than sufficient for short TikTok reels
where scene cuts tend to be hard cuts, not gradual fades.
"""

from scenedetect import SceneManager, open_video
from scenedetect.detectors import ContentDetector

from config.env_numbers import env_float

SCENE_THRESHOLD = env_float("SCENE_THRESHOLD", 27.0, minimum=0.0)


def detect_scenes(video_path: str) -> list[dict]:
    """
    Returns:
        [{"start": float, "end": float}, ...]
    """
    video = open_video(video_path)
    scene_manager = SceneManager()
    scene_manager.add_detector(ContentDetector(threshold=SCENE_THRESHOLD))
    scene_manager.detect_scenes(video, show_progress=False)

    scene_list = scene_manager.get_scene_list()
    if not scene_list:
        # No cuts detected — whole video is one scene
        fps = video.frame_rate
        total_frames = video.duration.get_frames()
        duration = total_frames / fps if fps else 0
        return [{"start": 0.0, "end": round(duration, 3)}]

    return [
        {
            "start": round(scene[0].get_seconds(), 3),
            "end": round(scene[1].get_seconds(), 3),
        }
        for scene in scene_list
    ]
