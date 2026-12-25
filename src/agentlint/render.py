"""Text, JSON, GitHub workflow-command and SARIF output for agentlint."""

from __future__ import annotations

from collections.abc import Sequence
from pathlib import Path
from typing import Any
from urllib.parse import quote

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


def _message_with_fix(issue: Issue) -> str:
    return f"{issue.message} Fix: {issue.fix}" if issue.fix else issue.message


def render_github(issues: Sequence[Issue]) -> str:
    """GitHub Actions workflow commands; errors annotate the file and line."""
    lines: list[str] = []
    for issue in issues:
        level = {"error": "error", "info": "notice"}.get(issue.severity, "warning")
        lines.append(
            f"::{level} file={_gh_escape_property(issue.file)},line={issue.line},"
            f"title={_gh_escape_property(issue.rule_id)}::"
            f"{_gh_escape_message(_message_with_fix(issue))}"
        )
    return "\n".join(lines)


def sarif_report(issues: Sequence[Issue], version: str) -> dict[str, Any]:
    rule_ids = sorted({issue.rule_id for issue in issues})
    driver = {
        "name": "agentlint",
        "version": version,
        "rules": [{"id": rule_id} for rule_id in rule_ids],
    }
    results = []
    for issue in issues:
        path = Path(issue.file)
        uri = path.as_uri() if path.is_absolute() else quote(issue.file, safe="/!'()*")
        location = {
            "artifactLocation": {"uri": uri},
            "region": {"startLine": issue.line},
        }
        results.append(
            {
                "ruleId": issue.rule_id,
                "level": "note" if issue.severity == "info" else issue.severity,
                "message": {"text": _message_with_fix(issue)},
                "locations": [{"physicalLocation": location}],
            }
        )
    return {
        "$schema": "https://docs.oasis-open.org/sarif/sarif/v2.1.0/os/schemas/sarif-schema-2.1.0.json",
        "version": "2.1.0",
        "runs": [{"tool": {"driver": driver}, "results": results}],
    }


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
