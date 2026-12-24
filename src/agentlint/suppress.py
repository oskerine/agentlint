"""Inline HTML comment suppressions for agentlint findings."""

from __future__ import annotations

import re
from collections.abc import Sequence

from .models import Issue

_COMMENT_RE = re.compile(
    r"<!--\s*agentlint-(disable-next-line|disable-line|disable|enable)"
    r"(?:\s+([A-Za-z0-9_.,\s-]+))?\s*-->",
    re.IGNORECASE,
)
_ALL = "*"


def _parse_rules(raw: str | None) -> set[str]:
    if raw is None or not raw.strip():
        return {_ALL}
    rules = {part.strip() for part in re.split(r"[\s,]+", raw) if part.strip()}
    return rules or {_ALL}


def _covers(disabled: set[str], rule_id: str) -> bool:
    return _ALL in disabled or rule_id in disabled


def line_suppressions(text: str) -> dict[int, set[str]]:
    """Return the set of disabled rule IDs (or '*') for each 1-based line."""
    current: set[str] = set()
    pending_next: set[str] | None = None
    per_line: dict[int, set[str]] = {}
    for number, line in enumerate(text.splitlines(), start=1):
        disabled_here = set(current)
        if pending_next:
            disabled_here |= pending_next
            pending_next = None
        for match in _COMMENT_RE.finditer(line):
            kind = match.group(1).lower()
            rules = _parse_rules(match.group(2))
            if kind == "disable":
                if _ALL in rules:
                    current = {_ALL}
                elif _ALL not in current:
                    current |= rules
                disabled_here |= current
            elif kind == "enable":
                if _ALL in rules:
                    current = set()
                else:
                    current -= rules
                    current.discard(_ALL)
                disabled_here = set(current)
                if pending_next:
                    disabled_here |= pending_next
            elif kind == "disable-line":
                disabled_here |= rules
            elif kind == "disable-next-line":
                pending_next = set(rules)
        per_line[number] = disabled_here
    return per_line


def apply_suppressions(
    text: str,
    issues: Sequence[Issue],
    *,
    disabled_rules: set[str] | None = None,
) -> list[Issue]:
    """Drop findings disabled by config or inline comments."""
    config_disabled = disabled_rules or set()
    per_line = line_suppressions(text)
    kept: list[Issue] = []
    for issue in issues:
        if issue.rule_id in config_disabled:
            continue
        disabled = per_line.get(issue.line, set())
        if _covers(disabled, issue.rule_id):
            continue
        kept.append(issue)
    return kept
