"""Lint rules for AGENTS.md, CLAUDE.md and SKILL.md files."""

from __future__ import annotations

import json
import re
from collections.abc import Iterable, Sequence
from pathlib import Path
from urllib.parse import unquote

from .ignore import GitIgnore, is_generated_or_ignored, is_slash_phrase
from .models import Issue
from .suppress import apply_suppressions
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
_MAKE_ENGLISH = {
    "a",
    "about",
    "an",
    "any",
    "available",
    "better",
    "best",
    "certain",
    "change",
    "changes",
    "clear",
    "each",
    "easier",
    "easy",
    "every",
    "for",
    "from",
    "good",
    "her",
    "him",
    "his",
    "into",
    "it",
    "its",
    "less",
    "me",
    "more",
    "my",
    "no",
    "of",
    "our",
    "out",
    "over",
    "possible",
    "progress",
    "sense",
    "some",
    "sure",
    "surely",
    "that",
    "the",
    "their",
    "them",
    "these",
    "this",
    "those",
    "to",
    "up",
    "us",
    "use",
    "with",
    "you",
    "your",
}
_NEGATION_RE = re.compile(
    r"\b(?:never|avoid|don't|do\s+not|must\s+not|should\s+not|cannot|can't)\b",
    re.I,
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


def _style_polarity(plain: str, match: re.Match[str]) -> str:
    prefix = plain[: match.start()]
    return "neg" if _NEGATION_RE.search(prefix) else "pos"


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
    if is_slash_phrase(value):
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


def _path_missing(token: str, file_dir: Path, root: Path, gitignore: GitIgnore) -> bool:
    if _target_exists(token, file_dir, root):
        return False
    return not is_generated_or_ignored(token, file_dir, root, gitignore)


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


def _ancestor_package_files(start: Path, root: Path) -> list[Path]:
    files: list[Path] = []
    current = start
    while True:
        candidate = current / "package.json"
        if candidate.is_file():
            files.append(candidate)
        if current == root or current.parent == current:
            break
        current = current.parent
    return files


def _merged_package_scripts(
    files: Sequence[Path], cache: dict[Path, set[str] | None] | None
) -> set[str] | None:
    merged: set[str] = set()
    any_valid = False
    for package_file in files:
        if cache is not None:
            scripts = cache.setdefault(package_file, _package_scripts(package_file))
        else:
            scripts = _package_scripts(package_file)
        if scripts is None:
            continue
        any_valid = True
        merged.update(scripts)
    return merged if any_valid else None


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
        target = match.group(1)
        if target.lower() in _MAKE_ENGLISH:
            continue
        yield ("make", target)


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
    gitignore: GitIgnore | None = None,
    disabled_rules: set[str] | None = None,
) -> tuple[list[Issue], int]:
    """Lint one instruction file and return findings and its estimated token count."""
    issues: list[Issue] = []
    seen_findings: set[tuple[str, int, str]] = set()
    ignore = gitignore if gitignore is not None else GitIgnore(root)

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

    seen_headings: dict[tuple[tuple[str, ...], str], int] = {}
    heading_stack: list[tuple[int, str]] = []
    seen_lines: dict[str, int] = {}
    directives: dict[str, list[tuple[str, int, str]]] = {}
    style_mentions: dict[str, list[tuple[int, str, str]]] = {}

    for number, line in content:
        stripped = line.strip()
        heading = _HEADING_RE.match(stripped)
        if heading:
            level = len(heading.group(1))
            title = re.sub(r"\s+", " ", heading.group(2)).strip().lower().rstrip(" :")
            while heading_stack and heading_stack[-1][0] >= level:
                heading_stack.pop()
            parent = tuple(item[1] for item in heading_stack)
            key = (parent, title)
            if key in seen_headings:
                add(
                    "AGL-DUP-002",
                    "warning",
                    number,
                    f'Duplicate heading "{heading.group(2).strip()}" '
                    f"(first on line {seen_headings[key]})",
                    "Merge the repeated section or give it a distinct heading.",
                )
            else:
                seen_headings[key] = number
            heading_stack.append((level, title))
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
            first_match = first_re.search(plain)
            if first_match:
                style_mentions.setdefault(first_topic, []).append(
                    (number, plain, _style_polarity(plain, first_match))
                )
            second_match = second_re.search(plain)
            if second_match:
                style_mentions.setdefault(second_topic, []).append(
                    (number, plain, _style_polarity(plain, second_match))
                )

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
        conflict: tuple[int, str, int] | None = None
        for polarity in ("pos", "neg"):
            first_hit = next((entry for entry in first_entries if entry[2] == polarity), None)
            second_hit = next((entry for entry in second_entries if entry[2] == polarity), None)
            if first_hit and second_hit:
                conflict = (first_hit[0], second_hit[1], second_hit[0])
                break
        if conflict is not None:
            first_line, second_text, second_line = conflict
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
            if _path_missing(target, file_dir, root, ignore):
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
                if _looks_like_path(cleaned) and _path_missing(cleaned, file_dir, root, ignore):
                    add(
                        "AGL-PATH-001",
                        "error",
                        number,
                        f'Path "{cleaned}" does not exist',
                        "Fix the path, restore the file, or remove the reference.",
                    )

    package_files = _ancestor_package_files(file_dir, root)
    package_file = package_files[0] if package_files else None
    package_scripts = _merged_package_scripts(package_files, package_cache)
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
    return apply_suppressions(text, issues, disabled_rules=disabled_rules), tokens


def lint_files(
    files: Sequence[Path],
    *,
    root: Path,
    max_tokens: int = 2000,
    disabled_rules: set[str] | None = None,
) -> tuple[list[Issue], int, int]:
    """Lint all discovered files; returns (issues, total_tokens, files_checked)."""
    issues: list[Issue] = []
    total_tokens = 0
    package_cache: dict[Path, set[str] | None] = {}
    make_cache: dict[Path, set[str]] = {}
    gitignore = GitIgnore(root)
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
            gitignore=gitignore,
            disabled_rules=disabled_rules,
        )
        issues.extend(found)
        total_tokens += tokens
    return issues, total_tokens, checked
