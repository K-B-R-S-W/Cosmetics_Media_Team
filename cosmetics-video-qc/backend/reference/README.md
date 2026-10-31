# Reference & Archive Documentation

This folder archives legacy exploration scripts and diagnostic probe tooling used during initial R&D for zoom-in/zoom-out detection, camera motion calibration, and multimodal testing.

## Archived Artefacts
1. **`stage2c_gemini_rawvideo.py`**:
   - Original exploratory script testing Gemini chunked camera motion, windowing (12s window / 3s overlap), and prompt Example 9.
   - Preserved in workspace under `Issues now/Video/stage2c_gemini_rawvideo (7).py`.
   - Superseded by the consolidated `hybrid_camera_and_events.py` (which integrates deterministic OpenCV affine flow/Laplacian edge math with Gemini 3.7 Flash structured event extraction).

2. **Camera Probe Diagnostics**:
   - Initial one-off frame-extraction snippets and twelve-labs exploration scripts.
   - Preserved under `Issues now/Video/`.

3. **Baseline Codebase**:
   - Tagged in git as `v0-baseline` prior to the Master Spec v1 production transition.
