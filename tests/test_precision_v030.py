"""Tests for v0.3.0 path, command, token, and duplicate false-positive fixes."""

from __future__ import annotations

from pathlib import Path

from agentlint.checks import lint_files
from agentlint.discovery import discover_files


def write(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8")


def lint(root: Path, *, max_tokens: int = 2000):
    files, _ = discover_files([root])
    issues, _, _ = lint_files(files, root=root, max_tokens=max_tokens)
    return issues


def test_placeholder_and_example_paths_are_ignored(tmp_path: Path) -> None:
    write(
        tmp_path / "AGENTS.md",
        "# Naming & Examples\n\n"
        "- Place files in `path/to/widget.ts` or `foo.test.ts`.\n"
        "- Use `kebab-case.ts`, `example.py`, `YourService.node.ts`, `name.test.ts`.\n"
        "- Daily notes go in `memory/YYYY-MM-DD.md` and imports like `./module`.\n"
        "- Multi-dot suffix ` .integration.test.ts ` is a convention.\n"
        "- Trailing quote: `'./src/real.ts';` should resolve.\n",
    )
    write(tmp_path / "src" / "real.ts", "export const x = 1;\n")
    assert lint(tmp_path) == []


def test_urls_domain_modules_and_non_path_tokens_are_ignored(tmp_path: Path) -> None:
    write(
        tmp_path / "AGENTS.md",
        "# References\n\n"
        "- Go tool: `go.uber.org/mock/mockgen` and `golang.org/x/tools`.\n"
        "- URLs: `ftp://files.example.com/a.tar.gz`, `ws://localhost:8080/ws`, `ssh://git@host/repo`.\n"
        "- Macros: `SAFE_MALLOC/CALLOC/FREE`.\n"
        "- Tailwind: `bg-black/20` and `text-white/80`.\n"
        "- Elixir arity: `calculate_total_price/2`.\n"
        "- Git branch: `claude/fix-description` and `feature/123-description`.\n",
    )
    assert lint(tmp_path) == []


def test_monorepo_workspace_paths_resolve_package_json_pnpm_go_cargo(tmp_path: Path) -> None:
    write(tmp_path / "package.json", '{"workspaces": ["apps/*", "packages/*"]}')
    write(tmp_path / "pnpm-workspace.yaml", "packages:\n  - 'services/*'\n")
    write(tmp_path / "go.work", "go 1.22\n\nuse (\n  ./go-mod-a\n)\n")
    write(tmp_path / "Cargo.toml", '[workspace]\nmembers = ["crates/*"]\n')
    write(tmp_path / "apps" / "web" / "src" / "components" / "Button.tsx", "")
    write(tmp_path / "packages" / "core" / "src" / "cli.ts", "")
    write(tmp_path / "services" / "api" / "handler.ts", "")
    write(tmp_path / "go-mod-a" / "internal" / "server.go", "")
    write(tmp_path / "crates" / "engine" / "src" / "lib.rs", "")
    write(tmp_path / "pypkg" / "pyproject.toml", '[project]\nname = "pypkg"\n')
    write(tmp_path / "pypkg" / "mypkg" / "__init__.py", "")
    write(tmp_path / "pypkg" / "mypkg" / "cli" / "decorators.py", "")
    write(
        tmp_path / "AGENTS.md",
        "# Architecture\n\n"
        "- UI components: `src/components/Button.tsx`\n"
        "- Core CLI: `src/cli.ts`\n"
        "- API handler: `handler.ts`\n"
        "- Go server: `internal/server.go`\n"
        "- Rust lib: `src/lib.rs`\n"
        "- Python decorators: `cli/decorators.py`\n",
    )
    assert lint(tmp_path) == []


def test_removed_and_deprecated_sections_skip_missing_paths(tmp_path: Path) -> None:
    write(
        tmp_path / "AGENTS.md",
        "# Project\n\n"
        "## Removed Implementations\n\n"
        "- `src/protocol/legacy_zero_copy.rs` was removed.\n"
        "- `executor_v2.rs` was replaced.\n"
        "\n## Active Files\n\n"
        "- Edit `src/missing_active.rs`.\n",
    )
    issues = lint(tmp_path)
    assert len(issues) == 1
    assert issues[0].rule_id == "AGL-PATH-001"
    assert "src/missing_active.rs" in issues[0].message


def test_generic_bare_filename_mentions_skip_path_002(tmp_path: Path) -> None:
    write(tmp_path / "a" / "SKILL.md", "# A\n")
    write(tmp_path / "b" / "SKILL.md", "# B\n")
    write(tmp_path / "a" / "package.json", "{}")
    write(tmp_path / "b" / "package.json", "{}")
    write(
        tmp_path / "AGENTS.md",
        "# Rules\n\n"
        "- Keep all `package.json` files formatted.\n"
        "- Each skill directory contains a `SKILL.md`.\n"
        "- Update `SKILL.md` directly.\n",
    )
    issues = lint(tmp_path)
    # Only the non-generic mention on line 5 should trigger AGL-PATH-002
    assert [(i.rule_id, i.line) for i in issues] == [("AGL-PATH-002", 5)]


def test_command_prose_direct_file_and_cli_binaries_ignored(tmp_path: Path) -> None:
    write(tmp_path / "package.json", '{"scripts": {"build": "tsc"}}')
    write(tmp_path / "server.ts", "")
    write(
        tmp_path / "AGENTS.md",
        "# Commands\n\n"
        "- Note: `(uses bun monorepo)` and `(pnpm ONLY, NOT npm or yarn)`.\n"
        "- Run `bun run server.ts` for dev.\n"
        "- Run `pnpm changeset` and `bun run tsc --noEmit`.\n"
        "- Run `pnpm run nonexistent-script` to fail.\n",
    )
    issues = lint(tmp_path)
    assert [(i.rule_id, i.message) for i in issues] == [
        ("AGL-CMD-001", 'Package script "nonexistent-script" is not defined in package.json')
    ]


def test_template_and_doc_files_skip_token_budget(tmp_path: Path) -> None:
    big = "# Guide\n\n" + ("word " * 600)
    write(tmp_path / "server" / "templates" / "CLAUDE.md", big)
    write(tmp_path / "docs" / "user-guide" / "agents.md", big)
    write(tmp_path / "AGENTS.md", big)
    issues = lint(tmp_path, max_tokens=100)
    token_files = [i.file for i in issues if i.rule_id == "AGL-TOKEN-001"]
    assert token_files == ["AGENTS.md"]


def test_duplicate_structural_labels_and_metadata_badges_ignored(tmp_path: Path) -> None:
    write(
        tmp_path / "AGENTS.md",
        "# Rules\n\n"
        "## Agent A\n"
        "**Capabilities**:\n"
        "**Impact: CRITICAL (2-10x improvement)**\n"
        "Version: 1.1\n"
        "Always run the full test suite before opening a PR.\n\n"
        "## Agent B\n"
        "**Capabilities**:\n"
        "**Impact: CRITICAL (2-10x improvement)**\n"
        "Version: 1.1\n"
        "Always run the full test suite before opening a PR.\n",
    )
    issues = lint(tmp_path)
    dup_issues = [i for i in issues if i.rule_id == "AGL-DUP-001"]
    assert len(dup_issues) == 1
    assert "full test suite" in dup_issues[0].message


def test_npm_dependency_subpath_imports_are_ignored(tmp_path: Path) -> None:
    write(
        tmp_path / "package.json",
        '{"devDependencies": {"vitest": "^2.0.0", "storybook": "^8.0.0"}}',
    )
    write(
        tmp_path / "AGENTS.md",
        "# Testing\n\n"
        "- Import from `vitest/browser` and `storybook/test`.\n"
        "- Missing local file: `src/missing_local.ts`.\n",
    )
    issues = lint(tmp_path)
    assert [(i.rule_id, i.message) for i in issues] == [
        ("AGL-PATH-001", 'Path "src/missing_local.ts" does not exist')
    ]


def test_bold_removed_label_skips_missing_paths(tmp_path: Path) -> None:
    write(
        tmp_path / "AGENTS.md",
        "# Notes\n\n"
        "**Removed Implementations**:\n"
        "- `executor_v2.rs`\n"
        "\n## Active\n"
        "- `src/missing_active.rs`\n",
    )
    issues = lint(tmp_path)
    assert len(issues) == 1
    assert "src/missing_active.rs" in issues[0].message


def test_template_files_skip_path_checks(tmp_path: Path) -> None:
    write(
        tmp_path / "server" / "templates" / "CLAUDE.md",
        "# Template\n\nRead `instance.json` and `research_brief.json` at runtime.\n",
    )
    assert lint(tmp_path) == []
