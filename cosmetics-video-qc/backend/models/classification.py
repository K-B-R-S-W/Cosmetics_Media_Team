"""
models/classification.py
Pydantic v2 model for Classifier Agent output (design/02).
"""
from typing import Literal

from pydantic import BaseModel

ContentType = Literal["product", "trend", "educational", "testimonial", "other"]


class Classification(BaseModel):
    content_type: ContentType
    confidence: float           # 0.0 – 1.0
    reasoning: str
    needs_manual_review: bool
