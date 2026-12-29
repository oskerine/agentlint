"""Generated-path, gitignore, slash-phrase and config helpers for agentlint."""

from __future__ import annotations

import json
import re
from pathlib import Path

GENERATED_DIRECTORIES = {
    ".cache",
    ".git",
    ".mypy_cache",
    ".next",
    ".nuxt",
    ".output",
    ".parcel-cache",
    ".pytest_cache",
    ".ruff_cache",
    ".turbo",
    "build",
    "coverage",
    "dist",
    "htmlcov",
    "node_modules",
    "out",
    "target",
    "vendor",
}

CONFIG_NAMES = (".agentlint.json", "agentlint.json", ".agentlintrc.json")
RULE_IDS = {
    "AGL-CMD-001",
    "AGL-CMD-002",
    "AGL-CONFLICT-001",
    "AGL-DUP-001",
    "AGL-DUP-002",
    "AGL-IO-001",
    "AGL-PATH-001",
    "AGL-PATH-002",
    "AGL-TOKEN-001",
}

SLASH_PHRASES = {
    "and/or",
    "before/after",
    "black/white",
    "ci/cd",
    "client/server",
    "day/night",
    "encode/decode",
    "http/https",
    "i/o",
    "import/export",
    "in/out",
    "input/output",
    "left/right",
    "lock/unlock",
    "min/max",
    "n/a",
    "on/off",
    "open/close",
    "or/and",
    "os/arch",
    "pass/fail",
    "plus/minus",
    "push/pull",
    "read/write",
    "start/end",
    "start/stop",
    "tcp/ip",
    "true/false",
    "udp/ip",
    "up/down",
    "win/mac",
    "write/read",
    "yes/no",
}

COMMON_PATH_SEGMENTS = {
    "api",
    "app",
    "apps",
    "assets",
    "bin",
    "build",
    "client",
    "cmd",
    "config",
    "configs",
    "coverage",
    "dist",
    "doc",
    "docs",
    "example",
    "examples",
    "include",
    "internal",
    "lib",
    "libs",
    "packages",
    "pkg",
    "public",
    "script",
    "scripts",
    "server",
    "src",
    "static",
    "test",
    "tests",
    "tool",
    "tools",
    "types",
    "typings",
    "web",
}

SLASH_WORDS = {
    "after",
    "and",
    "before",
    "black",
    "cd",
    "ci",
    "client",
    "close",
    "day",
    "decode",
    "delete",
    "dev",
    "dns",
    "down",
    "encode",
    "end",
    "export",
    "fail",
    "false",
    "get",
    "http",
    "https",
    "import",
    "in",
    "input",
    "io",
    "ip",
    "left",
    "linux",
    "lock",
    "mac",
    "max",
    "min",
    "minus",
    "night",
    "no",
    "off",
    "on",
    "open",
    "or",
    "out",
    "output",
    "pass",
    "plus",
    "post",
    "prod",
    "pull",
    "push",
    "put",
    "read",
    "right",
    "server",
    "set",
    "ssh",
    "ssl",
    "start",
    "stop",
    "tcp",
    "tls",
    "true",
    "udp",
    "unix",
    "unlock",
    "up",
    "white",
    "win",
    "write",
    "yes",
}

_ACRONYM_RE = re.compile(r"^[A-Z]{1,5}$")


def is_slash_phrase(value: str) -> bool:
    """Return True when a slash token is English/prose rather than a file path."""
    lowered = value.lower()
    if lowered in SLASH_PHRASES:
        return True
    if value.count("/") != 1 or "." in value:
        return False
    left, right = value.split("/", 1)
    if not left or not right:
        return False
    if left.lower() in COMMON_PATH_SEGMENTS or right.lower() in COMMON_PATH_SEGMENTS:
        return False
    if _ACRONYM_RE.fullmatch(left) and _ACRONYM_RE.fullmatch(right):
        return True
    return left.lower() in SLASH_WORDS and right.lower() in SLASH_WORDS


def load_config(root: Path) -> dict[str, object]:
    """Load the first project config at the scan root."""
    for name in CONFIG_NAMES:
        path = root / name
        if not path.is_file():
            continue
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, UnicodeDecodeError, ValueError):
            return {}
        return data if isinstance(data, dict) else {}
    return {}


def project_settings(config: dict[str, object]) -> tuple[int, dict[str, str]]:
    """Validate the project's token budget and rule overrides."""
    budget = config.get("maxTokens", 2000)
    if isinstance(budget, bool) or not isinstance(budget, int) or budget <= 0:
        raise ValueError("maxTokens must be a positive integer")
    rules = config.get("rules", {})
    if not isinstance(rules, dict):
        raise ValueError("rules must be an object")
    for rule_id, severity in rules.items():
        if rule_id not in RULE_IDS:
            raise ValueError(f"Unknown rule ID: {rule_id}")
        if severity not in ("error", "warning", "off"):
            raise ValueError(f"{rule_id}: expected error, warning or off")
    return budget, rules


def disabled_rules_from_config(config: dict[str, object]) -> set[str]:
    raw = config.get("disable", config.get("ignore", []))
    if isinstance(raw, str):
        items = [raw]
    elif isinstance(raw, list):
        items = raw
    else:
        return set()
    return {str(item).strip() for item in items if str(item).strip()}


def _glob_to_regex(pattern: str) -> re.Pattern[str]:
    i = 0
    parts: list[str] = []
    while i < len(pattern):
        char = pattern[i]
        if char == "*":
            if i + 1 < len(pattern) and pattern[i + 1] == "*":
                parts.append(".*")
                i += 2
                if i < len(pattern) and pattern[i] == "/":
                    i += 1
                continue
            parts.append("[^/]*")
        elif char == "?":
            parts.append("[^/]")
        else:
            parts.append(re.escape(char))
        i += 1
    return re.compile("^" + "".join(parts) + "$")


class GitIgnore:
    """Minimal gitignore matcher for paths relative to the scan root."""

    def __init__(self, root: Path) -> None:
        self.root = root
        self.rules: list[tuple[bool, bool, bool, re.Pattern[str]]] = []
        path = root / ".gitignore"
        if not path.is_file():
            return
        try:
            text = path.read_text(encoding="utf-8")
        except (OSError, UnicodeDecodeError):
            return
        for raw in text.splitlines():
            self._add(raw)

    def _add(self, raw: str) -> None:
        line = raw.rstrip()
        if not line or line.startswith("#"):
            return
        negated = False
        if line.startswith("!"):
            negated = True
            line = line[1:]
        if line.startswith("\\"):
            line = line[1:]
        directory_only = line.endswith("/")
        if directory_only:
            line = line[:-1]
        anchored = line.startswith("/") or ("/" in line)
        if line.startswith("/"):
            line = line[1:]
        if not line:
            return
        self.rules.append((negated, directory_only, anchored, _glob_to_regex(line)))

    def matches(self, relative_posix: str) -> bool:
        rel = relative_posix.replace("\\", "/")
        while rel.startswith("./"):
            rel = rel[2:]
        if not rel or rel == ".":
            return False
        ignored = False
        parts = rel.split("/")
        candidates = [rel, *("/".join(parts[:i]) for i in range(1, len(parts)))]
        for negated, directory_only, anchored, regex in self.rules:
            hit = False
            for candidate in candidates:
                if anchored:
                    if regex.fullmatch(candidate):
                        hit = True
                        break
                else:
                    name = candidate.rsplit("/", 1)[-1]
                    if regex.fullmatch(name) or regex.fullmatch(candidate):
                        hit = True
                        break
                    if any(regex.fullmatch(part) for part in candidate.split("/")):
                        hit = True
                        break
            if not hit:
                continue
            if directory_only:
                # Directory patterns ignore the directory and everything under it.
                pass
            ignored = not negated
        return ignored


def _relative_candidates(token: str, file_dir: Path, root: Path) -> list[str]:
    cleaned = token.strip().strip("\"'").split("#", 1)[0].split("?", 1)[0]
    cleaned = re.sub(r":\d+(?:-\d+)?$", "", cleaned).replace("\\", "/")
    if not cleaned:
        return []
    stripped = cleaned
    while stripped.startswith("./"):
        stripped = stripped[2:]
    relatives: list[str] = [stripped]
    root_resolved = root.resolve()
    for base in (file_dir, root):
        try:
            resolved = (base / cleaned).resolve()
            relatives.append(resolved.relative_to(root_resolved).as_posix())
        except (OSError, ValueError):
            continue
    # Preserve order while dropping duplicates.
    seen: set[str] = set()
    unique: list[str] = []
    for item in relatives:
        if item and item not in seen:
            seen.add(item)
            unique.append(item)
    return unique


def is_generated_or_ignored(token: str, file_dir: Path, root: Path, gitignore: GitIgnore) -> bool:
    """Return True when a missing path is build output or covered by .gitignore."""
    for relative in _relative_candidates(token, file_dir, root):
        parts = [part for part in relative.split("/") if part and part != "."]
        if any(part in GENERATED_DIRECTORIES for part in parts):
            return True
        if gitignore.matches(relative):
            return True
    return False
