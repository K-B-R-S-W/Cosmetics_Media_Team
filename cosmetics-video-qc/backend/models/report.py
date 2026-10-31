"""
models/report.py
Pydantic v2 model for the full Judge Agent report (design/03).
"""
from typing import Literal

from pydantic import BaseModel

from models.classification import Classification
from models.finding import Finding

OverallStatus = Literal["must_fix", "recommended", "strategic", "pass"]


class FindingCounts(BaseModel):
    must_fix: int
    recommended: int
    strategic: int


class ContextSummary(BaseModel):
    pool_size: int
    pool_sufficient: bool
    avg_views: int | None = None
    avg_shares: int | None = None
    summary: str


class Report(BaseModel):
    video_id: str
    filename: str
    duration_sec: float
    analyzed_at: str                     # ISO 8601
    classification: Classification
    overall_status: OverallStatus
    counts: FindingCounts
    findings: list[Finding]
    context: ContextSummary
    rules_json_sha: str
