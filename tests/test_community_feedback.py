from __future__ import annotations

import json
from pathlib import Path

import pytest

from agentlint.checks import lint_files
from agentlint.cli import main
from agentlint.discovery import discover_files
from agentlint.models import Issue


def write(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8")


def lint(root: Path) -> list[Issue]:
    files, _ = discover_files([root])
    issues, _, _ = lint_files(files, root=root)
    return issues


def test_bare_filename_with_no_matches_is_still_missing(tmp_path: Path) -> None:
    write(tmp_path / "AGENTS.md", "# Rules\n\nUpdate `tests.yaml` when adding cases.\n")
    write(tmp_path / "src" / "app.py", "")
    issues = lint(tmp_path)
    assert [(i.rule_id, i.severity) for i in issues] == [("AGL-PATH-001", "error")]
    assert issues[0].message == 'Path "tests.yaml" does not exist'


def test_bare_filename_with_one_match_in_subdir_is_silent(tmp_path: Path) -> None:
    write(tmp_path / "AGENTS.md", "# Rules\n\nUpdate `tests.yaml` when adding cases.\n")
    write(tmp_path / "ci" / "tests.yaml", "")
    assert lint(tmp_path) == []


def test_bare_filename_with_matches_in_several_directories_is_info(tmp_path: Path) -> None:
    write(tmp_path / "AGENTS.md", "# Rules\n\nUpdate `tests.yaml` when adding cases.\n")
    for directory in ("zeta", "alpha/nested", "mid", "beta"):
        write(tmp_path / directory / "tests.yaml", "")
    issues = lint(tmp_path)
    assert [(i.rule_id, i.severity, i.line) for i in issues] == [("AGL-PATH-002", "info", 3)]
    assert issues[0].message == (
        'Bare filename "tests.yaml" matches 4 files in different directories: '
        "alpha/nested/tests.yaml, beta/tests.yaml, mid/tests.yaml, and 1 more"
    )


def test_bare_filename_next_to_instruction_file_is_ambiguous_when_duplicated(
    tmp_path: Path,
) -> None:
    write(tmp_path / "AGENTS.md", "# Rules\n\nSee `config.json`.\n")
    write(tmp_path / "config.json", "{}")
    write(tmp_path / "pkg" / "config.json", "{}")
    issues = lint(tmp_path)
    assert [(i.rule_id, i.severity) for i in issues] == [("AGL-PATH-002", "info")]
    assert issues[0].message == (
        'Bare filename "config.json" matches 2 files in different directories: '
        "config.json, pkg/config.json"
    )


def test_ambiguous_bare_filename_does_not_fail_default_gate(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    monkeypatch.chdir(tmp_path)
    write(tmp_path / "AGENTS.md", "# Rules\n\nUpdate `tests.yaml`.\n")
    write(tmp_path / "a" / "tests.yaml", "")
    write(tmp_path / "b" / "tests.yaml", "")
    assert main(["check", "."]) == 0
    assert "info AGL-PATH-002" in capsys.readouterr().out
    assert main(["check", ".", "--format", "github"]) == 0
    assert capsys.readouterr().out.startswith("::notice ")
    assert main(["check", ".", "--format", "sarif"]) == 0
    report = json.loads(capsys.readouterr().out)
    assert [r["level"] for r in report["runs"][0]["results"]] == ["note"]


def test_existing_non_ascii_paths_are_not_flagged(tmp_path: Path) -> None:
    write(
        tmp_path / "docs" / "sub" / "AGENTS.md",
        "# Правила\n\nRead `../../Notes/阅读写作/指南.md` and [заметки](../../заметки/café.md).\n",
    )
    write(tmp_path / "Notes" / "阅读写作" / "指南.md", "")
    write(tmp_path / "заметки" / "café.md", "")
    assert lint(tmp_path) == []


def test_missing_non_ascii_relative_path_is_flagged(tmp_path: Path) -> None:
    write(
        tmp_path / "docs" / "sub" / "AGENTS.md",
        "# Rules\n\nRead `../../Notes/阅读写作/missing.md`.\n",
    )
    issues = lint(tmp_path)
    assert [(i.rule_id, i.severity) for i in issues] == [("AGL-PATH-001", "error")]
    assert issues[0].message == 'Path "../../Notes/阅读写作/missing.md" does not exist'


def test_missing_non_ascii_markdown_link_is_flagged(tmp_path: Path) -> None:
    write(
        tmp_path / "AGENTS.md",
        "# Rules\n\nSee [notes](Notes/阅读写作/missing.md) and [gone](../заметки/нет.md).\n",
    )
    issues = lint(tmp_path)
    assert sorted(i.message for i in issues) == [
        'Link target "../заметки/нет.md" does not exist',
        'Link target "Notes/阅读写作/missing.md" does not exist',
    ]


def test_real_placeholders_are_still_ignored(tmp_path: Path) -> None:
    write(
        tmp_path / "AGENTS.md",
        "# Rules\n\n`path/to/file.md` `src/<name>.py` `docs/{lang}/index.md` "
        "`your_config.json` `EXAMPLE_notes.md` `src/*.py` [x](docs/....md)\n",
    )
    assert lint(tmp_path) == []


def test_config_budget_severity_and_cli_override(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    monkeypatch.chdir(tmp_path)
    write(tmp_path / "AGENTS.md", "Run tests before every change.\n")
    config = {"maxTokens": 1, "rules": {"AGL-TOKEN-001": "error"}}
    write(tmp_path / ".agentlintrc.json", json.dumps(config))
    args = ["check", ".", "--format", "json", "--fail-on", "error"]
    assert main(args) == 1
    data = json.loads(capsys.readouterr().out)
    assert data["summary"]["maxTokens"] == 1
    assert data["findings"][0]["severity"] == "error"
    assert main([*args, "--max-tokens", "2000"]) == 0
    assert json.loads(capsys.readouterr().out)["summary"]["maxTokens"] == 2000


@pytest.mark.parametrize("severity, count", [("warning", 1), ("off", 0)])
def test_config_rule_override(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
    severity: str,
    count: int,
) -> None:
    monkeypatch.chdir(tmp_path)
    write(tmp_path / "AGENTS.md", "See `src/missing.py`.\n")
    write(tmp_path / "agentlint.json", json.dumps({"rules": {"AGL-PATH-001": severity}}))
    assert main(["check", ".", "--fail-on", "error", "--format", "json"]) == 0
    assert json.loads(capsys.readouterr().out)["summary"]["warnings"] == count


@pytest.mark.parametrize(
    "config, message",
    [
        ({"rules": {"UNKNOWN": "off"}}, "UNKNOWN"),
        ({"rules": {"AGL-TOKEN-001": "warn"}}, "AGL-TOKEN-001"),
        ({"rules": []}, "rules"),
        ({"maxTokens": True}, "maxTokens"),
        ({"maxTokens": 0}, "maxTokens"),
    ],
)
def test_invalid_config(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
    config: dict[str, object],
    message: str,
) -> None:
    monkeypatch.chdir(tmp_path)
    write(tmp_path / ".agentlint.json", json.dumps(config))
    with pytest.raises(SystemExit) as exc:
        main(["check", "."])
    assert exc.value.code == 2
    assert message in capsys.readouterr().err
