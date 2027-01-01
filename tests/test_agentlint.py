from __future__ import annotations

import json
from pathlib import Path

import pytest

from agentlint import __version__
from agentlint.checks import lint_files, lint_text
from agentlint.cli import main
from agentlint.discovery import discover_files
from agentlint.models import Issue
from agentlint.render import render_github


def write(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8")


def test_clean_repo_has_no_findings(tmp_path: Path) -> None:
    write(
        tmp_path / "AGENTS.md",
        "# Rules\n\n- Run `npm test` before committing.\n- Read `src/app.py` first.\n",
    )
    write(tmp_path / "src" / "app.py", "print('hi')\n")
    write(tmp_path / "package.json", json.dumps({"scripts": {"test": "pytest"}}))
    files, warnings = discover_files([tmp_path])
    assert warnings == [] and [path.name for path in files] == ["AGENTS.md"]
    issues, tokens, checked = lint_files(files, root=tmp_path)
    assert issues == []
    assert checked == 1 and tokens > 0


def test_broken_paths_links_and_commands_are_errors(tmp_path: Path) -> None:
    write(
        tmp_path / "AGENTS.md",
        "# Rules\n\nSee [the guide](docs/missing.md) and `src/missing.py`.\n\n"
        "```bash\nnpm run nope\nmake nope\n```\n",
    )
    write(tmp_path / "package.json", json.dumps({"scripts": {"test": "pytest"}}))
    write(tmp_path / "Makefile", "test:\n\techo ok\n")
    files, _ = discover_files([tmp_path / "AGENTS.md"])
    issues, _tokens, _checked = lint_files(files, root=tmp_path)
    messages = [issue.message for issue in issues]
    assert any("docs/missing.md" in message for message in messages)
    assert any("src/missing.py" in message for message in messages)
    assert any('Package script "nope"' in message for message in messages)
    assert any('Make target "nope"' in message for message in messages)
    assert {issue.severity for issue in issues} == {"error"}


def test_duplicate_headings_lines_and_conflicting_rules(tmp_path: Path) -> None:
    write(
        tmp_path / "CLAUDE.md",
        "# Rules\n# Rules\n\n"
        "- Always use tabs for indentation.\n"
        "- Never use tabs for indentation.\n"
        "- Run the test suite before every push.\n"
        "- Run the test suite before every push.\n",
    )
    files, _ = discover_files([tmp_path])
    issues, _, _ = lint_files(files, root=tmp_path)
    ids = {issue.rule_id for issue in issues}
    assert {"AGL-DUP-002", "AGL-DUP-001", "AGL-CONFLICT-001"} <= ids
    conflict = next(issue for issue in issues if issue.rule_id == "AGL-CONFLICT-001")
    assert "Always use tabs" in conflict.message and "Never use tabs" in conflict.message


def test_token_budget_warning(tmp_path: Path) -> None:
    text = "# Rules\n\n" + "Follow this long instruction carefully. " * 30 + "\n"
    write(tmp_path / "AGENTS.md", text)
    files, _ = discover_files([tmp_path])
    issues, tokens, _ = lint_files(files, root=tmp_path, max_tokens=50)
    assert tokens > 50
    assert [issue.rule_id for issue in issues if issue.rule_id == "AGL-TOKEN-001"]
    assert next(issue for issue in issues if issue.rule_id == "AGL-TOKEN-001").severity == "warning"


def test_discovery_skips_node_modules_and_finds_nested_skill(tmp_path: Path) -> None:
    write(tmp_path / "node_modules" / "pkg" / "AGENTS.md", "# Ignored\n")
    write(tmp_path / ".git" / "AGENTS.md", "# Ignored too\n")
    write(tmp_path / "skills" / "demo" / "SKILL.md", "# Skill\n")
    files, warnings = discover_files([tmp_path])
    assert warnings == []
    assert [path.relative_to(tmp_path).as_posix() for path in files] == ["skills/demo/SKILL.md"]


def test_cli_json_and_fail_on_thresholds(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    write(
        tmp_path / "AGENTS.md",
        "# Rules\n# Rules\n\n"
        "- Repeat this instruction exactly.\n"
        "- Repeat this instruction exactly.\n",
    )
    monkeypatch.chdir(tmp_path)
    code = main(["check", ".", "--format", "json"])
    assert code == 1
    data = json.loads(capsys.readouterr().out)
    assert data["summary"]["findings"] >= 2
    assert data["summary"]["errors"] == 0 and data["summary"]["warnings"] >= 2
    assert main(["check", ".", "--format", "json", "--fail-on", "error"]) == 0
    assert main(["check", ".", "--format", "json", "--fail-on", "never"]) == 0


def test_sarif_reports_rules_locations_and_fixes(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    monkeypatch.chdir(tmp_path)
    write(tmp_path / "docs #1/AGENTS.md", "# Rules\n# Rules\n\n`src/gone.py`\n`src/other.py`\n")
    args = ["check", ".", "--format", "sarif"]
    assert main([*args, "--fail-on", "never"]) == 0
    log = json.loads(capsys.readouterr().out)
    assert log["version"] == "2.1.0"
    (run,) = log["runs"]
    driver = run["tool"]["driver"]
    assert driver["name"] == "agentlint" and driver["version"] == __version__
    assert [rule["id"] for rule in driver["rules"]] == ["AGL-DUP-002", "AGL-PATH-001"]
    assert [(r["ruleId"], r["level"]) for r in run["results"]] == [
        ("AGL-DUP-002", "warning"),
        ("AGL-PATH-001", "error"),
        ("AGL-PATH-001", "error"),
    ]
    result = run["results"][1]
    assert 'Path "src/gone.py" does not exist' in result["message"]["text"]
    assert "Fix: Fix the path" in result["message"]["text"]
    location = result["locations"][0]["physicalLocation"]
    assert location["artifactLocation"]["uri"] == "docs%20%231/AGENTS.md"
    assert location["region"]["startLine"] == 4
    assert main([*args, "--fail-on", "error"]) == 1


def test_sarif_clean_run(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    monkeypatch.chdir(tmp_path)
    write(tmp_path / "AGENTS.md", "# Rules\n")
    assert main(["check", ".", "--format", "sarif"]) == 0
    run = json.loads(capsys.readouterr().out)["runs"][0]
    assert run["tool"]["driver"]["rules"] == []
    assert run["results"] == []


def test_sarif_missing_path_keeps_stdout_valid(capsys: pytest.CaptureFixture[str]) -> None:
    assert main(["check", "missing-path", "--format", "sarif", "--fail-on", "never"]) == 2
    output = capsys.readouterr()
    assert "path not found" in output.err
    assert json.loads(output.out)["runs"][0]["results"] == []


def test_github_annotations_escape_properties_and_message() -> None:
    issue = Issue("AGL-PATH-001", "error", "dir/a,b.md", 4, "Bad: 50%", "Fix it\nnow")
    annotation = render_github([issue])
    assert annotation.startswith("::error file=dir/a%2Cb.md,line=4,title=AGL-PATH-001::")
    assert "50%25" in annotation and "%0A" in annotation


def test_lint_text_direct_api_reports_relative_file() -> None:
    issues, tokens = lint_text(
        "# H\n\n`missing/file.txt`\n", display_path="AGENTS.md", file_dir=Path("."), root=Path(".")
    )
    assert tokens > 0 and any(issue.file == "AGENTS.md" for issue in issues)


def test_english_make_phrases_are_not_targets(tmp_path: Path) -> None:
    write(
        tmp_path / "AGENTS.md",
        "# Rules\n\nUse `make sure` tests pass and `make it` clear.\n\n```bash\nmake test\n```\n",
    )
    write(tmp_path / "Makefile", "lint:\n\techo ok\n")
    files, _ = discover_files([tmp_path])
    issues, _, _ = lint_files(files, root=tmp_path)
    messages = [issue.message for issue in issues]
    assert not any('Make target "sure"' in message for message in messages)
    assert not any('Make target "it"' in message for message in messages)
    assert any('Make target "test"' in message for message in messages)


def test_slash_phrases_and_generated_paths_are_not_missing(tmp_path: Path) -> None:
    write(
        tmp_path / "AGENTS.md",
        "# Rules\n\nSupport `and/or`, `read/write`, and `CI/CD`.\n"
        "See `dist/index.js`, `coverage/lcov.info` and `artifacts/out.js`.\n"
        "Keep `src/missing.py`.\n",
    )
    write(tmp_path / ".gitignore", "artifacts/\n")
    files, _ = discover_files([tmp_path])
    issues, _, _ = lint_files(files, root=tmp_path)
    messages = [issue.message for issue in issues]
    assert not any("and/or" in message for message in messages)
    assert not any("read/write" in message for message in messages)
    assert not any("CI/CD" in message for message in messages)
    assert not any("dist/index.js" in message for message in messages)
    assert not any("coverage/lcov.info" in message for message in messages)
    assert not any("artifacts/out.js" in message for message in messages)
    assert any("src/missing.py" in message for message in messages)


def test_apostrophes_in_conflict_checks(tmp_path: Path) -> None:
    def conflicts(text: str) -> list[Issue]:
        issues, _ = lint_text(text, display_path="AGENTS.md", file_dir=tmp_path, root=tmp_path)
        return [issue for issue in issues if issue.rule_id == "AGL-CONFLICT-001"]

    for word in ("Don't", "Don\u2019t"):
        found = conflicts(f"- Always run tests before merging.\n- {word} run tests before merging.")
        assert [issue.line for issue in found] == [2]
        assert word in found[0].message
        assert not conflicts(f"- {word} use tabs.\n- Use spaces.")


def test_negated_style_rules_are_consistent(tmp_path: Path) -> None:
    write(
        tmp_path / "AGENTS.md",
        "# Rules\n\n- Never use tabs for indentation.\n- Use spaces for indentation.\n",
    )
    files, _ = discover_files([tmp_path])
    issues, _, _ = lint_files(files, root=tmp_path)
    assert not any(issue.rule_id == "AGL-CONFLICT-001" for issue in issues)

    write(
        tmp_path / "CLAUDE.md",
        "# Rules\n\n- Use tabs for indentation.\n- Use spaces for indentation.\n",
    )
    files, _ = discover_files([tmp_path / "CLAUDE.md"])
    issues, _, _ = lint_files(files, root=tmp_path)
    assert any(issue.rule_id == "AGL-CONFLICT-001" for issue in issues)


def test_duplicate_headings_are_scoped_by_parent(tmp_path: Path) -> None:
    write(
        tmp_path / "AGENTS.md",
        "# Backend\n## Testing\nRun backend tests.\n\n"
        "# Frontend\n## Testing\nRun frontend tests.\n",
    )
    files, _ = discover_files([tmp_path])
    issues, _, _ = lint_files(files, root=tmp_path)
    assert not any(issue.rule_id == "AGL-DUP-002" for issue in issues)

    write(tmp_path / "CLAUDE.md", "# Backend\n## Testing\nOne.\n## Testing\nTwo.\n")
    files, _ = discover_files([tmp_path / "CLAUDE.md"])
    issues, _, _ = lint_files(files, root=tmp_path)
    assert any(issue.rule_id == "AGL-DUP-002" for issue in issues)


def test_inline_and_config_suppressions(tmp_path: Path) -> None:
    write(
        tmp_path / "AGENTS.md",
        "# Rules\n\n"
        "<!-- agentlint-disable-next-line AGL-PATH-001 -->\n"
        "See `src/missing.py`.\n"
        "See `src/also-missing.py`. <!-- agentlint-disable-line AGL-PATH-001 -->\n"
        "<!-- agentlint-disable AGL-CMD-001 -->\n"
        "Run `npm run missing-script`.\n"
        "<!-- agentlint-enable AGL-CMD-001 -->\n"
        "Still `src/visible-missing.py`.\n",
    )
    write(tmp_path / "package.json", json.dumps({"scripts": {"test": "pytest"}}))
    files, _ = discover_files([tmp_path / "AGENTS.md"])
    issues, _, _ = lint_files(files, root=tmp_path)
    messages = [issue.message for issue in issues]
    assert not any("src/missing.py" in message for message in messages)
    assert not any("src/also-missing.py" in message for message in messages)
    assert not any("missing-script" in message for message in messages)
    assert any("src/visible-missing.py" in message for message in messages)

    write(tmp_path / ".agentlint.json", json.dumps({"disable": ["AGL-PATH-001"]}))
    issues, _, _ = lint_files(files, root=tmp_path, disabled_rules={"AGL-PATH-001"})
    assert not any(issue.rule_id == "AGL-PATH-001" for issue in issues)


def test_cli_missing_path_exits_2(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    monkeypatch.chdir(tmp_path)
    assert main(["check", "does-not-exist"]) == 2
    assert "path not found" in capsys.readouterr().out


def test_cli_config_disables_rules(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    write(tmp_path / "AGENTS.md", "# Rules\n\nSee `src/missing.py`.\n")
    write(tmp_path / ".agentlint.json", json.dumps({"disable": ["AGL-PATH-001"]}))
    monkeypatch.chdir(tmp_path)
    assert main(["check", ".", "--format", "json"]) == 0
    data = json.loads(capsys.readouterr().out)
    assert data["summary"]["findings"] == 0


def test_monorepo_walks_up_to_root_package_scripts(tmp_path: Path) -> None:
    write(tmp_path / "package.json", json.dumps({"scripts": {"build": "echo root"}}))
    write(tmp_path / "packages" / "api" / "package.json", json.dumps({"scripts": {"test": "echo"}}))
    write(tmp_path / "packages" / "api" / "CLAUDE.md", "Run `npm run build`.\n")
    files, _ = discover_files([tmp_path / "packages" / "api" / "CLAUDE.md"])
    issues, _, _ = lint_files(files, root=tmp_path)
    assert issues == []


def test_non_utf8_instruction_file_is_an_error(tmp_path: Path) -> None:
    path = tmp_path / "AGENTS.md"
    path.write_bytes(b"# Rules\n\xff\xfe not utf8\n")
    files, _ = discover_files([path])
    issues, _, checked = lint_files(files, root=tmp_path)
    assert checked == 0
    assert [issue.rule_id for issue in issues] == ["AGL-IO-001"]


# --- v0.1.2 false-positive fixes -------------------------------------------------------


def lint_messages(root: Path, target: Path | None = None) -> list[str]:
    files, _ = discover_files([target or root])
    issues, _, _ = lint_files(files, root=root)
    return [issue.message for issue in issues]


def flagged(messages: list[str], needle: str) -> bool:
    return any(needle in message for message in messages)


def test_package_manager_flags_before_script_are_skipped(tmp_path: Path) -> None:
    write(
        tmp_path / "AGENTS.md",
        "```bash\n"
        "pnpm --filter web run build\n"
        "pnpm --filter=web build\n"
        "pnpm -F web test\n"
        "npm --prefix apps/web run test\n"
        "yarn --cwd packages/app run lint\n"
        "pnpm -C web build\n"
        "pnpm --dir web lint\n"
        "bun run --cwd packages/app test\n"
        "pnpm -r build\n"
        "pnpm -r --parallel lint\n"
        "pnpm --workspace web run test\n"
        "yarn --silent build\n"
        "npm run --if-present build\n"
        "pnpm --filter web run missing-one\n"
        "```\n",
    )
    scripts = {"build": "x", "test": "x", "lint": "x"}
    write(tmp_path / "package.json", json.dumps({"scripts": scripts}))
    messages = lint_messages(tmp_path)
    for bad in ('"--filter"', '"--prefix"', '"--cwd"', '"-C"', '"-r"', '"-F"', '"--dir"', '"run"'):
        assert not flagged(messages, "Package script " + bad), bad
    assert flagged(messages, 'Package script "missing-one"')
    assert sum("Package script" in m for m in messages) == 1


def test_package_manager_builtins_and_tools_are_not_scripts(tmp_path: Path) -> None:
    commands = [
        "npm install",
        "npm i",
        "pnpm add left-pad",
        "npm remove left-pad",
        "npm rm x",
        "pnpm exec tsc",
        "pnpm dlx cowsay",
        "bun x cowsay",
        "npm create vite",
        "npm init -y",
        "npm publish",
        "npm pack",
        "npm login",
        "npm whoami",
        "npm config list",
        "npm cache clean",
        "npm audit",
        "npm outdated",
        "npm update",
        "pnpm upgrade",
        "npm link",
        "npm unlink",
        "npm why x",
        "npm list",
        "npm ls",
        "npm info x",
        "npm view x",
        "npm version patch",
        "npm help",
        "pnpm patch x",
        "pnpm dedupe",
        "npm prune",
        "npm rebuild",
        "npm ci",
        "pnpm store prune",
        "bun pm ls",
        "pnpm setup",
        "pnpm -w build",
        "pnpm vitest run",
        "pnpm turbo run build",
        "bun -e 'const a = 1'",
        "pnpm@10.33.2",
        'npm "markdown checker"',
        "npm run lint, fix it",
    ]
    write(tmp_path / "AGENTS.md", "```bash\n" + "\n".join(commands) + "\n```\n")
    write(tmp_path / "package.json", json.dumps({"scripts": {"build": "x", "lint": "x"}}))
    messages = lint_messages(tmp_path)
    assert not [m for m in messages if "Package script" in m], messages


def test_package_scripts_found_in_nested_packages(tmp_path: Path) -> None:
    write(tmp_path / "AGENTS.md", "Run `pnpm --filter web build` and `npm run nope`.\n")
    write(tmp_path / "package.json", json.dumps({"scripts": {}}))
    write(tmp_path / "apps" / "web" / "package.json", json.dumps({"scripts": {"build": "x"}}))
    messages = lint_messages(tmp_path)
    assert not flagged(messages, 'Package script "build"')
    assert flagged(messages, 'Package script "nope"')


def test_git_refs_and_slash_phrases_are_not_paths(tmp_path: Path) -> None:
    tokens = [
        "origin/main",
        "origin/master",
        "upstream/main",
        "HEAD~1",
        "refs/heads/main",
        "refs/tags/v1.0",
        "origin/dev...HEAD",
        "try/except",
        "try/catch",
        "if/else",
        "async/await",
        "stdin/stdout",
        "stdout/stderr",
        "true/false",
        "yes/no",
        "on/off",
        "get/set",
        "push/pull",
        "import/export",
        "input/output",
        "client/server",
        "request/response",
        "encode/decode",
        "serialize/deserialize",
        "and/or",
        "http/https",
        "ipv4/ipv6",
        "utf-8/ascii",
        "arm64/amd64",
        "x86/x64",
        "macos/linux",
        "windows/linux",
        "prod/staging",
        "dev/prod",
        "light/dark",
        "try/finally",
    ]
    body = "# Rules\n\n" + " ".join("`" + t + "`" for t in tokens) + "\n\nSee `src/missing.py`.\n"
    write(tmp_path / "AGENTS.md", body)
    messages = lint_messages(tmp_path)
    for token in tokens:
        assert not flagged(messages, '"' + token + '"'), token
    assert flagged(messages, "src/missing.py")


def test_github_owner_repo_references_are_not_paths(tmp_path: Path) -> None:
    write(
        tmp_path / "AGENTS.md",
        "# Rules\n\n"
        "- Public repository (`octo/sample`, MIT).\n"
        "- [`octo/other-repo`](https://github.com/octo/other-repo)\n"
        "- GitHub Actions (`uses: octo/tool`).\n"
        "- Fork of `vercel/next.js`.\n"
        "- See `src/missing.py` and [gone](./foo/bar.md).\n",
    )
    messages = lint_messages(tmp_path)
    for token in ("octo/sample", "octo/other-repo", "octo/tool", "vercel/next.js"):
        assert not flagged(messages, '"' + token + '"'), token
    assert flagged(messages, "src/missing.py")
    assert flagged(messages, "./foo/bar.md")


def test_placeholder_paths_are_ignored(tmp_path: Path) -> None:
    tokens = [
        "format-<language>.txt",
        "src/<module>/index.ts",
        "docs/{name}.md",
        "src/${name}.ts",
        "docs/[slug].md",
        "src/*.py",
        "release/...",
        "your_file.py",
        "EXAMPLE_config.json",
        "lib/path/to/file.js",
        ".ts",
        ".md",
    ]
    write(tmp_path / "AGENTS.md", "# Rules\n\n" + " ".join("`" + t + "`" for t in tokens) + "\n")
    messages = lint_messages(tmp_path)
    assert not [m for m in messages if "does not exist" in m], messages


def test_negated_existence_mentions_are_ignored(tmp_path: Path) -> None:
    write(
        tmp_path / "AGENTS.md",
        "# Rules\n\n"
        "- Managed with uv, there is no `requirements.txt`.\n"
        "- There is no workspace-level `pyproject.toml` here.\n"
        "- Run without `setup.cfg` present.\n"
        "- Do not create `bar.json`.\n"
        "- The project doesn't use `setup.py`.\n"
        "- Managed with uv, there is no\n`constraints.txt`.\n"
        "- A root `CONTEXT.md` does not exist yet.\n"
        "- Do not edit `src/keep.py` by hand.\n",
    )
    messages = lint_messages(tmp_path)
    for token in (
        "requirements.txt",
        "pyproject.toml",
        "setup.cfg",
        "bar.json",
        "setup.py",
        "constraints.txt",
        "CONTEXT.md",
    ):
        assert not flagged(messages, '"' + token + '"'), (token, messages)
    assert flagged(messages, "src/keep.py")


def test_bare_filenames_found_anywhere_are_not_missing(tmp_path: Path) -> None:
    write(
        tmp_path / "AGENTS.md",
        "# Rules\n\nEdit `requirements.txt`, `Dockerfile.cfg`, `tsconfig.json` and `nowhere.txt`.\n"
        "But `docs/tsconfig.json` is explicit.\n",
    )
    write(tmp_path / "pkg" / "requirements.txt", "")
    write(tmp_path / "docker" / "Dockerfile.cfg", "")
    write(tmp_path / "apps" / "web" / "tsconfig.json", "{}")
    write(tmp_path / "node_modules" / "x" / "nowhere.txt", "")
    messages = lint_messages(tmp_path)
    for token in ("requirements.txt", "Dockerfile.cfg", '"tsconfig.json"'):
        assert not flagged(messages, token), (token, messages)
    assert flagged(messages, "nowhere.txt")
    assert flagged(messages, "docs/tsconfig.json")


def test_makefile_multi_target_includes_and_nested_makefiles(tmp_path: Path) -> None:
    write(
        tmp_path / "AGENTS.md",
        "```bash\nmake check\nmake test\nmake build\nmake lint\nmake frontend\nmake unit\n"
        "make nope\n```\n",
    )
    write(
        tmp_path / "Makefile",
        "VAR := 1\nOTHER = 2\nMORE ?= 3\nPLUS += 4\n.PHONY: check\n%.o: %.c\n\tcc $<\n"
        "check test: deps\n\techo ok\nbuild lint:\n\techo ok\ninclude Makefile.frontend\n"
        "-include missing.mk\n",
    )
    write(tmp_path / "Makefile.frontend", "frontend: install_frontend\n\techo ok\n")
    write(tmp_path / "libs" / "core" / "Makefile", "unit tests:\n\techo ok\n")
    messages = lint_messages(tmp_path)
    for name in ("check", "test", "build", "lint", "frontend", "unit"):
        assert not flagged(messages, 'Make target "' + name + '"'), (name, messages)
    assert flagged(messages, 'Make target "nope"')


def test_nested_makefile_counts_when_root_has_none(tmp_path: Path) -> None:
    write(tmp_path / "AGENTS.md", "```bash\nmake test\nmake lint\n```\n")
    write(tmp_path / "libs" / "core" / "Makefile", "test tests:\n\techo ok\n")
    messages = lint_messages(tmp_path)
    assert not flagged(messages, 'Make target "test"'), messages
    assert flagged(messages, 'Make target "lint"')
    assert not flagged(messages, "no Makefile was found")


def test_makefile_include_glob_and_cycles(tmp_path: Path) -> None:
    write(tmp_path / "AGENTS.md", "```bash\nmake alpha\nmake beta\n```\n")
    write(tmp_path / "Makefile", "include mk/*.mk\ninclude Makefile\nalpha:\n\techo\n")
    write(tmp_path / "mk" / "b.mk", "beta:\n\techo\ninclude ../Makefile\n")
    messages = lint_messages(tmp_path)
    assert not flagged(messages, 'Make target "alpha"'), messages
    assert not flagged(messages, 'Make target "beta"'), messages


def test_encoded_link_delimiters_are_part_of_the_filename(tmp_path: Path) -> None:
    file = tmp_path / "AGENTS.md"
    write(tmp_path / "docs/C#.md", "")
    write(tmp_path / "docs/index.md", "")
    write(file, "[Guide](docs/C%23.md?view=raw#intro) and [Copy](docs/index.md%3Fcopy)\n")

    issues, _, _ = lint_files([file], root=tmp_path)
    assert [issue.message for issue in issues] == [
        'Link target "docs/index.md%3Fcopy" does not exist'
    ]


def test_line_number_paths(tmp_path: Path) -> None:
    write(tmp_path / "src/app.py", "")
    write(tmp_path / ".gitignore", "artifacts/\n")
    text = (
        "[one](src/missing.py:42) [range](src/other.py:42-50)\n"
        "`src/third.py:42` `src/fourth.py:42-50`\n"
        "[ok](src/app.py:42) `src/app.py:42-50`\n"
        "[url](https://example.org:42) `src/:name.py:42` `artifacts/out.py:42`\n"
    )
    issues, _ = lint_text(text, display_path="AGENTS.md", file_dir=tmp_path, root=tmp_path)
    assert [i.line for i in issues if i.rule_id == "AGL-PATH-001"] == [1, 1, 2, 2]
