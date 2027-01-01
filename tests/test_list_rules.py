import json

from agentlint.cli import RULES, main

EXPECTED_IDS = [
    "AGL-PATH-001",
    "AGL-PATH-002",
    "AGL-CMD-001",
    "AGL-CMD-002",
    "AGL-DUP-001",
    "AGL-DUP-002",
    "AGL-CONFLICT-001",
    "AGL-TOKEN-001",
    "AGL-IO-001",
]


def test_list_rules_text(capsys):
    assert main(["--list-rules"]) == 0
    lines = capsys.readouterr().out.splitlines()
    assert [line.split()[0] for line in lines] == EXPECTED_IDS
    assert lines[0].startswith("AGL-PATH-001 error ")
    assert lines[1].startswith("AGL-PATH-002 info ")
    assert all(len(line.split(maxsplit=2)) == 3 for line in lines)


def test_list_rules_json(capsys):
    assert main(["--list-rules", "--format", "json"]) == 0
    rules = json.loads(capsys.readouterr().out)
    assert rules == list(RULES)
    assert [rule["id"] for rule in rules] == EXPECTED_IDS
    assert all(set(rule) == {"id", "severity", "description"} for rule in rules)
    assert all(rule["description"] for rule in rules)
