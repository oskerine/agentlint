"""Lint rules for AGENTS.md, CLAUDE.md and SKILL.md files."""

from __future__ import annotations

import json
import re
from collections.abc import Iterable, Sequence
from pathlib import Path
from urllib.parse import unquote

from .models import Issue
from .tokens import estimate_tokens

_LINK_RE = re.compile(r"!?\[[^\]]*\]\(([^)]+)\)")
_INLINE_CODE_RE = re.compile(r"`([^`\n]+)`")
_HEADING_RE = re.compile(r"^(#{1,6})\s+(.+?)\s*#*\s*$")
_PATH_EXT_RE = re.compile(
    r"\.(?:md|markdown|py|pyi|ts|tsx|js|jsx|mjs|cjs|json|jsonc|ya?ml|toml|ini|cfg|"
    r"sh|bash|zsh|ps1|bat|cmd|go|rs|rb|java|kt|swift|c|cc|cpp|h|hpp|css|scss|"
    r"html|htm|txt|lock|sql|proto|graphql|tf|tfvars)$",
    re.IGNORECASE,
)
_PACKAGE_RE = re.compile(
    r"\b(?:npm|pnpm|yarn|bun)\s+(?:(?:run|run-script)\s+)?([A-Za-z0-9_:@.\\\\/-]+)"
)
_MAKE_RE = re.compile(r"\bmake\s+([A-Za-z0-9_.][A-Za-z0-9_.-]*)")
_DIRECTIVE_RE = re.compile(
    r"^(always|never|do not|don't|must not|should not|must|should|avoid|prefer)\b(.*)$",
    re.IGNORECASE,
)
_NEGATIVE = {"never", "do not", "don't", "must not", "should not", "avoid"}
_PACKAGE_BUILTINS = {
    "add",
    "audit",
    "cache",
    "ci",
    "config",
    "create",
    "dedupe",
    "deploy",
    "dlx",
    "exec",
    "explain",
    "fund",
    "help",
    "i",
    "info",
    "init",
    "install",
    "link",
    "list",
    "login",
    "logout",
    "ls",
    "outdated",
    "pack",
    "patch",
    "prune",
    "publish",
    "rebuild",
    "remove",
    "rm",
    "search",
    "set",
    "store",
    "unlink",
    "up",
    "update",
    "version",
    "view",
    "why",
    "whoami",
    "x",
}
_SHELL_LANGS = {
    "",
    "sh",
    "bash",
    "zsh",
    "shell",
    "console",
    "terminal",
    "powershell",
    "pwsh",
    "ps",
    "text",
    "txt",
}
_STYLE_PAIRS = (
    (
        "tabs",
        "spaces",
        re.compile(r"\b(?:use|prefer|indent(?:ation)?\s+with)\s+tabs?\b", re.I),
        re.compile(r"\b(?:use|prefer|indent(?:ation)?\s+with)\s+(?:2|4)?\s*spaces?\b", re.I),
    ),
    (
        "single quotes",
        "double quotes",
        re.compile(r"\b(?:use|prefer)\s+single\s+quotes?\b", re.I),
        re.compile(r"\b(?:use|prefer)\s+double\s+quotes?\b", re.I),
    ),
)


def _relative(path: Path, root: Path) -> str:
    try:
        return path.relative_to(root).as_posix()
    except ValueError:
        return path.as_posix()


def _strip_bullet(line: str) -> str:
    text = line.strip()
    text = re.sub(r"^(?:[-*+]|\d+[.)])\s+", "", text)
    text = re.sub(r"^>+\s*", "", text)
    return text.strip()


def _normalized_line(line: str) -> str:
    text = _strip_bullet(line)
    text = re.sub(r"[*_`]", "", text)
    text = re.sub(r"\s+", " ", text).strip().lower()
    return text.rstrip(" .;:!?")


def _plain(line: str) -> str:
    return re.sub(r"[*_`]", "", _strip_bullet(line)).strip()


def _directive(line: str) -> tuple[str, str] | None:
    plain = _plain(line)
    match = _DIRECTIVE_RE.match(plain)
    if match is None:
        return None
    polarity = "neg" if match.group(1).lower() in _NEGATIVE else "pos"
    rest = match.group(2).lower().strip()
    rest = re.sub(r"^to\s+", "", rest)
    rest = re.sub(r"\s+", " ", rest).strip(" .,;:!?")
    return (polarity, rest) if len(rest) >= 3 else None


def _looks_like_path(token: str) -> bool:
    value = token.strip().strip("\"'")
    if not value or len(value) > 200 or any(ch.isspace() for ch in value):
        return False
    if value.startswith(("http://", "https://", "mailto:", "tel:", "data:", "#", "@")):
        return False
    if any(ch in value for ch in "*?<>{}[]()|$="):
        return False
    if value.startswith(("~", "/")) or value.startswith("-"):
        return False
    value = re.sub(r":\d+(?:-\d+)?$", "", value)
    if not value:
        return False
    if value.startswith(("./", "../")):
        return True
    if "/" in value and not value.endswith("/"):
        return True
    return bool(_PATH_EXT_RE.search(value))


def _target_exists(token: str, file_dir: Path, root: Path) -> bool:
    target = unquote(token.strip().strip("\"'"))
    target = target.split("#", 1)[0].split("?", 1)[0]
    target = re.sub(r":\d+(?:-\d+)?$", "", target)
    if not target:
        return True
    for base in (file_dir, root):
        try:
            if (base / target).exists():
                return True
        except OSError:
            continue
    return False


def _nearest_file(start: Path, root: Path, names: Sequence[str]) -> Path | None:
    current = start
    while True:
        for name in names:
            candidate = current / name
            if candidate.is_file():
                return candidate
        if current == root or current.parent == current:
            break
        current = current.parent
    return None


def _package_scripts(path: Path) -> set[str] | None:
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    scripts = data.get("scripts") if isinstance(data, dict) else None
    return set(scripts) if isinstance(scripts, dict) else set()


def _make_targets(path: Path) -> set[str]:
    try:
        text = path.read_text(encoding="utf-8")
    except OSError:
        return set()
    targets: set[str] = set()
    for line in text.splitlines():
        clean = line.split("#", 1)[0]
        match = re.match(r"^([A-Za-z0-9_.][A-Za-z0-9_.-]*)\s*:(?!=)", clean)
        if match and not match.group(1).startswith("."):
            targets.add(match.group(1))
    return targets


def _command_mentions(text: str) -> Iterable[tuple[str, str]]:
    for match in _PACKAGE_RE.finditer(text):
        script = match.group(1).lower()
        if script not in _PACKAGE_BUILTINS:
            yield ("package", match.group(1))
    for match in _MAKE_RE.finditer(text):
        yield ("make", match.group(1))


def _in_fenced_blocks(text: str) -> tuple[list[tuple[int, str]], list[tuple[int, str, str]]]:
    content: list[tuple[int, str]] = []
    code: list[tuple[int, str, str]] = []
    fence: str | None = None
    lang = ""
    for number, line in enumerate(text.splitlines(), start=1):
        stripped = line.strip()
        if fence is None and (stripped.startswith("```") or stripped.startswith("~~~")):
            fence = stripped[:3]
            lang = stripped[3:].strip().lower()
            continue
        if fence is not None and stripped.startswith(fence):
            fence = None
            lang = ""
            continue
        if fence is not None:
            code.append((number, line, lang))
        else:
            content.append((number, line))
    return content, code


def lint_text(
    text: str,
    *,
    display_path: str,
    file_dir: Path,
    root: Path,
    max_tokens: int = 2000,
    package_cache: dict[Path, set[str] | None] | None = None,
    make_cache: dict[Path, set[str]] | None = None,
) -> tuple[list[Issue], int]:
    """Lint one instruction file and return findings and its estimated token count."""
    issues: list[Issue] = []
    seen_findings: set[tuple[str, int, str]] = set()

    def add(rule: str, severity: str, line: int, message: str, fix: str) -> None:
        key = (rule, line, message)
        if key in seen_findings:
            return
        seen_findings.add(key)
        issues.append(Issue(rule, severity, display_path, line, message, fix))

    content, code = _in_fenced_blocks(text)
    tokens = estimate_tokens(text)
    if tokens > max_tokens:
        add(
            "AGL-TOKEN-001",
            "warning",
            1,
            f"File is about {tokens} tokens, above the {max_tokens}-token budget",
            "Move details into linked docs or remove repeated instructions.",
        )

    seen_headings: dict[str, int] = {}
    seen_lines: dict[str, int] = {}
    directives: dict[str, list[tuple[str, int, str]]] = {}
    style_mentions: dict[str, list[tuple[int, str]]] = {}

    for number, line in content:
        stripped = line.strip()
        heading = _HEADING_RE.match(stripped)
        if heading:
            title = re.sub(r"\s+", " ", heading.group(2)).strip().lower().rstrip(" :")
            if title in seen_headings:
                add(
                    "AGL-DUP-002",
                    "warning",
                    number,
                    f'Duplicate heading "{heading.group(2).strip()}" '
                    f"(first on line {seen_headings[title]})",
                    "Merge the repeated section or give it a distinct heading.",
                )
            else:
                seen_headings[title] = number
            continue
        if not stripped or stripped.startswith("|") or stripped.startswith("<!--"):
            continue
        normalized = _normalized_line(line)
        if len(normalized) >= 12:
            if normalized in seen_lines:
                add(
                    "AGL-DUP-001",
                    "warning",
                    number,
                    f'Duplicate instruction "{_strip_bullet(line)}" '
                    f"(first on line {seen_lines[normalized]})",
                    "Keep one copy and link to it instead of repeating the rule.",
                )
            else:
                seen_lines[normalized] = number
        directive = _directive(line)
        if directive is not None:
            polarity, rest = directive
            directives.setdefault(rest, []).append((polarity, number, _plain(line)))
        plain = _plain(line)
        for first_topic, second_topic, first_re, second_re in _STYLE_PAIRS:
            if first_re.search(plain):
                style_mentions.setdefault(first_topic, []).append((number, plain))
            if second_re.search(plain):
                style_mentions.setdefault(second_topic, []).append((number, plain))

    for _rest, entries in directives.items():
        first = entries[0]
        for later in entries[1:]:
            if later[0] != first[0]:
                add(
                    "AGL-CONFLICT-001",
                    "error",
                    later[1],
                    f'Conflicting rule "{later[2]}" contradicts "{first[2]}" on line {first[1]}',
                    "Keep one directive or scope each rule to a different file type or task.",
                )
                break

    for first_topic, second_topic, _first_re, _second_re in _STYLE_PAIRS:
        first_entries = style_mentions.get(first_topic, [])
        second_entries = style_mentions.get(second_topic, [])
        if first_entries and second_entries:
            first_line, _ = first_entries[0]
            second_line, second_text = second_entries[0]
            add(
                "AGL-CONFLICT-001",
                "error",
                second_line,
                f'Conflicting style rule "{second_text}" contradicts {first_topic} '
                f"on line {first_line}",
                "Pick one style for the repository and remove the opposing rule.",
            )

    for number, line in content:
        for match in _LINK_RE.finditer(line):
            raw_target = match.group(1).strip()
            if raw_target.startswith("<"):
                target = raw_target[1:].split(">", 1)[0]
            else:
                target = raw_target.split()[0] if raw_target else ""
            if not target or target.startswith(
                ("http://", "https://", "mailto:", "tel:", "data:", "#")
            ):
                continue
            if target.startswith("/") or target.startswith("~"):
                continue
            if not _target_exists(target, file_dir, root):
                add(
                    "AGL-PATH-001",
                    "error",
                    number,
                    f'Link target "{target}" does not exist',
                    "Fix the path, restore the file, or remove the link.",
                )
        for match in _INLINE_CODE_RE.finditer(line):
            for token in match.group(1).split():
                cleaned = token.strip("\"'").rstrip(".,;:")
                if _looks_like_path(cleaned) and not _target_exists(cleaned, file_dir, root):
                    add(
                        "AGL-PATH-001",
                        "error",
                        number,
                        f'Path "{cleaned}" does not exist',
                        "Fix the path, restore the file, or remove the reference.",
                    )

    package_file = _nearest_file(file_dir, root, ("package.json",))
    package_scripts = (
        package_cache.setdefault(package_file, _package_scripts(package_file))
        if package_file is not None and package_cache is not None
        else (_package_scripts(package_file) if package_file is not None else None)
    )
    make_file = _nearest_file(file_dir, root, ("Makefile", "makefile", "GNUmakefile"))
    make_targets = (
        make_cache.setdefault(make_file, _make_targets(make_file))
        if make_file is not None and make_cache is not None
        else (_make_targets(make_file) if make_file is not None else set())
    )

    command_sources: list[tuple[int, str]] = [
        (number, line) for number, line, lang in code if lang in _SHELL_LANGS
    ]
    for number, line in content:
        command_sources.extend((number, code_span) for code_span in _INLINE_CODE_RE.findall(line))
    for number, text_fragment in command_sources:
        for kind, name in _command_mentions(text_fragment):
            if kind == "package":
                if package_file is None:
                    add(
                        "AGL-CMD-001",
                        "error",
                        number,
                        f'Package script "{name}" is referenced but no package.json was found',
                        "Add package.json, or update the command to match the project.",
                    )
                elif package_scripts is not None and name not in package_scripts:
                    add(
                        "AGL-CMD-001",
                        "error",
                        number,
                        f'Package script "{name}" is not defined in '
                        f"{_relative(package_file, root)}",
                        "Add the script to package.json or fix the command in the instructions.",
                    )
            elif kind == "make":
                if make_file is None:
                    add(
                        "AGL-CMD-002",
                        "error",
                        number,
                        f'Make target "{name}" is referenced but no Makefile was found',
                        "Add a Makefile target or update the instructions.",
                    )
                elif name not in make_targets:
                    add(
                        "AGL-CMD-002",
                        "error",
                        number,
                        f'Make target "{name}" is not defined in {_relative(make_file, root)}',
                        "Add the Makefile target or fix the command in the instructions.",
                    )
    return issues, tokens


def lint_files(
    files: Sequence[Path], *, root: Path, max_tokens: int = 2000
) -> tuple[list[Issue], int, int]:
    """Lint all discovered files; returns (issues, total_tokens, files_checked)."""
    issues: list[Issue] = []
    total_tokens = 0
    package_cache: dict[Path, set[str] | None] = {}
    make_cache: dict[Path, set[str]] = {}
    checked = 0
    for path in files:
        try:
            text = path.read_text(encoding="utf-8")
        except (OSError, UnicodeDecodeError):
            issues.append(
                Issue(
                    "AGL-IO-001",
                    "error",
                    _relative(path, root),
                    1,
                    "Could not read instruction file as UTF-8",
                    "Check that the file exists and is valid UTF-8.",
                )
            )
            continue
        checked += 1
        found, tokens = lint_text(
            text,
            display_path=_relative(path, root),
            file_dir=path.parent,
            root=root,
            max_tokens=max_tokens,
            package_cache=package_cache,
            make_cache=make_cache,
        )
        issues.extend(found)
        total_tokens += tokens
    return issues, total_tokens, checked
