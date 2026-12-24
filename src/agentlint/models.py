"""Shared data models for agentlint."""

from __future__ import annotations

from dataclasses import asdict, dataclass
from typing import Any


@dataclass(frozen=True)
class Issue:
    rule_id: str
    severity: str
    file: str
    line: int
    message: str
    fix: str = ""

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)
