"""
music/providers/acrcloud.py — ACRCloud Audio Recognition Provider
Master Spec v1 (§4, §9)
"""
from __future__ import annotations

import base64
import hashlib
import hmac
import json
import logging
import time
import urllib.parse
import urllib.request

from config.provider_settings import resolve_provider_value
from music.models import SongMatch

logger = logging.getLogger("music.acrcloud")


class ACRCloudProvider:
    """Primary music recognition provider using ACRCloud Web API."""

    def __init__(
        self,
        host: str | None = None,
        access_key: str | None = None,
        access_secret: str | None = None
    ):
        self.host = host or resolve_provider_value("ACRCLOUD_HOST", default="identify-ap-southeast-1.acrcloud.com")
        self.access_key = access_key or resolve_provider_value("ACRCLOUD_ACCESS_KEY")
        self.access_secret = access_secret or resolve_provider_value("ACRCLOUD_ACCESS_SECRET")

    def is_configured(self) -> bool:
        return bool(self.access_key and self.access_secret)

    def identify_sample(self, wav_sample_path: str) -> SongMatch | None:
        if not self.is_configured():
            logger.warning("ACRCloud credentials not configured. Skipping provider.")
            return None

        try:
            with open(wav_sample_path, "rb") as f:
                sample_bytes = f.read()

            req_url = f"https://{self.host}/v1/identify"
            http_method = "POST"
            http_uri = "/v1/identify"
            data_type = "audio"
            signature_version = "1"
            timestamp = str(int(time.time()))

            string_to_sign = f"{http_method}\n{http_uri}\n{self.access_key}\n{data_type}\n{signature_version}\n{timestamp}"
            sign = base64.b64encode(
                hmac.new(
                    self.access_secret.encode("utf-8"),
                    string_to_sign.encode("utf-8"),
                    digestmod=hashlib.sha1
                ).digest()
            ).decode("utf-8")

            boundary = "----ACRCloudFormBoundary" + str(int(time.time()))
            body = bytearray()
            
            def add_field(name: str, value: str):
                body.extend(f"--{boundary}\r\nContent-Disposition: form-data; name=\"{name}\"\r\n\r\n{value}\r\n".encode())

            add_field("access_key", self.access_key)
            add_field("sample_bytes", str(len(sample_bytes)))
            add_field("timestamp", timestamp)
            add_field("signature", sign)
            add_field("data_type", data_type)
            add_field("signature_version", signature_version)

            body.extend(f"--{boundary}\r\nContent-Disposition: form-data; name=\"sample\"; filename=\"sample.wav\"\r\nContent-Type: audio/wav\r\n\r\n".encode())
            body.extend(sample_bytes)
            body.extend(f"\r\n--{boundary}--\r\n".encode())

            req = urllib.request.Request(req_url, data=bytes(body), headers={
                "Content-Type": f"multipart/form-data; boundary={boundary}"
            })
            with urllib.request.urlopen(req, timeout=12) as resp:
                result_json = json.loads(resp.read().decode("utf-8"))

            status = result_json.get("status", {})
            if status.get("code") == 0 and "metadata" in result_json:
                musics = result_json["metadata"].get("music", [])
                if musics:
                    m = musics[0]
                    artists = [a.get("name", "") for a in m.get("artists", [])]
                    return SongMatch(
                        title=m.get("title"),
                        artist=", ".join(artists) if artists else None,
                        album=m.get("album", {}).get("name"),
                        label=m.get("label"),
                        acrid=m.get("acrid"),
                        confidence_score=float(m.get("score", 90)) / 100.0,
                        raw_response=m
                    )
            return None
        except Exception as e:
            logger.error("ACRCloud identification error: %s", e)
            return None
