"""Terminal, GitHub workflow-command and summary rendering for agentlint."""

from __future__ import annotations

from collections.abc import Sequence
from typing import Any

from .models import Issue


def summary_counts(issues: Sequence[Issue]) -> dict[str, int]:
    errors = sum(1 for issue in issues if issue.severity == "error")
    warnings = sum(1 for issue in issues if issue.severity == "warning")
    return {"findings": len(issues), "errors": errors, "warnings": warnings}


def render_text(
    issues: Sequence[Issue],
    *,
    files_checked: int,
    total_tokens: int,
    warnings: Sequence[str] = (),
) -> str:
    counts = summary_counts(issues)
    lines = [
        f"agentlint: {files_checked} file(s), ~{total_tokens:,} tokens, "
        f"{counts['findings']} finding(s) ({counts['errors']} error(s), "
        f"{counts['warnings']} warning(s))"
    ]
    for issue in issues:
        lines.append(
            f"{issue.file}:{issue.line}: {issue.severity} {issue.rule_id}: {issue.message}"
        )
        if issue.fix:
            lines.append(f"  fix: {issue.fix}")
    for warning in warnings:
        lines.append(f"warning: {warning}")
    return "\n".join(lines)


def _gh_escape_message(text: str) -> str:
    return text.replace("%", "%25").replace("\r", "%0D").replace("\n", "%0A")


def _gh_escape_property(text: str) -> str:
    return _gh_escape_message(text).replace(":", "%3A").replace(",", "%2C")


def render_github(issues: Sequence[Issue]) -> str:
    """GitHub Actions workflow commands; errors annotate the file and line."""
    lines: list[str] = []
    for issue in issues:
        level = "error" if issue.severity == "error" else "warning"
        message = issue.message
        if issue.fix:
            message += " Fix: " + issue.fix
        lines.append(
            f"::{level} file={_gh_escape_property(issue.file)},line={issue.line},"
            f"title={_gh_escape_property(issue.rule_id)}::"
            f"{_gh_escape_message(message)}"
        )
    return "\n".join(lines)


def report_dict(
    issues: Sequence[Issue],
    *,
    files: Sequence[str],
    files_checked: int,
    total_tokens: int,
    warnings: Sequence[str] = (),
    max_tokens: int = 2000,
) -> dict[str, Any]:
    counts = summary_counts(issues)
    return {
        "schemaVersion": 1,
        "files": list(files),
        "summary": {
            "filesChecked": files_checked,
            "tokens": total_tokens,
            "maxTokens": max_tokens,
            "findings": counts["findings"],
            "errors": counts["errors"],
            "warnings": counts["warnings"],
        },
        "findings": [issue.to_dict() for issue in issues],
        "warnings": list(warnings),
    }
