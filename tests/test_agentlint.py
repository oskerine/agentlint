from __future__ import annotations

import json
from pathlib import Path

import pytest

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
