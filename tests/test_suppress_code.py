from __future__ import annotations

from pathlib import Path

from agentlint.checks import lint_files
from agentlint.discovery import discover_files
from agentlint.suppress import line_suppressions


def write(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8")


def lint_messages(tmp_path: Path, text: str) -> list[str]:
    write(tmp_path / "AGENTS.md", text)
    files, _ = discover_files([tmp_path / "AGENTS.md"])
    issues, _, _ = lint_files(files, root=tmp_path)
    return [issue.message for issue in issues]


def test_suppressions_in_fenced_code_examples_are_ignored(tmp_path: Path) -> None:
    text = (
        "# Rules\n\n"
        "~~~markdown\n"
        "<!-- agentlint-disable -->\n"
        "~~~\n"
        "[tilde guide](docs/tilde-missing.md)\n\n"
        "```markdown\n"
        "<!-- agentlint-disable-next-line AGL-PATH-001 -->\n"
        "<!-- agentlint-disable-line AGL-PATH-001 -->\n"
        "<!-- agentlint-enable -->\n"
        "```\n"
        "[backtick guide](docs/backtick-missing.md)\n"
    )
    messages = lint_messages(tmp_path, text)
    assert any("docs/tilde-missing.md" in message for message in messages)
    assert any("docs/backtick-missing.md" in message for message in messages)
    per_line = line_suppressions(text)
    for number in (3, 4, 5, 8, 9, 10, 11, 12):
        assert per_line[number] == set()


def test_suppressions_in_inline_code_examples_are_ignored(tmp_path: Path) -> None:
    text = (
        "# Rules\n\n"
        "Use `<!-- agentlint-disable -->` in an example.\n"
        "[first](docs/first-missing.md)\n"
        "Use ``<!-- agentlint-enable -->`` with double backticks.\n"
        "[second](docs/second-missing.md)\n"
        "Use `<!-- agentlint-disable-next-line AGL-PATH-001 -->` here.\n"
        "[third](docs/third-missing.md)\n"
        "Inline `<!-- agentlint-disable-line AGL-PATH-001 -->` example with "
        "[fourth](docs/fourth-missing.md).\n"
    )
    messages = lint_messages(tmp_path, text)
    for name in (
        "docs/first-missing.md",
        "docs/second-missing.md",
        "docs/third-missing.md",
        "docs/fourth-missing.md",
    ):
        assert any(name in message for message in messages)
    per_line = line_suppressions(text)
    assert per_line[4] == set()
    assert per_line[9] == set()


def test_real_comments_still_suppress_after_inline_code_on_same_line(tmp_path: Path) -> None:
    text = (
        "# Rules\n\n"
        "See [hidden](docs/hidden.md) and `vendor/lib.js`. "
        "<!-- agentlint-disable-line AGL-PATH-001 -->\n"
        "See [shown](docs/shown.md).\n"
        "<!-- agentlint-disable-next-line AGL-PATH-001 -->\n"
        "See [skipped](docs/skipped.md).\n"
        "<!-- agentlint-disable AGL-PATH-001 -->\n"
        "See [off](docs/off.md).\n"
        "<!-- agentlint-enable AGL-PATH-001 -->\n"
        "See [on](docs/on.md).\n"
    )
    messages = "\n".join(lint_messages(tmp_path, text))
    assert "docs/hidden.md" not in messages
    assert "docs/shown.md" in messages
    assert "docs/skipped.md" not in messages
    assert "docs/off.md" not in messages
    assert "docs/on.md" in messages


def test_unmatched_backtick_does_not_hide_a_real_comment(tmp_path: Path) -> None:
    text = (
        "# Rules\n\n"
        "A ` stray backtick before [hidden](docs/hidden.md). "
        "<!-- agentlint-disable-line AGL-PATH-001 -->\n"
    )
    assert lint_messages(tmp_path, text) == []
