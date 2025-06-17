"""Find AGENTS.md, CLAUDE.md and SKILL.md files under the requested paths."""

from __future__ import annotations

import os
from collections.abc import Sequence
from pathlib import Path

INSTRUCTION_FILENAMES = {"agents.md", "claude.md", "skill.md"}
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
                    if filename.lower() in INSTRUCTION_FILENAMES:
                        candidates.append(Path(current) / filename)
        for candidate in candidates:
            resolved = candidate.resolve()
            if resolved not in seen:
                seen.add(resolved)
                files.append(resolved)
    files.sort(key=lambda p: (str(p.parent).lower(), p.name.lower()))
    return files, warnings
