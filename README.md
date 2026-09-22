# agentlint

[![CI](https://github.com/oskerine/agentlint/actions/workflows/ci.yml/badge.svg)](https://github.com/oskerine/agentlint/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

**Lint `AGENTS.md`, `CLAUDE.md` and `SKILL.md` like code.** Broken paths, nonexistent commands, duplicated rules, contradictory instructions and token-budget waste — caught locally and in CI, with concrete fixes.

Node (`npx`) and Python (`uvx`) implementations share the same rule IDs and checks. No API keys, accounts or telemetry.

## Quick start

Requires Node.js 18+ for the npm package, or Python 3.10+ for the PyPI package.

~~~bash
# Node (from this GitHub repository)
npx --yes github:oskerine/agentlint

# Python (from this GitHub repository)
uvx --from git+https://github.com/oskerine/agentlint agentlint

# check a path and print JSON for CI dashboards
npx --yes github:oskerine/agentlint check . --format json
uvx --from git+https://github.com/oskerine/agentlint agentlint check . --format json

# after a package release
npx --yes @oskerine/agentlint
uvx --from oskerine-agentlint agentlint
~~~

With no path, `agentlint` checks the current directory recursively for `AGENTS.md`, `CLAUDE.md` and `SKILL.md` (skipping `.git`, `node_modules`, virtualenvs, build output and caches). Pass explicit files or directories to narrow the scan. Paths are relative to the current working directory.

## GitHub Action

~~~yaml
name: Agent instructions
on: [push, pull_request]
permissions:
  contents: read
jobs:
  agentlint:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
      - uses: oskerine/agentlint@v1
        with:
          path: .
          fail-on: error
          args: --max-tokens 3000
~~~

The composite action sets up Python, installs the package bundled with the action (or `version` from PyPI), and runs it with `--format github`, so findings appear as file/line annotations in the job log. Inputs: `path`, `args`, `fail-on`, `version`, `python-version`.

## What it checks

| Rule | Severity | Finding | Fix |
| --- | --- | --- | --- |
| `AGL-PATH-001` | error | A Markdown link or inline-code path does not exist (relative to the instruction file or repo root) | Correct the path, restore the file or remove the reference |
| `AGL-CMD-001` | error | A package-manager script (`npm test`, `pnpm run lint`, `yarn build`, …) is not defined in the nearest `package.json` | Add the script or update the command |
| `AGL-CMD-002` | error | A `make <target>` is not defined in the nearest `Makefile` | Add the target or update the command |
| `AGL-DUP-001` | warning | The same instruction line appears more than once in a file | Keep one copy and link to it |
| `AGL-DUP-002` | warning | The same Markdown heading appears more than once in a file | Merge or rename the section |
| `AGL-CONFLICT-001` | error | Opposing directives (`Always use tabs` vs `Never use tabs`, `use tabs` vs `use spaces`, single vs double quotes) | Keep one directive or scope it |
| `AGL-TOKEN-001` | warning | File exceeds the estimated token budget (default 2000, `--max-tokens`) | Move details into linked docs or trim repetition |
| `AGL-IO-001` | error | Instruction file is not readable UTF-8 | Check the file encoding |

The parser understands fenced code blocks, inline code, Markdown links, bullets and numbered rules. Commands are checked in shell-like fenced blocks and inline code: `npm`/`pnpm`/`yarn`/`bun` scripts and `make` targets. Package/Makefile lookup walks upward from the instruction file to the scan root, so nested instruction files in a monorepo work too.

Token counts are approximate (`ceil(characters / 4)`), so use them as a budget signal rather than an exact billing metric.

## CLI

~~~bash
agentlint check [paths...]
  --format text|json|github     Output format (default: text; github = workflow annotations)
  --max-tokens N                Per-file warning threshold (default: 2000)
  --fail-on error|warning|never Lowest severity that exits 1 (default: warning)
  --version
~~~

Exit codes: `0` clean or below `--fail-on`, `1` findings at/above `--fail-on`, `2` usage error. `--fail-on error` is a good CI default when you want to adopt the linter without failing on duplicate/​token warnings first.

JSON output has `schemaVersion`, `files`, `summary`, `findings` (`rule_id`, `severity`, `file`, `line`, `message`, `fix`) and `warnings`. `--format github` emits `::error` / `::warning` workflow commands escaping commas, colons, percent signs and newlines.

## Examples

`examples/good/` is a tiny repo that passes with zero findings. `examples/bad/` intentionally contains a broken path, an undefined npm script, a duplicate line and a conflicting rule:

~~~bash
agentlint check examples/good
agentlint check examples/bad --fail-on error
~~~

## Development

~~~bash
npm test                           # Node built-in test runner, no dependencies
python -m pytest -q                # Python tests (pip install pytest ruff mypy)
python -m pip install -e ".[dev]"  # optional editable install
~~~

Python code lives in `src/agentlint/`, Node code in `src/node/` with `bin/agentlint.mjs`; both implementations share rule IDs, thresholds and report fields. `action.yml` is the composite GitHub Action.

## Known limitations

- Checks are heuristic. Path detection works on Markdown links and code-formatted tokens; it can miss paths hidden inside prose and can flag an unusual prose token that looks like a path.
- Command verification covers package-manager scripts and Make targets only; arbitrary shell commands are not executed or resolved against `PATH`.
- Conflict detection understands explicit polarity (`always`/`never`/`do not`/…) on the same remainder and common style pairs; semantic contradictions written in different words are not detected.
- Only `AGENTS.md`, `CLAUDE.md` and `SKILL.md` are discovered automatically. Pass other files explicitly if you keep instructions elsewhere.
- Token counts are approximate (characters / 4).

## License

MIT © 2026 Al Tikhonou. See [LICENSE](LICENSE).
