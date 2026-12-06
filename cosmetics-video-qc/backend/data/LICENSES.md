# Bundled Data Licenses

## `english_words.txt`
- **Source**: `pyspellchecker` v0.9.1 (`spellchecker/resources/en.json.gz`), exported as lowercase ASCII alphabetic words (128,112 entries). No runtime dependency on `pyspellchecker` is required.
- **License**: MIT License (Copyright (c) 2018-2021 Tyler Barrus).
- **Upstream**: https://github.com/barrust/pyspellchecker

## `face_detection_yunet_2023mar.onnx`
- **Source**: `opencv/opencv_zoo` (`models/face_detection_yunet/face_detection_yunet_2023mar.onnx`). Downloaded at worker image build time via `scripts/fetch_face_models.py` (not committed to git).
- **SHA-256**: `8f2383e4dd3cfbb4553ea8718107fc0423210dc964f9f4280604804ed2552fa4`
- **License**: MIT License.
- **Upstream**: https://github.com/opencv/opencv_zoo/tree/main/models/face_detection_yunet

## `face_recognition_sface_2021dec.onnx`
- **Source**: `opencv/opencv_zoo` (`models/face_recognition_sface/face_recognition_sface_2021dec.onnx`). Downloaded at worker image build time via `scripts/fetch_face_models.py` (not committed to git).
- **SHA-256**: `0ba9fbfa01b5270c96627c4ef784da859931e02f04419c829e83484087c34e79`
- **License**: Apache License 2.0.
- **Upstream**: https://github.com/opencv/opencv_zoo/tree/main/models/face_recognition_sface
