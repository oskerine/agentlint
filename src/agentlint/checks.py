"""Lint rules for AGENTS.md, CLAUDE.md and SKILL.md files."""

from __future__ import annotations

import json
import os
import re
from collections.abc import Iterable, Sequence
from pathlib import Path
from urllib.parse import unquote

from .discovery import is_rule_file, strip_front_matter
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


# --- Package manager command parsing -------------------------------------------------

_PM_START_RE = re.compile(r"(?<![\w./@-])(npm|pnpm|yarn|bun)(?![\w.-])")
_PM_RUN_WORDS = {"run", "run-script"}
_PM_EXEC_WORDS = {"exec", "x", "dlx"}
_PM_VALUE_OPTIONS = {
    "--filter",
    "-F",
    "--filter-prod",
    "-C",
    "--dir",
    "--prefix",
    "--cwd",
    "--workspace",
    "--package",
    "-p",
    "--registry",
    "--userconfig",
    "--cache",
    "--loglevel",
    "--omit",
    "--include",
    "--tag",
    "--access",
    "--shell-mode",
    "-c",
    "--config",
    "--tsconfig-override",
    "--env-file",
    "--conditions",
    "--import",
    "--preload",
    "--require",
    "--loader",
    "--define",
    "-d",
    "--reporter",
    "--timeout",
    "--grep",
    "--workspace-concurrency",
    "-e",
    "--eval",
    "--print",
}
# Options whose value is a directory or package: a following "run" belongs to the
# package manager. Other value options (bun -r/--preload/--env-file ...) only take a
# value when they appear before the script name.
_PM_SCOPE_OPTIONS = {
    "--filter",
    "-F",
    "--filter-prod",
    "-C",
    "--dir",
    "--prefix",
    "--cwd",
    "--workspace",
}
_PM_TOOL_BINARIES = {
    "vitest",
    "jest",
    "eslint",
    "tsc",
    "prettier",
    "biome",
    "turbo",
    "tsx",
    "webpack",
    "vite",
    "playwright",
    "mocha",
    "rollup",
    "esbuild",
    "supabase",
    "next",
    "nx",
    "changeset",
    "changesets",
    "wrangler",
    "drizzle-kit",
    "prisma",
    "storybook",
    "astro",
    "nuxt",
    "svelte-kit",
    "cypress",
    "knip",
    "oxlint",
    "oxfmt",
    "typedoc",
    "tsup",
    "unbuild",
    "tsdown",
    "rimraf",
    "concurrently",
    "husky",
    "lint-staged",
    "swc",
    "babel",
    "nodemon",
    "pm2",
    "serve",
}
_PM_PROSE_WORDS = {
    "or",
    "and",
    "not",
    "only",
    "monorepo",
    "monorepos",
    "repo",
    "repos",
    "project",
    "projects",
    "package",
    "packages",
    "workspace",
    "workspaces",
    "instead",
    "here",
    "too",
    "also",
    "for",
    "with",
    "to",
    "from",
    "in",
    "on",
    "is",
    "are",
    "will",
    "can",
    "should",
    "must",
    "if",
    "when",
    "that",
    "this",
    "it",
    "as",
    "by",
    "at",
    "of",
    "the",
    "a",
    "an",
    "over",
    "vs",
    "versus",
    "rather",
    "than",
    "still",
    "just",
    "never",
    "always",
    "scripts",
    "script",
    "commands",
    "command",
    "cli",
    "tool",
    "tools",
    "manager",
    "lockfile",
    "lock",
    "cache",
    "store",
    "registry",
    "version",
}
_PM_PROSE_BEFORE_RE = re.compile(
    r"\b(?:uses?|using|prefer|with|via|from|not|or|and|for|like|vs\.?|versus|over|instead\s+of|only)\s+$",
    re.IGNORECASE,
)
_PM_EXTRA_BUILTINS = {
    "upgrade",
    "env",
    "setup",
    "self-update",
    "workspaces",
    "workspace",
    "down",
    "uninstall",
    "dist-tag",
    "dist-tags",
    "pm",
    "pkg",
    "root",
    "bin",
    "bugs",
    "docs",
    "repo",
    "home",
    "owner",
    "team",
    "star",
    "unpublish",
    "deprecate",
    "licenses",
    "completion",
    "doctor",
    "install-test",
    "it",
    "run",
    "run-script",
    "test",
    "start",
    "stop",
    "restart",
}
_SCRIPT_FILE_EXT_RE = re.compile(
    r"\.(?:[cm]?[jt]sx?|py|rb|sh|bash|json|wasm)$",
    re.IGNORECASE,
)


def _split_command_segments(text: str) -> list[str]:
    return re.split(r"&&|\|\||[;|]", text)


def _package_script_from_tokens(tokens: list[str]) -> str | None:
    """Return the script name invoked by a package manager command, if any."""
    index = 0
    saw_run = False
    while index < len(tokens):
        token = tokens[index]
        if token.startswith("-") and token != "-":
            name = token.split("=", 1)[0]
            takes_value = name in _PM_VALUE_OPTIONS and (not saw_run or name in _PM_SCOPE_OPTIONS)
            if "=" not in token and takes_value and index + 1 < len(tokens):
                index += 2
            else:
                index += 1
            continue
        if token in _PM_RUN_WORDS and not saw_run:
            saw_run = True
            index += 1
            continue
        break
    if index >= len(tokens):
        return None
    name = tokens[index]
    lowered = name.lower()
    if lowered in _PM_TOOL_BINARIES:
        return None
    if not saw_run:
        if lowered in _PM_EXEC_WORDS:
            return None
        if lowered in _PACKAGE_BUILTINS and lowered not in {"test", "start", "stop", "restart"}:
            return None
        if lowered in _PM_EXTRA_BUILTINS and lowered not in {"test", "start", "stop", "restart"}:
            return None
        if lowered in _PM_PROSE_WORDS or (name.isupper() and len(name) >= 2 and name.isalpha()):
            return None
    if any(tok.split("=", 1)[0] in {"-e", "--eval", "--print", "-p"} for tok in tokens[:index]):
        # bun -e/--print evaluate inline code; the remaining words are program text.
        return None
    if name.startswith(("-", "~", "/", "$")) or name in {".", ".."}:
        return None
    if any(ch in name for ch in "<>{}[]*$|"):
        return None
    if "..." in name or "\u2026" in name or "YOUR_" in name or "EXAMPLE_" in name:
        return None
    if name.endswith(("-", ":", "/", ".")):
        return None
    if _SCRIPT_FILE_EXT_RE.search(name):
        return None
    if "/" in name and name.startswith("./"):
        return None
    if not re.match(r"^[A-Za-z_][A-Za-z0-9_:@./-]*$", name):
        return None
    return name


def _package_mentions(text: str) -> Iterable[str]:
    for segment in _split_command_segments(text):
        for match in _PM_START_RE.finditer(segment):
            before = segment[: match.start()]
            rest = segment[match.end() :]
            if not rest[:1].isspace():
                # e.g. "pnpm@10.33.2" or "npm-run-all" is not a package manager invocation.
                continue
            first_word = (
                rest.split()[0].strip("\"'()\u0060").rstrip(",\u0060") if rest.split() else ""
            )
            if first_word not in _PM_RUN_WORDS and _PM_PROSE_BEFORE_RE.search(before):
                continue
            tokens = []
            for raw in rest.split():
                if raw[:1] in ('"', "'", "\u201c", "\u2018"):
                    # A quoted phrase (e.g. npm "markdown checker") is a search, not a script.
                    tokens.append("\u0000")
                    continue
                tok = raw.strip("\"'()\u0060").rstrip(",\u0060")
                if tok:
                    tokens.append(tok)
            name = _package_script_from_tokens(tokens)
            if name is not None:
                yield name


# --- Path reference filtering ---------------------------------------------------------

_GIT_REF_RE = re.compile(
    r"^(?:(?:origin|upstream|remotes?)/[\w./@+-]+|refs/(?:heads|tags|remotes|pull)/.*|"
    r"HEAD(?:[~^]\d*)*|[\w.-]+\.{2,3}[\w./-]+)$"
)
_EXTRA_SLASH_PHRASES = {
    "try/except",
    "try/catch",
    "try/finally",
    "if/else",
    "async/await",
    "stdin/stdout",
    "stdout/stderr",
    "stdin/stdout/stderr",
    "get/set",
    "serialize/deserialize",
    "request/response",
    "ipv4/ipv6",
    "utf-8/ascii",
    "utf8/ascii",
    "arm64/amd64",
    "amd64/arm64",
    "x86/x64",
    "x64/x86",
    "macos/linux",
    "linux/macos",
    "windows/linux",
    "linux/windows",
    "prod/staging",
    "staging/prod",
    "dev/prod",
    "prod/dev",
    "light/dark",
    "dark/light",
    "frontend/backend",
    "client/server",
}
_LINE_SUFFIX_RE = re.compile(r":\d+(?:-\d+)?$")
_PLACEHOLDER_RE = re.compile(
    r"(?:<[^>]*>|\{[^}]*\}|\[[^\]]*\]|\*|\.{3}|\u2026|(?:^|[/_.-])(?:YOUR|EXAMPLE)[_.-]"
    r"|(?:^|/)path/to/|:|\\|\$)",
    re.IGNORECASE,
)
_BARE_EXT_RE = re.compile(r"^\.[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)+$|^\.[A-Za-z0-9]+$")
_URL_SCHEME_PREFIXES = (
    "http://",
    "https://",
    "ftp://",
    "ws://",
    "wss://",
    "ssh://",
    "git://",
    "file://",
    "mailto:",
    "tel:",
    "data:",
)
_PLACEHOLDER_PATH_RE = re.compile(
    r"(?:^path/to(?:/|$)|\b(?:YYYY|MM|DD)[-_](?:MM|DD|YYYY)\b|"
    r"^\./(?:module|file|example|component|service|utils?)$)",
    re.IGNORECASE,
)
_PLACEHOLDER_STEM_RE = re.compile(
    r"^(?:foo|bar|baz|qux|example|sample|demo|dummy|placeholder|template|"
    r"kebab-case|snake_case|camel-?case|pascal-?case|"
    r"my[-_]?(?:file|app|module|component|service|plugin|test|script|package)|"
    r"your[-_]?(?:file|app|module|component|service|plugin|test|script|package)|"
    r"name|filename|specific_test|newcommand)(?:\.[A-Za-z0-9_-]+)*$",
    re.IGNORECASE,
)
_PLACEHOLDER_PASCAL_RE = re.compile(r"^(?:Your|My)[A-Z][A-Za-z0-9]*(?:\.[A-Za-z0-9_-]+)*$")
_DOMAIN_MODULE_RE = re.compile(
    r"^[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:com|org|net|io|dev|app|ai|co|edu|gov|gg|me|in|xyz|sh|rs|uk|de|fr|jp|cn|cloud|tech|tools|pkg)/",
    re.IGNORECASE,
)
_ALL_CAPS_SLASH_RE = re.compile(r"^[A-Z0-9_]{2,}(?:/[A-Z0-9_]{2,})+$")
_TAILWIND_OPACITY_RE = re.compile(
    r"^(?:bg|text|border|ring|fill|stroke|from|via|to|divide|outline|shadow|"
    r"accent|caret|decoration|placeholder)-[a-z0-9-]+/\d{1,3}$"
)
_ARITY_RE = re.compile(r"^[a-z_][a-z0-9_?!]*/\d{1,2}$")
_BRANCH_PREFIXES = {
    "feature",
    "feat",
    "fix",
    "bugfix",
    "hotfix",
    "chore",
    "release",
    "claude",
    "codex",
    "copilot",
    "cursor",
    "devin",
    "agent",
    "ci",
    "docs",
    "refactor",
    "test",
    "perf",
    "wip",
}
_REMOVED_HEADING_RE = re.compile(
    r"\b(?:removed|deleted|deprecated|legacy\s+files?|changelog|migration\s+history)\b",
    re.IGNORECASE,
)
_GENERIC_BARE_AFTER_RE = re.compile(
    r"^\s*(?:\x60|\*|_)*\s*(?:files?|configs?|manifests?|templates?|entries|directories|folders)\b",
    re.IGNORECASE,
)
_GENERIC_BARE_BEFORE_RE = re.compile(
    r"\b(?:each|every|any|a|an|root|appropriate|new|create|creating|per[-\s]+\w+)\s+(?:\x60|\*|_)*$",
    re.IGNORECASE,
)
_TEMPLATE_DIR_NAMES = {"templates", "template", "archetypes", "scaffolds", "boilerplates"}
_DOC_DIR_NAMES = {"docs", "doc", "documentation", "user-guide", "user-guide-zh"}
_DUP_METADATA_RE = re.compile(
    r"^(?:impact|version|placeholders|status|priority|category|severity|"
    r"author|license|owner|stage|phase|type|tags|level)\s*:",
    re.IGNORECASE,
)
_PROJECT_MANIFESTS = {
    "package.json",
    "pyproject.toml",
    "Cargo.toml",
    "go.mod",
    "pom.xml",
    "build.gradle",
    "build.gradle.kts",
    "setup.py",
}
_NEGATED_BEFORE_RE = re.compile(
    r"(?:\bno\b|\bwithout\b|\bnot\s+(?:use|using|have|create|need)\b|"
    r"\b(?:doesn['\u2019]t|does\s+not|don['\u2019]t|do\s+not|never)\s+"
    r"(?:use|uses|have|has|create|need|include|ship|contain|require)\b|"
    r"\bavoid\s+(?:creating|adding)\b)[^.;!?]*$",
    re.IGNORECASE,
)
_NEGATED_AFTER_RE = re.compile(
    r"^[^.;!?]*?\b(?:does\s+not\s+exist|doesn['\u2019]t\s+exist|is\s+(?:absent|missing)|"
    r"not\s+(?:present|created|needed|required)|may\s+not\s+exist|might\s+not\s+exist)\b",
    re.IGNORECASE,
)
_GITHUB_CONTEXT_RE = re.compile(
    r"(?:github\.com/|\buses:|\bgithub:|\brepositor(?:y|ies)\b|\brepos?\b|\bgithub\b|"
    r"\bgh\s+(?:repo|api|pr|issue)|\bfork(?:s|ed)?\b|\bremote\b)",
    re.IGNORECASE,
)
_PATH_LIKE_FIRST_SEGMENTS = {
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
    "crates",
    "components",
    "pages",
    "fixtures",
    "spec",
    "specs",
    "e2e",
    "styles",
    "hooks",
    "utils",
    "shared",
    "common",
    "core",
    "data",
    "images",
    "locale",
    "locales",
    "migrations",
    "plugins",
    "services",
    "site",
    "source",
    "templates",
    "themes",
    "vendor",
    ".github",
    ".changeset",
}
_REPO_INDEX_SKIP = {
    ".git",
    "node_modules",
    "dist",
    "build",
    "__pycache__",
    ".venv",
    "venv",
    "vendor",
}


class RepoIndex:
    """Lazy index of file basenames and package scripts / make targets across the repo."""

    def __init__(self, root: Path) -> None:
        self.root = root
        self._basenames: dict[str, list[str]] | None = None
        self._nested_scripts: set[str] | None = None
        self._has_package: bool | None = None
        self._nested_targets: set[str] | None = None
        self._workspace_roots: list[Path] | None = None
        self._package_deps: set[str] | None = None

    def _walk(self) -> Iterable[tuple[Path, list[str], list[str]]]:
        for current, dirnames, filenames in os.walk(self.root, followlinks=False):
            dirnames[:] = [d for d in dirnames if d not in _REPO_INDEX_SKIP]
            yield Path(current), dirnames, filenames

    def _index_basenames(self) -> dict[str, list[str]]:
        if self._basenames is None:
            found: dict[str, list[str]] = {}
            for current, _dirs, filenames in self._walk():
                for filename in filenames:
                    found.setdefault(filename, []).append(_relative(current / filename, self.root))
            for paths in found.values():
                paths.sort()
            self._basenames = found
        return self._basenames

    def has_basename(self, name: str) -> bool:
        return name in self._index_basenames()

    def basename_paths(self, name: str) -> list[str]:
        """Sorted repo-relative paths of every indexed file named ``name``."""
        return list(self._index_basenames().get(name, []))

    def _scan_manifests(self) -> None:
        scripts: set[str] = set()
        deps: set[str] = set()
        targets: set[str] = set()
        has_package = False
        for current, _dirs, filenames in self._walk():
            if "package.json" in filenames:
                has_package = True
                pkg_path = current / "package.json"
                found = _package_scripts(pkg_path)
                if found:
                    scripts.update(found)
                try:
                    data = json.loads(pkg_path.read_text(encoding="utf-8"))
                    if isinstance(data, dict):
                        for field in (
                            "dependencies",
                            "devDependencies",
                            "peerDependencies",
                            "optionalDependencies",
                        ):
                            block = data.get(field)
                            if isinstance(block, dict):
                                deps.update(k.lower() for k in block if isinstance(k, str))
                except (OSError, ValueError):
                    pass
            for filename in filenames:
                if filename in ("Makefile", "makefile", "GNUmakefile") or filename.endswith(".mk"):
                    targets.update(_make_targets(current / filename, self.root))
        self._nested_scripts = scripts
        self._package_deps = deps
        self._has_package = has_package
        self._nested_targets = targets

    @property
    def nested_scripts(self) -> set[str]:
        if self._nested_scripts is None:
            self._scan_manifests()
        return self._nested_scripts or set()

    @property
    def package_dependencies(self) -> set[str]:
        if self._package_deps is None:
            self._scan_manifests()
        return self._package_deps or set()

    @property
    def has_any_package(self) -> bool:
        if self._has_package is None:
            self._scan_manifests()
        return bool(self._has_package)

    @property
    def nested_make_targets(self) -> set[str]:
        if self._nested_targets is None:
            self._scan_manifests()
        return self._nested_targets or set()

    def _expand_workspace_globs(self, patterns: Sequence[str], out: set[Path]) -> None:
        for raw in patterns:
            pat = raw.strip().strip("\"'").lstrip("./").rstrip("/")
            if not pat or pat.startswith("!"):
                continue
            if any(ch in pat for ch in "*?["):
                try:
                    for match in self.root.glob(pat):
                        if match.is_dir():
                            out.add(match)
                except (OSError, ValueError):
                    continue
            else:
                candidate = self.root / pat
                if _is_dir(candidate):
                    out.add(candidate)

    def _declared_workspace_roots(self) -> set[Path]:
        found: set[Path] = set()
        pkg = self.root / "package.json"
        if pkg.is_file():
            try:
                data = json.loads(pkg.read_text(encoding="utf-8"))
                ws = data.get("workspaces")
                if isinstance(ws, list):
                    self._expand_workspace_globs([x for x in ws if isinstance(x, str)], found)
                elif isinstance(ws, dict) and isinstance(ws.get("packages"), list):
                    self._expand_workspace_globs(
                        [x for x in ws["packages"] if isinstance(x, str)], found
                    )
            except (OSError, ValueError, TypeError):
                pass
        pnpm_ws = self.root / "pnpm-workspace.yaml"
        if pnpm_ws.is_file():
            try:
                in_packages = False
                patterns: list[str] = []
                for raw_line in pnpm_ws.read_text(encoding="utf-8", errors="ignore").splitlines():
                    stripped = raw_line.strip()
                    if not stripped or stripped.startswith("#"):
                        continue
                    if stripped.startswith("packages:"):
                        in_packages = True
                        continue
                    if in_packages:
                        if raw_line[:1].isspace() or stripped.startswith("-"):
                            if stripped.startswith("-"):
                                patterns.append(stripped[1:].strip())
                        else:
                            in_packages = False
                self._expand_workspace_globs(patterns, found)
            except OSError:
                pass
        go_work = self.root / "go.work"
        if go_work.is_file():
            try:
                in_use = False
                for raw_line in go_work.read_text(encoding="utf-8", errors="ignore").splitlines():
                    stripped = raw_line.split("//", 1)[0].strip()
                    if not stripped:
                        continue
                    if stripped.startswith("use ("):
                        in_use = True
                        continue
                    if in_use:
                        if stripped == ")":
                            in_use = False
                            continue
                        self._expand_workspace_globs([stripped], found)
                    elif stripped.startswith("use "):
                        self._expand_workspace_globs([stripped[4:].strip()], found)
            except OSError:
                pass
        cargo = self.root / "Cargo.toml"
        if cargo.is_file():
            try:
                text = cargo.read_text(encoding="utf-8", errors="ignore")
                ws_match = re.search(r"\[workspace\](.*?)(?:\n\[|\Z)", text, re.DOTALL)
                if ws_match:
                    mem_match = re.search(r"members\s*=\s*\[(.*?)\]", ws_match.group(1), re.DOTALL)
                    if mem_match:
                        members = re.findall(r'["\x27]([^"\x27]+)["\x27]', mem_match.group(1))
                        self._expand_workspace_globs(members, found)
            except OSError:
                pass
        return found

    def workspace_roots(self) -> list[Path]:
        if self._workspace_roots is None:
            roots: set[Path] = self._declared_workspace_roots()
            for current, dirnames, filenames in self._walk():
                if any(name in _PROJECT_MANIFESTS for name in filenames):
                    roots.add(current)
                    if "src" in dirnames:
                        roots.add(current / "src")
                    if "pyproject.toml" in filenames or "setup.py" in filenames:
                        for sub in dirnames:
                            sub_dir = current / sub
                            if (sub_dir / "__init__.py").is_file():
                                roots.add(sub_dir)
                            if sub == "src":
                                try:
                                    for entry in sub_dir.iterdir():
                                        if entry.is_dir() and (entry / "__init__.py").is_file():
                                            roots.add(entry)
                                except OSError:
                                    pass
            for ws in list(roots):
                if _is_dir(ws / "src"):
                    roots.add(ws / "src")
            self._workspace_roots = sorted(roots, key=lambda p: str(p))
        return self._workspace_roots


def _is_git_ref(value: str) -> bool:
    return bool(_GIT_REF_RE.match(value))


def _is_placeholder(value: str, *, is_link: bool = False) -> bool:
    if _PLACEHOLDER_RE.search(value):
        return True
    if is_link:
        return False
    if _PLACEHOLDER_PATH_RE.search(value):
        return True
    cleaned = value.split("#", 1)[0].split("?", 1)[0]
    cleaned = re.sub(r":\d+(?:-\d+)?$", "", cleaned)
    basename = cleaned.rsplit("/", 1)[-1]
    return bool(_PLACEHOLDER_STEM_RE.match(basename) or _PLACEHOLDER_PASCAL_RE.match(basename))


def _is_template_file(display_path: str) -> bool:
    parts = [p for p in display_path.replace("\\", "/").split("/") if p]
    if len(parts) < 2:
        return False
    return bool({p.lower() for p in parts[:-1]} & _TEMPLATE_DIR_NAMES)


def _is_template_or_doc_file(display_path: str) -> bool:
    if _is_template_file(display_path):
        return True
    parts = [p for p in display_path.replace("\\", "/").split("/") if p]
    if len(parts) < 2:
        return False
    dirs = {p.lower() for p in parts[:-1]}
    return parts[-1] == "agents.md" and bool(dirs & _DOC_DIR_NAMES)


def _is_generic_bare_mention(line: str, start: int, end: int) -> bool:
    before = line[:start]
    after = line[end:]
    before = re.split(r"[.;!?]\s", before)[-1]
    return bool(_GENERIC_BARE_AFTER_RE.search(after) or _GENERIC_BARE_BEFORE_RE.search(before))


def _skip_duplicate_line(line: str) -> bool:
    plain = _plain(line)
    if plain.endswith(":"):
        return True
    return bool(_DUP_METADATA_RE.match(plain) and len(plain.split()) <= 8)


def _is_extra_slash_phrase(value: str) -> bool:
    return value.lower() in _EXTRA_SLASH_PHRASES


def _is_bare_extension(value: str) -> bool:
    return bool(_BARE_EXT_RE.match(value))


def _mention_negated(line: str, start: int, end: int, previous: str = "") -> bool:
    before = line[:start]
    after = line[end:]
    # Restrict to the current clause (split on sentence punctuation followed by space).
    before = re.split(r"[.;!?]\s", before)[-1]
    if previous and not before.strip(" \t-*+>('`"):
        # The mention opens the line; a negation may end the previous line.
        before = re.split(r"[.;!?]\s", previous)[-1] + " " + before
    return bool(_NEGATED_BEFORE_RE.search(before) or _NEGATED_AFTER_RE.search(after))


def _is_dir(path: Path) -> bool:
    try:
        return path.is_dir()
    except OSError:
        return False


def _github_repo_reference(
    value: str, line: str, file_dir: Path, root: Path, is_link: bool
) -> bool:
    """Return True when a two-segment token looks like a GitHub owner/repo, not a path."""
    if is_link or value.startswith(("./", "../")):
        return False
    parts = value.split("/")
    if len(parts) != 2 or not all(parts):
        return False
    first, second = parts
    if first.lower() in _PATH_LIKE_FIRST_SEGMENTS:
        return False
    for base in (file_dir, root):
        if _is_dir(base / first):
            return False
    if "github.com/" + value in line or "`" + value + "`](http" in line:
        return True
    if "." in second and not _PATH_EXT_RE.search(second):
        # Domains such as ghcr.io/owner are not local paths.
        return True
    if _GITHUB_CONTEXT_RE.search(line):
        return True
    # GitHub owners are frequently capitalised; directories in repos rarely are.
    return any(ch.isupper() for ch in first)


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
    prefix = plain[: match.start()].replace("\u2019", "'")
    return "neg" if _NEGATION_RE.search(prefix) else "pos"


def _directive(line: str) -> tuple[str, str] | None:
    plain = _plain(line).replace("\u2019", "'")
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
    if value.startswith(_URL_SCHEME_PREFIXES) or value.startswith(("#", "@")):
        return False
    if any(ch in value for ch in "*?<>{}[]()|$="):
        return False
    if value.startswith(("~", "/")) or value.startswith("-"):
        return False
    value = _LINE_SUFFIX_RE.sub("", value)
    if not value:
        return False
    if is_slash_phrase(value):
        return False
    if value.startswith(("./", "../")):
        return True
    if "/" in value and not value.endswith("/"):
        return True
    return bool(_PATH_EXT_RE.search(value))


def _target_exists(
    token: str, file_dir: Path, root: Path, repo_index: RepoIndex | None = None
) -> bool:
    target = unquote(token.strip().strip("\"'"))
    target = target.split("#", 1)[0].split("?", 1)[0]
    target = _LINE_SUFFIX_RE.sub("", target)
    if not target:
        return True
    for base in (file_dir, root):
        try:
            if (base / target).exists():
                return True
        except OSError:
            continue
    if repo_index is not None and "/" in target and not target.startswith(("./", "../")):
        for ws_root in repo_index.workspace_roots():
            try:
                if (ws_root / target).exists():
                    return True
            except OSError:
                continue
    return False


def _path_missing(
    token: str,
    file_dir: Path,
    root: Path,
    gitignore: GitIgnore,
    repo_index: RepoIndex | None = None,
) -> bool:
    if _target_exists(token, file_dir, root, repo_index):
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


_MAKE_TARGET_NAME_RE = re.compile(r"^[A-Za-z0-9_./][A-Za-z0-9_.+@/-]*$")
_MAKE_INCLUDE_RE = re.compile(r"^(?:include|-include|sinclude)\s+(.+)$")
_MAKE_ASSIGN_RE = re.compile(
    r"^(?:override\s+|export\s+|private\s+)*(?:define\b|[^\s:#=]+\s*(?::=|\?=|\+=|!=|=))"
)


def _make_rule_targets(clean: str) -> list[str]:
    if not clean or clean[0] in " \t":
        return []
    stripped = clean.strip()
    if not stripped or stripped.startswith("#"):
        return []
    if _MAKE_ASSIGN_RE.match(stripped):
        return []
    # Find the rule separator: ':' not followed by '=' and not part of ':='.
    sep = -1
    for i, ch in enumerate(stripped):
        if ch != ":":
            continue
        if stripped[i + 1 : i + 2] == "=":
            return []
        sep = i
        break
    if sep < 0:
        return []
    head = stripped[:sep].strip()
    if not head or head.startswith("define "):
        return []
    names: list[str] = []
    for word in head.split():
        if word.startswith(".") or "%" in word or "$" in word or "=" in word:
            continue
        word = word.rstrip(":")
        if _MAKE_TARGET_NAME_RE.match(word):
            names.append(word)
    return names


def _make_include_paths(base_dir: Path, root: Path, spec: str) -> list[Path]:
    paths: list[Path] = []
    for word in spec.split():
        word = word.strip("\"'")
        if not word or "$" in word:
            continue
        candidates: list[Path] = []
        if any(ch in word for ch in "*?["):
            for anchor in (base_dir, root):
                try:
                    candidates.extend(sorted(anchor.glob(word)))
                except (OSError, ValueError, NotImplementedError):
                    continue
        elif os.path.isabs(word):
            candidates.append(Path(word))
        else:
            candidates.extend([base_dir / word, root / word])
        for candidate in candidates:
            try:
                resolved = candidate.resolve()
                resolved.relative_to(root.resolve())
            except (OSError, ValueError):
                continue
            if resolved.is_file() and resolved not in paths:
                paths.append(resolved)
                if not any(ch in word for ch in "*?["):
                    break
    return paths


def _make_targets(path: Path, root: Path | None = None, _seen: set[Path] | None = None) -> set[str]:
    try:
        resolved = path.resolve()
    except OSError:
        return set()
    seen = _seen if _seen is not None else set()
    if resolved in seen:
        return set()
    seen.add(resolved)
    base_root = root if root is not None else path.parent
    try:
        text = path.read_text(encoding="utf-8")
    except (OSError, UnicodeDecodeError):
        return set()
    targets: set[str] = set()
    joined = re.sub(r"\\\r?\n[ \t]*", " ", text)
    for line in joined.splitlines():
        if line.startswith("\t"):
            continue
        clean = line.split("#", 1)[0]
        include = _MAKE_INCLUDE_RE.match(clean.strip())
        if include and not clean.startswith(" "):
            for included in _make_include_paths(path.parent, base_root, include.group(1)):
                targets.update(_make_targets(included, base_root, seen))
            continue
        targets.update(_make_rule_targets(clean))
    return targets


def _command_mentions(text: str) -> Iterable[tuple[str, str]]:
    for name in _package_mentions(text):
        yield ("package", name)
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


def _ambiguous_message(name: str, matches: Sequence[str]) -> str:
    examples = ", ".join(matches[:3])
    more = f", and {len(matches) - 3} more" if len(matches) > 3 else ""
    return (
        f'Bare filename "{name}" matches {len(matches)} files in different directories: '
        f"{examples}{more}"
    )


def _skip_path_reference(
    value: str,
    line: str,
    start: int,
    end: int,
    file_dir: Path,
    root: Path,
    previous: str = "",
) -> bool:
    cleaned = value.split("#", 1)[0]
    if _is_placeholder(value) or _is_bare_extension(cleaned):
        return True
    if cleaned.startswith(":"):
        return True
    if _is_git_ref(cleaned) or _is_extra_slash_phrase(cleaned):
        return True
    if (
        _ALL_CAPS_SLASH_RE.match(cleaned)
        or _TAILWIND_OPACITY_RE.match(cleaned)
        or _ARITY_RE.match(cleaned)
    ):
        return True
    if _DOMAIN_MODULE_RE.match(cleaned):
        first_seg = cleaned.split("/", 1)[0]
        if not _is_dir(file_dir / first_seg) and not _is_dir(root / first_seg):
            return True
    if "/" in cleaned and not cleaned.startswith(("./", "../")):
        parts = cleaned.split("/")
        if (
            len(parts) == 2
            and parts[0].lower() in _BRANCH_PREFIXES
            and not _PATH_EXT_RE.search(parts[1])
            and not _is_dir(file_dir / parts[0])
            and not _is_dir(root / parts[0])
        ):
            return True
    if _mention_negated(line, start, end, previous):
        return True
    return _github_repo_reference(cleaned, line, file_dir, root, False)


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
    repo_index: RepoIndex | None = None,
) -> tuple[list[Issue], int]:
    """Lint one instruction file and return findings and its estimated token count."""
    issues: list[Issue] = []
    seen_findings: set[tuple[str, int, str]] = set()
    ignore = gitignore if gitignore is not None else GitIgnore(root)
    index = repo_index if repo_index is not None else RepoIndex(root)

    def add(rule: str, severity: str, line: int, message: str, fix: str) -> None:
        key = (rule, line, message)
        if key in seen_findings:
            return
        seen_findings.add(key)
        issues.append(Issue(rule, severity, display_path, line, message, fix))

    content, code = _in_fenced_blocks(text)
    tokens = estimate_tokens(text)
    if tokens > max_tokens and not _is_template_or_doc_file(display_path):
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
        if len(normalized) >= 12 and not _skip_duplicate_line(line):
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

    previous_lines: dict[int, str] = {}
    last_number = -10
    last_line = ""
    for number, line in content:
        previous_lines[number] = last_line if number == last_number + 1 else ""
        last_number, last_line = number, line

    is_template = _is_template_file(display_path)
    path_heading_stack: list[tuple[int, str]] = []
    in_removed_bold = False
    for number, line in content:
        if is_template:
            continue
        stripped_line = line.strip()
        heading = _HEADING_RE.match(stripped_line)
        if heading:
            level = len(heading.group(1))
            title = heading.group(2).strip()
            while path_heading_stack and path_heading_stack[-1][0] >= level:
                path_heading_stack.pop()
            path_heading_stack.append((level, title))
            in_removed_bold = False
            continue
        if stripped_line.startswith("**") and stripped_line.rstrip(":").endswith("**"):
            in_removed_bold = bool(_REMOVED_HEADING_RE.search(stripped_line))
        in_removed_section = in_removed_bold or any(
            _REMOVED_HEADING_RE.search(h) for _, h in path_heading_stack
        )
        for match in _LINK_RE.finditer(line):
            raw_target = match.group(1).strip()
            if raw_target.startswith("<"):
                target = raw_target[1:].split(">", 1)[0]
            else:
                target = raw_target.split()[0] if raw_target else ""
            if not target or target.startswith(_URL_SCHEME_PREFIXES) or target.startswith("#"):
                continue
            if target.startswith("/") or target.startswith("~"):
                continue
            path = _LINE_SUFFIX_RE.sub("", target)
            if (
                not in_removed_section
                and not _is_placeholder(path, is_link=True)
                and _path_missing(path, file_dir, root, ignore, index)
            ):
                add(
                    "AGL-PATH-001",
                    "error",
                    number,
                    f'Link target "{target}" does not exist',
                    "Fix the path, restore the file, or remove the link.",
                )
        for match in _INLINE_CODE_RE.finditer(line):
            span_start = match.start(1)
            for token_match in re.finditer(r"\S+", match.group(1)):
                token = token_match.group(0)
                reference = token.strip("\"'").rstrip(".,;:").strip("\"'")
                cleaned = _LINE_SUFFIX_RE.sub("", reference)
                if ":" in cleaned or not _looks_like_path(cleaned):
                    continue
                offset = span_start + token_match.start() + token.find(reference)
                if _skip_path_reference(
                    cleaned,
                    line,
                    offset,
                    offset + len(reference),
                    file_dir,
                    root,
                    previous_lines.get(number, ""),
                ):
                    continue
                if (
                    "/" in cleaned
                    and not cleaned.startswith(("./", "../"))
                    and not _PATH_EXT_RE.search(cleaned)
                ):
                    first_seg = cleaned.split("/", 1)[0].lower()
                    if (
                        first_seg in index.package_dependencies
                        and not _is_dir(file_dir / first_seg)
                        and not _is_dir(root / first_seg)
                    ):
                        continue
                bare = "/" not in cleaned and not cleaned.startswith(".")
                matches = index.basename_paths(cleaned) if bare else []
                if len(matches) >= 2:
                    if (file_dir / cleaned).is_file():
                        continue
                    if _is_generic_bare_mention(line, offset, offset + len(cleaned)):
                        continue
                    add(
                        "AGL-PATH-002",
                        "info",
                        number,
                        _ambiguous_message(cleaned, matches),
                        "Use a path relative to the instruction file or the repository root.",
                    )
                    continue
                if not in_removed_section and _path_missing(cleaned, file_dir, root, ignore, index):
                    if bare and matches:
                        continue
                    add(
                        "AGL-PATH-001",
                        "error",
                        number,
                        f'Path "{reference}" does not exist',
                        "Fix the path, restore the file, or remove the reference.",
                    )

    package_files = _ancestor_package_files(file_dir, root)
    package_file = package_files[0] if package_files else None
    package_scripts = _merged_package_scripts(package_files, package_cache)
    make_file = _nearest_file(file_dir, root, ("Makefile", "makefile", "GNUmakefile"))
    make_targets = (
        make_cache.setdefault(make_file, _make_targets(make_file, root))
        if make_file is not None and make_cache is not None
        else (_make_targets(make_file, root) if make_file is not None else set())
    )

    command_sources: list[tuple[int, str]] = [
        (number, line) for number, line, lang in code if lang in _SHELL_LANGS
    ]
    for number, line in content:
        command_sources.extend((number, code_span) for code_span in _INLINE_CODE_RE.findall(line))
    for number, text_fragment in command_sources:
        for kind, name in _command_mentions(text_fragment):
            if kind == "package":
                if name in index.nested_scripts:
                    continue
                if package_file is None and index.has_any_package:
                    add(
                        "AGL-CMD-001",
                        "error",
                        number,
                        f'Package script "{name}" is not defined in any package.json',
                        "Add the script to package.json or fix the command in the instructions.",
                    )
                elif package_file is None:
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
                if name in make_targets or name in index.nested_make_targets:
                    continue
                if make_file is None and not index.nested_make_targets:
                    add(
                        "AGL-CMD-002",
                        "error",
                        number,
                        f'Make target "{name}" is referenced but no Makefile was found',
                        "Add a Makefile target or update the instructions.",
                    )
                elif make_file is None:
                    add(
                        "AGL-CMD-002",
                        "error",
                        number,
                        f'Make target "{name}" is not defined in any Makefile',
                        "Add the Makefile target or fix the command in the instructions.",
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
    repo_index = RepoIndex(root)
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
        if is_rule_file(path):
            text = strip_front_matter(text)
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
            repo_index=repo_index,
        )
        issues.extend(found)
        total_tokens += tokens
    return issues, total_tokens, checked
