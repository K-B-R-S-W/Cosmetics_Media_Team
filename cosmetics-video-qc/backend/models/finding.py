"""
models/finding.py
Pydantic v2 model for individual QC findings (design/02, design/03).
"""
from typing import Literal

from pydantic import BaseModel

Agent = Literal["visual", "audio", "brand", "context", "music"]
Severity = Literal["must_fix", "recommended", "strategic"]


class Finding(BaseModel):
    id: str                               # UUID, assigned by Judge
    agent: Agent
    severity: Severity
    title: str
    description: str
    timestamp_start_sec: float | None = None
    timestamp_end_sec: float | None = None
