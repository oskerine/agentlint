from __future__ import annotations

import json
import shutil
import subprocess
from pathlib import Path

import pytest

from agentlint.checks import lint_files
from agentlint.cli import main
from agentlint.discovery import discover_files, is_rule_file, strip_front_matter
from agentlint.models import Issue

RULE_FILES = {
    "AGENTS.md": "# Agents\n",
    ".cursorrules": "Legacy rules\n",
    ".windsurfrules": "Windsurf rules\n",
    ".clinerules": "Cline rules\n",
    ".cursor/rules/style.mdc": "# Style\n",
    ".cursor/rules/nested/deep.mdc": "# Deep\n",
    ".cursor/rules/plain.md": "# Plain\n",
    ".cursor/rules/notes.txt": "not a rule\n",
    ".cursor/other.mdc": "outside rules\n",
    ".windsurf/rules/team.md": "# Team\n",
    ".windsurf/rules/nested/extra.md": "# Extra\n",
    ".windsurf/rules/skip.mdc": "# Not markdown\n",
    "tools/cline/.clinerules/testing.md": "# Testing\n",
    "tools/cline/.clinerules/nested/more.md": "# More\n",
    "packages/api/.cursor/rules/api.mdc": "# API\n",
    "packages/api/.cursorrules": "API legacy\n",
    "node_modules/pkg/.cursor/rules/ignored.mdc": "# Ignored\n",
    ".git/rules/.cursor/rules/ignored.mdc": "# Ignored\n",
    "dist/.windsurfrules": "Ignored\n",
    "docs/guide.md": "# Guide\n",
    "rules/loose.mdc": "# Loose\n",
}

EXPECTED = [
    ".clinerules",
    ".cursorrules",
    ".windsurfrules",
    "AGENTS.md",
    "tools/cline/.clinerules/nested/more.md",
    "tools/cline/.clinerules/testing.md",
    ".cursor/rules/plain.md",
    ".cursor/rules/style.mdc",
    ".cursor/rules/nested/deep.mdc",
    ".windsurf/rules/team.md",
    ".windsurf/rules/nested/extra.md",
    "packages/api/.cursorrules",
    "packages/api/.cursor/rules/api.mdc",
]


def write(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8")


def relative(root: Path, files: list[Path]) -> list[str]:
    return [file.relative_to(root).as_posix() for file in files]


def build_tree(root: Path) -> None:
    for name, text in RULE_FILES.items():
        write(root / name, text)


def expected_order(root: Path) -> list[str]:
    paths = [(root / name).resolve() for name in EXPECTED]
    paths.sort(key=lambda p: (str(p.parent).lower(), p.name.lower()))
    return relative(root, paths)


def lint(root: Path) -> list[Issue]:
    files, _ = discover_files([root])
    issues, _, _ = lint_files(files, root=root)
    return issues


def test_discovers_editor_rule_files(tmp_path: Path) -> None:
    build_tree(tmp_path)
    files, warnings = discover_files([tmp_path])
    assert warnings == []
    assert relative(tmp_path, files) == expected_order(tmp_path)


def test_existing_instruction_files_are_still_discovered(tmp_path: Path) -> None:
    write(tmp_path / "AGENTS.md", "# A\n")
    write(tmp_path / "CLAUDE.md", "# C\n")
    write(tmp_path / "skills" / "demo" / "SKILL.md", "# S\n")
    files, _ = discover_files([tmp_path])
    assert relative(tmp_path, files) == ["AGENTS.md", "CLAUDE.md", "skills/demo/SKILL.md"]


def test_rule_file_detection_for_front_matter() -> None:
    assert is_rule_file(".cursor/rules/a.mdc")
    assert is_rule_file("pkg/.windsurf/rules/a.md")
    assert is_rule_file(".clinerules/a.md")
    assert is_rule_file(".cursorrules")
    assert not is_rule_file("AGENTS.md")
    assert not is_rule_file("docs/guide.md")


def test_strip_front_matter_keeps_line_count() -> None:
    text = "---\ndescription: x\nglobs: y\n---\n# Body\n"
    stripped = strip_front_matter(text)
    assert stripped.splitlines()[4] == "# Body"
    assert len(stripped.splitlines()) == len(text.splitlines())
    assert "description" not in stripped
    assert strip_front_matter("# Body\n---\nx\n---\n") == "# Body\n---\nx\n---\n"
    assert strip_front_matter("---\nno closing\n") == "---\nno closing\n"


FRONT_MATTER = (
    "---\n"
    "description: Read `docs/missing-meta.md` and run `npm run missing-meta`\n"
    "globs: src/missing-glob/*.ts\n"
    "alwaysApply: false\n"
    "---\n"
)


RULE_NAMES = [
    ".cursor/rules/style.mdc",
    ".cursor/rules/style.md",
    ".cursorrules",
    ".windsurfrules",
    ".windsurf/rules/team.md",
    ".clinerules",
    ".clinerules/testing.md",
]


# The body reference `docs/missing-body.md` is on line 8 (front matter occupies lines 1-5).
MISSING_BODY_LINE = 8


@pytest.mark.parametrize("name", RULE_NAMES)
def test_front_matter_is_not_linted_and_body_lines_stay_accurate(tmp_path: Path, name: str) -> None:
    body = "# Style\n\nSee `docs/missing-body.md`.\n"
    write(tmp_path / name, FRONT_MATTER + body)
    issues = lint(tmp_path)
    messages = " ".join(issue.message for issue in issues)
    assert "missing-meta" not in messages
    assert "missing-glob" not in messages
    missing = [issue for issue in issues if "missing-body" in issue.message]
    assert len(missing) == 1
    assert missing[0].rule_id == "AGL-PATH-001"
    assert missing[0].line == MISSING_BODY_LINE
    assert missing[0].file == name


def test_front_matter_headings_do_not_count_as_duplicates(tmp_path: Path) -> None:
    text = "---\n# Style\ndescription: x\n---\n# Style\n\nKeep edits small.\n"
    write(tmp_path / ".cursor" / "rules" / "dup.mdc", text)
    issues = lint(tmp_path)
    assert not [issue for issue in issues if issue.rule_id == "AGL-DUP-002"]


def test_agents_md_front_matter_behavior_is_unchanged(tmp_path: Path) -> None:
    write(tmp_path / "AGENTS.md", "---\nSee `docs/missing-meta.md`\n---\n# A\n")
    issues = lint(tmp_path)
    assert [issue.line for issue in issues if "missing-meta" in issue.message] == [2]


def test_cli_reports_editor_rule_files(
    tmp_path: Path, capsys: pytest.CaptureFixture[str], monkeypatch: pytest.MonkeyPatch
) -> None:
    build_tree(tmp_path)
    monkeypatch.chdir(tmp_path)
    main(["check", ".", "--format", "json", "--fail-on", "never"])
    report = json.loads(capsys.readouterr().out)
    assert report["files"] == expected_order(tmp_path)


def test_node_discovers_the_same_files(tmp_path: Path) -> None:
    node = shutil.which("node")
    if node is None:
        pytest.skip("node is not installed")
    build_tree(tmp_path)
    module = (Path(__file__).resolve().parents[1] / "src/node/discovery.mjs").as_uri()
    script = (
        "import { discoverFiles } from "
        + json.dumps(module)
        + "; const { files } = discoverFiles([process.argv[1]]);"
        + " console.log(JSON.stringify(files));"
    )
    output = subprocess.run(
        [node, "--input-type=module", "-e", script, str(tmp_path)],
        check=True,
        capture_output=True,
        text=True,
    )
    node_files = [
        Path(item).relative_to(tmp_path.resolve()).as_posix() for item in json.loads(output.stdout)
    ]
    python_files, _ = discover_files([tmp_path])
    assert node_files == relative(tmp_path, python_files)
    assert node_files == expected_order(tmp_path)
