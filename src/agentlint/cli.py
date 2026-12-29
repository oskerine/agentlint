"""Command line entry point for agentlint."""

from __future__ import annotations

import argparse
import json
import sys
from collections.abc import Sequence
from dataclasses import replace
from pathlib import Path
from typing import Any

from . import __version__
from .checks import lint_files
from .discovery import discover_files
from .ignore import disabled_rules_from_config, load_config, project_settings
from .render import render_github, render_text, report_dict, sarif_report, summary_counts


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="agentlint",
        description=(
            "Lint AGENTS.md, CLAUDE.md and SKILL.md files: broken paths and commands, "
            "duplicates, conflicting rules and token-budget waste."
        ),
    )
    parser.add_argument(
        "command", nargs="?", choices=["check"], default="check", help=argparse.SUPPRESS
    )
    parser.add_argument(
        "paths",
        nargs="*",
        default=[],
        help="Files or directories to check (default: current directory)",
    )
    parser.add_argument(
        "--format",
        choices=["text", "json", "github", "sarif"],
        default="text",
        help="Output format (github emits workflow annotations, sarif emits SARIF 2.1.0)",
    )
    parser.add_argument(
        "--max-tokens",
        type=int,
        help="Warn when an instruction file exceeds this estimated token budget (default: 2000)",
    )
    parser.add_argument(
        "--fail-on",
        choices=["error", "warning", "never"],
        default="warning",
        help="Lowest severity that makes the CLI exit 1 (default: warning)",
    )
    parser.add_argument("--version", action="version", version=f"%(prog)s {__version__}")
    return parser


def _display(path: Path, root: Path) -> str:
    try:
        return path.relative_to(root).as_posix()
    except ValueError:
        return path.as_posix()


def main(argv: Sequence[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    if args.max_tokens is not None and args.max_tokens <= 0:
        parser.error("--max-tokens must be a positive integer")
    root = Path.cwd().resolve()
    paths = args.paths or ["."]
    files, warnings = discover_files(paths)
    missing_paths = [warning for warning in warnings if warning.startswith("path not found:")]
    config = load_config(root)
    try:
        budget, overrides = project_settings(config)
    except ValueError as exc:
        parser.error(str(exc))
    max_tokens = args.max_tokens if args.max_tokens is not None else budget
    issues, total_tokens, checked = lint_files(
        files,
        root=root,
        max_tokens=max_tokens,
        disabled_rules=disabled_rules_from_config(config),
    )
    if overrides:
        issues = [
            replace(issue, severity=overrides.get(issue.rule_id, issue.severity))
            for issue in issues
            if overrides.get(issue.rule_id) != "off"
        ]
    issues.sort(key=lambda issue: (issue.file.lower(), issue.line, issue.rule_id, issue.message))
    display_files = [_display(path, root) for path in files]
    counts = summary_counts(issues)
    if args.format == "json":
        report: dict[str, Any] = report_dict(
            issues,
            files=display_files,
            files_checked=checked,
            total_tokens=total_tokens,
            warnings=warnings,
            max_tokens=max_tokens,
        )
        print(json.dumps(report, indent=2, ensure_ascii=False))
    elif args.format == "sarif":
        print(json.dumps(sarif_report(issues, __version__), indent=2, ensure_ascii=False))
        for warning in warnings:
            print(f"warning: {warning}", file=sys.stderr)
    elif args.format == "github":
        annotations = render_github(issues)
        if annotations:
            print(annotations)
        print(
            f"agentlint: {checked} file(s), ~{total_tokens:,} tokens, "
            f"{counts['findings']} finding(s) ({counts['errors']} error(s), "
            f"{counts['warnings']} warning(s))"
        )
    else:
        print(
            render_text(
                issues,
                files_checked=checked,
                total_tokens=total_tokens,
                warnings=warnings,
            )
        )
    if missing_paths:
        return 2
    if args.fail_on == "never":
        return 0
    if args.fail_on == "error":
        return 1 if counts["errors"] else 0
    return 1 if counts["errors"] or counts["warnings"] else 0


if __name__ == "__main__":  # pragma: no cover
    sys.exit(main())
