"""Find instruction files (AGENTS.md, CLAUDE.md, SKILL.md and editor rule files)."""

from __future__ import annotations

import os
from collections.abc import Sequence
from pathlib import Path

INSTRUCTION_FILENAMES = {"agents.md", "claude.md", "skill.md"}
# Legacy single-file rule files kept at the repository root or in subprojects.
RULE_FILENAMES = {".cursorrules", ".windsurfrules", ".clinerules"}
SKIP_DIRECTORIES = {
    ".git",
    ".hg",
    ".svn",
    ".venv",
    "venv",
    "node_modules",
    "__pycache__",
    ".mypy_cache",
    ".pytest_cache",
    ".ruff_cache",
    "dist",
    "build",
    ".next",
    ".cache",
    "vendor",
    "coverage",
    "htmlcov",
}


def _has_directory_pair(parts: Sequence[str], first: str, second: str) -> bool:
    return any(parts[i] == first and parts[i + 1] == second for i in range(len(parts) - 1))


def is_rule_file(path: str | Path) -> bool:
    """Return True for editor rule files whose YAML front matter is metadata."""
    candidate = Path(path)
    name = candidate.name.lower()
    if name in RULE_FILENAMES or name.endswith(".mdc"):
        return True
    directories = [part.lower() for part in candidate.parent.parts]
    if name.endswith(".md"):
        if _has_directory_pair(directories, ".cursor", "rules"):
            return True
        if _has_directory_pair(directories, ".windsurf", "rules"):
            return True
        if ".clinerules" in directories:
            return True
    return False


def is_instruction_file(path: str | Path) -> bool:
    """Return True when a file is discovered automatically as an instruction file."""
    candidate = Path(path)
    name = candidate.name.lower()
    if name in INSTRUCTION_FILENAMES or name in RULE_FILENAMES:
        return True
    directories = [part.lower() for part in candidate.parent.parts]
    if name.endswith(".mdc") and _has_directory_pair(directories, ".cursor", "rules"):
        return True
    if name.endswith(".md"):
        if _has_directory_pair(directories, ".cursor", "rules"):
            return True
        if _has_directory_pair(directories, ".windsurf", "rules"):
            return True
        if ".clinerules" in directories:
            return True
    return False


def discover_files(paths: Sequence[str | Path]) -> tuple[list[Path], list[str]]:
    """Return instruction files and warnings for missing paths."""
    files: list[Path] = []
    warnings: list[str] = []
    seen: set[Path] = set()
    for raw in paths:
        path = Path(raw).expanduser().resolve()
        if not path.exists():
            warnings.append(f"path not found: {path}")
            continue
        if path.is_file():
            candidates = [path]
        else:
            candidates = []
            for current, dirnames, filenames in os.walk(path, followlinks=False):
                dirnames[:] = sorted(name for name in dirnames if name not in SKIP_DIRECTORIES)
                for filename in sorted(filenames):
                    candidate = Path(current) / filename
                    if is_instruction_file(candidate):
                        candidates.append(candidate)
        for candidate in candidates:
            resolved = candidate.resolve()
            if resolved not in seen:
                seen.add(resolved)
                files.append(resolved)
    files.sort(key=lambda p: (str(p.parent).lower(), p.name.lower()))
    return files, warnings


def strip_front_matter(text: str) -> str:
    """Blank a leading YAML front matter block, keeping every line number unchanged."""
    lines = text.splitlines(keepends=True)
    if not lines:
        return text
    if lines[0].lstrip("\ufeff").strip() != "---":
        return text
    for index in range(1, len(lines)):
        if lines[index].strip() in {"---", "..."}:
            blanked = [
                ("\r\n" if line.endswith("\r\n") else ("\n" if line.endswith("\n") else ""))
                for line in lines[: index + 1]
            ]
            return "".join(blanked) + "".join(lines[index + 1 :])
    return text
