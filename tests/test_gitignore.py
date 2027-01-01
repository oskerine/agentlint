from pathlib import Path

import pytest

from agentlint.ignore import GitIgnore


@pytest.mark.parametrize(
    ("pattern", "ignored", "visible"),
    [
        ("*.log", "nested/build.log", "nested/build.logger"),
        ("docs/*.md", "docs/guide.md", "docs/sub/guide.md"),
        ("docs/**/guide.md", "docs/a/b/guide.md", "other/guide.md"),
        ("file?.txt", "sub/file1.txt", "sub/file12.txt"),
        ("/config", "./config", "sub/config"),
        ("cache/", "sub/cache/items.json", "sub/cached/items.json"),
        (r"\#draft", "#draft", "draft"),
        (r"\!keep", "!keep", "keep"),
    ],
)
def test_patterns(tmp_path: Path, pattern: str, ignored: str, visible: str) -> None:
    (tmp_path / ".gitignore").write_text(f"\n# notes\n{pattern}\n", encoding="utf-8")
    matcher = GitIgnore(tmp_path)
    assert matcher.matches(ignored)
    assert not matcher.matches(visible)
    assert not matcher.matches("# notes")


def test_last_matching_rule_wins(tmp_path: Path) -> None:
    rules = "local/*\n!local/*.md\nlocal/private.md\n"
    (tmp_path / ".gitignore").write_text(rules, encoding="utf-8")
    matcher = GitIgnore(tmp_path)
    assert matcher.matches("local/drop.txt")
    assert not matcher.matches("local/keep.md")
    assert matcher.matches("local/private.md")


def test_missing_or_undecodable_ignore_file(tmp_path: Path) -> None:
    assert not GitIgnore(tmp_path).matches("file.txt")
    (tmp_path / ".gitignore").write_bytes(b"*.txt\n\xff")
    assert not GitIgnore(tmp_path).matches("file.txt")
