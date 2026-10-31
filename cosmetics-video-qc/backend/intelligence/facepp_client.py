"""
intelligence/facepp_client.py

Encapsulates Face++ Cloud API interactions for face detection, 1:N FaceSet search,
and presenter face registration.
Master Spec v1 (§13, §15)
"""

import logging
from pathlib import Path
import requests

from config.provider_settings import resolve_provider_value

logger = logging.getLogger("intelligence.facepp_client")

_CACHED_FACESET_TOKEN: str | None = None
DEFAULT_BASE_URL = "https://api-us.faceplusplus.com/facepp/v3"


class FacePPClient:
    """Handles communication with Face++ Cognitive Services API."""

    def __init__(
        self,
        api_key: str | None = None,
        api_secret: str | None = None,
        base_url: str | None = None
    ):
        self.api_key = api_key or resolve_provider_value("FACEPP_API_KEY")
        self.api_secret = api_secret or resolve_provider_value("FACEPP_API_SECRET")
        self.base_url = (base_url or resolve_provider_value("FACEPP_API_URL", default=DEFAULT_BASE_URL)).rstrip("/")

    def is_configured(self) -> bool:
        return bool(self.api_key and self.api_secret)

    def detect_face(self, image_path: str | Path) -> str | None:
        """
        Detects faces in an image file.
        Returns the primary face_token if a face is found, else None.
        """
        if not self.is_configured():
            return None

        p = Path(image_path)
        if not p.exists():
            return None

        url = f"{self.base_url}/detect"
        data = {
            "api_key": self.api_key,
            "api_secret": self.api_secret,
            "return_attributes": "gender,age",
        }

        try:
            with open(p, "rb") as f:
                files = {"image_file": f}
                res = requests.post(url, data=data, files=files, timeout=10)
            
            if not res.ok:
                logger.warning("Face++ detect failed; status_code=%d", res.status_code)
                return None

            payload = res.json()
            faces = payload.get("faces", [])
            if faces and isinstance(faces, list):
                return faces[0].get("face_token")
            return None
        except Exception as exc:
            logger.warning("Face++ detect failed; error_type=%s", type(exc).__name__)
            return None

    def search_face(
        self,
        face_token: str,
        faceset_token: str
    ) -> tuple[str | None, float, float]:
        """
        Performs 1:N search of face_token against a FaceSet.
        Returns: (matched_user_id, confidence, threshold_1e4)
        """
        if not self.is_configured() or not face_token or not faceset_token:
            return None, 0.0, 75.0

        url = f"{self.base_url}/search"
        data = {
            "api_key": self.api_key,
            "api_secret": self.api_secret,
            "face_token": face_token,
            "faceset_token": faceset_token,
            "return_result_count": 1,
        }

        try:
            res = requests.post(url, data=data, timeout=10)
            if not res.ok:
                logger.warning("Face++ search failed; status_code=%d", res.status_code)
                return None, 0.0, 75.0

            payload = res.json()
            results = payload.get("results", [])
            thresholds = payload.get("thresholds", {})
            thresh_1e4 = float(thresholds.get("1e-4", 75.0))

            if results and isinstance(results, list):
                match = results[0]
                user_id = match.get("user_id")
                confidence = float(match.get("confidence", 0.0))
                return user_id, confidence, thresh_1e4

            return None, 0.0, thresh_1e4
        except Exception as exc:
            logger.warning("Face++ search failed; error_type=%s", type(exc).__name__)
            return None, 0.0, 75.0

    def register_face(
        self,
        face_token: str,
        user_id: str,
        faceset_token: str
    ) -> bool:
        """
        Sets the user_id tag on the face_token and adds it to the FaceSet.
        """
        if not self.is_configured() or not face_token or not faceset_token:
            return False

        try:
            # 1. Set user_id on face
            set_url = f"{self.base_url}/face/setuserid"
            set_data = {
                "api_key": self.api_key,
                "api_secret": self.api_secret,
                "face_token": face_token,
                "user_id": str(user_id),
            }
            set_res = requests.post(set_url, data=set_data, timeout=10)
            if not set_res.ok:
                logger.warning("Face++ setuserid failed; status_code=%d", set_res.status_code)
                return False

            # 2. Add face to FaceSet
            add_url = f"{self.base_url}/faceset/addface"
            add_data = {
                "api_key": self.api_key,
                "api_secret": self.api_secret,
                "faceset_token": faceset_token,
                "face_tokens": face_token,
            }
            add_res = requests.post(add_url, data=add_data, timeout=10)
            if not add_res.ok:
                logger.warning("Face++ addface failed; status_code=%d", add_res.status_code)
                return False

            return True
        except Exception as exc:
            logger.warning("Face++ register_face failed; error_type=%s", type(exc).__name__)
            return False

    def ensure_faceset(self, outer_id: str = "cosmetics_qc_presenters") -> str | None:
        """
        Retrieves or creates the app's global FaceSet token with process-level caching.
        """
        global _CACHED_FACESET_TOKEN
        if _CACHED_FACESET_TOKEN:
            return _CACHED_FACESET_TOKEN

        if not self.is_configured():
            return None

        # 1. Check Supabase settings table
        try:
            from db.client import get_db
            db = get_db()
            res = db.table("settings").select("value").eq("key", "facepp_faceset_token").execute()
            if res.data and len(res.data) > 0:
                val = res.data[0].get("value")
                token = val.get("faceset_token") if isinstance(val, dict) else str(val)
                if token:
                    _CACHED_FACESET_TOKEN = token
                    return _CACHED_FACESET_TOKEN
        except Exception as exc:
            logger.warning("Failed to read FaceSet token; error_type=%s", type(exc).__name__)

        # 2. Create FaceSet on Face++
        url = f"{self.base_url}/faceset/create"
        data = {
            "api_key": self.api_key,
            "api_secret": self.api_secret,
            "outer_id": outer_id,
            "display_name": "Cosmetics.lk Presenters",
        }

        try:
            res = requests.post(url, data=data, timeout=10)
            token = None
            if res.ok:
                payload = res.json()
                token = payload.get("faceset_token")
            else:
                # If FaceSet with outer_id already exists on Face++, get its detail
                get_url = f"{self.base_url}/faceset/getdetail"
                get_res = requests.post(get_url, data={"api_key": self.api_key, "api_secret": self.api_secret, "outer_id": outer_id}, timeout=10)
                if get_res.ok:
                    token = get_res.json().get("faceset_token")

            if token:
                _CACHED_FACESET_TOKEN = token
                try:
                    from db.client import get_db
                    db = get_db()
                    db.table("settings").upsert({
                        "key": "facepp_faceset_token",
                        "value": {"faceset_token": token, "outer_id": outer_id},
                    }).execute()
                except Exception as db_err:
                    logger.warning("Failed to save FaceSet token; error_type=%s", type(db_err).__name__)

                return _CACHED_FACESET_TOKEN

        except Exception as exc:
            logger.warning("Face++ ensure_faceset failed; error_type=%s", type(exc).__name__)

        return None
