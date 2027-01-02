# agentlint

[![CI](https://github.com/oskerine/agentlint/actions/workflows/ci.yml/badge.svg)](https://github.com/oskerine/agentlint/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/%40oskerine%2Fagentlint)](https://www.npmjs.com/package/@oskerine/agentlint)
[![PyPI](https://img.shields.io/pypi/v/oskerine-agentlint)](https://pypi.org/project/oskerine-agentlint/)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

**Lint `AGENTS.md`, `CLAUDE.md` and `SKILL.md` like code.** Broken paths, nonexistent commands, duplicated rules, contradictory instructions and token-budget waste — caught locally and in CI, with concrete fixes.

Node (`npx`) and Python (`uvx`) implementations share the same rule IDs and checks. No API keys, accounts or telemetry.

![agentlint terminal output for examples/bad](docs/demo.svg)

## How this differs from other agentlint projects

agentlint runs **deterministic, repo-aware static checks against the actual files on disk**. It resolves every path an instruction file references, and verifies that referenced `package.json` scripts and `Makefile` targets really exist in the repository. It also catches duplicate and contradictory rules and token-budget waste. It ships as a **zero-dependency CLI** (Node and Python) **plus a GitHub Action**, and needs no API keys, accounts or model calls.

Published package names:

- npm: [`@oskerine/agentlint`](https://www.npmjs.com/package/@oskerine/agentlint)
- PyPI: [`oskerine-agentlint`](https://pypi.org/project/oskerine-agentlint/)

Install those packages (or this GitHub repository). Use the scoped names above so `npx` and `uvx` resolve this project.

## Quick start

Requires Node.js 18+ for the npm package, or Python 3.10+ for the PyPI package.

~~~bash
# Node
npx --yes @oskerine/agentlint

# Python
uvx --from oskerine-agentlint agentlint

# Node (from this GitHub repository)
npx --yes github:oskerine/agentlint

# Python (from this GitHub repository)
uvx --from git+https://github.com/oskerine/agentlint agentlint

# check a path and print JSON for CI dashboards
npx --yes github:oskerine/agentlint check . --format json
uvx --from git+https://github.com/oskerine/agentlint agentlint check . --format json
~~~

With no path, `agentlint` checks the current directory recursively for the instruction files listed under [Supported files](#supported-files) (skipping `.git`, `node_modules`, virtualenvs, build output and caches). Pass explicit files or directories to narrow the scan. Paths are relative to the current working directory. A missing explicit path is a usage error and exits `2`.

## Supported files

`agentlint` discovers these instruction files recursively, including nested copies in monorepo packages:

| Tool | Files |
| --- | --- |
| Shared agent instructions | `AGENTS.md`, `CLAUDE.md`, `SKILL.md` |
| Cursor | `.cursor/rules/**/*.mdc`, `.cursor/rules/**/*.md`, `.cursorrules` |
| Windsurf | `.windsurfrules`, `.windsurf/rules/**/*.md` |
| Cline | `.clinerules` (file), `.clinerules/**/*.md` |

Any other file can still be checked by passing it explicitly.

Cursor, Windsurf and Cline rule files often start with a YAML front matter block (`description`, `globs`, `alwaysApply`). That block is metadata, so it is not linted as instructions. It is replaced by blank lines internally, so findings in the rule body keep their original 1-based line numbers. Front matter in `AGENTS.md`, `CLAUDE.md` and `SKILL.md` is handled as before.

## GitHub Action

Pin the action to a released tag: `v1` tracks the latest `v1.x` release, and `v0.2.0` pins that exact version.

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
      - uses: oskerine/agentlint@v0.2.0
        with:
          path: .
          fail-on: warning   # action default: warnings and errors fail the step
          args: --max-tokens 3000
~~~

The composite action sets up Python, installs the package bundled with the action (or `version` from PyPI), and runs it with `--format github`, so findings appear as file/line annotations in the job log. Inputs: `path`, `args`, `fail-on`, `version`, `python-version`. `fail-on` defaults to `warning` (the same default as the CLI), so warnings and errors fail the step; set `fail-on: error` to fail only on errors, or `fail-on: never` to report without failing. For unreleased commits on `main`, pin to a commit SHA instead of a tag.

## What it checks

| Rule | Severity | Finding | Fix |
| --- | --- | --- | --- |
| `AGL-PATH-001` | error | A Markdown link or inline-code path does not exist (relative to the instruction file or repo root) | Correct the path, restore the file or remove the reference |
| `AGL-PATH-002` | info | A bare filename in inline code (such as `tests.yaml`) matches files in two or more different directories, so the reference is ambiguous | Use a path relative to the instruction file or the repository root |
| `AGL-CMD-001` | error | A package-manager script (`npm test`, `pnpm run lint`, `yarn build`, …) is not defined in the nearest `package.json` or an ancestor `package.json` up to the scan root | Add the script or update the command |
| `AGL-CMD-002` | error | A `make <target>` is not defined in the nearest `Makefile` | Add the target or update the command |
| `AGL-DUP-001` | warning | The same instruction line appears more than once in a file | Keep one copy and link to it |
| `AGL-DUP-002` | warning | The same Markdown heading appears more than once under the same parent section | Merge or rename the section |
| `AGL-CONFLICT-001` | error | Opposing directives (`Always use tabs` vs `Never use tabs`, `use tabs` vs `use spaces`, single vs double quotes). Both `Don't` and `Don’t` count as negation. | Keep one directive or scope it |
| `AGL-TOKEN-001` | warning | File exceeds the estimated token budget (default 2000, `--max-tokens`) | Move details into linked docs or trim repetition |
| `AGL-IO-001` | error | Instruction file is not readable UTF-8 | Check the file encoding |

The parser understands fenced code blocks, inline code, Markdown links, bullets and numbered rules. Commands are checked in shell-like fenced blocks and inline code: `npm`/`pnpm`/`yarn`/`bun` scripts and `make` targets. Common English phrases such as `make sure` are not treated as Make targets. Slash phrases such as `and/or`, `read/write` and `CI/CD` are not treated as file paths. Missing paths under generated directories (`dist/`, `coverage/`, `build/`, …) or covered by the repo `.gitignore` are ignored.

In local Markdown links, encode a literal `#` as `%23` and a literal `?` as `%3F`. For example, `[Guide](docs/C%23.md#intro)` checks `docs/C#.md`.

Package lookup walks upward from the instruction file to the scan root and unions scripts from each `package.json`, so a nested workspace file can reference a root script. Makefile lookup still uses the nearest Makefile.

Style-conflict detection is negation-aware: `Never use tabs for indentation.` and `Use spaces for indentation.` are consistent. Duplicate headings are compared within the same parent section path, so `## Testing` can appear under both `# Backend` and `# Frontend`.

Token counts are approximate (`ceil(characters / 4)`), so use them as a budget signal rather than an exact billing metric.

## Ignoring findings

Disable rules for a whole repository in `.agentlint.json` (or `agentlint.json`) at the scan root:

~~~json
{
  "disable": ["AGL-TOKEN-001", "AGL-DUP-002"]
}
~~~

`ignore` is accepted as an alias for `disable`.

Inline HTML comments suppress findings in one file:

~~~markdown
<!-- agentlint-disable AGL-PATH-001 -->
See `docs/generated.md` for the current draft.

<!-- agentlint-disable-next-line AGL-CMD-001 -->
Run `npm run preview` after the docs site is wired up.

Keep `vendor/lib.js` for the bootstrap snippet. <!-- agentlint-disable-line AGL-PATH-001 -->

<!-- agentlint-enable AGL-PATH-001 -->
~~~

- `agentlint-disable` applies from that line to the end of the file, or until a matching `agentlint-enable`.
- `agentlint-disable-next-line` applies to the following line.
- `agentlint-disable-line` applies to the same line.
- Omit rule IDs to disable or enable every rule. Multiple IDs can be separated by spaces or commas.
- Comments shown as code, inside fenced code blocks or inline code spans, are ignored so documentation examples cannot suppress findings. A real comment placed after an inline code span on the same line still works.

## CLI

~~~bash
agentlint check [paths...]
  --format text|json|github|sarif  Output format (default: text)
  --max-tokens N                Per-file warning threshold (default: 2000)
  --fail-on error|warning|never Lowest severity that exits 1 (default: warning)
  --version
~~~

Exit codes: `0` clean or below `--fail-on`, `1` findings at/above `--fail-on`, `2` usage error (including a missing explicit target path). `--fail-on error` is a good CI default when you want to adopt the linter without failing on duplicate/token warnings first.

JSON output has `schemaVersion`, `files`, `summary`, `findings` (`rule_id`, `severity`, `file`, `line`, `message`, `fix`) and `warnings`. `--format github` emits `::error` / `::warning` workflow commands escaping commas, colons, percent signs and newlines.

### GitHub code scanning

Both CLIs write SARIF 2.1.0 with file locations and suggested fixes. After checkout and installation, run these steps from the repository root in a job with `contents: read` and `security-events: write` permissions. Use `--fail-on never` so findings don't prevent the [SARIF upload](https://docs.github.com/en/code-security/code-scanning/integrating-with-code-scanning/uploading-a-sarif-file-to-github).

~~~yaml
- run: agentlint check . --format sarif --fail-on never > agentlint.sarif
- uses: github/codeql-action/upload-sarif@v4
  with:
    sarif_file: agentlint.sarif
~~~

## Examples

`examples/good/` is a tiny repo that passes with zero findings. `examples/bad/` intentionally contains a broken path, an undefined npm script, a duplicate line and a conflicting rule:

~~~bash
agentlint check examples/good
agentlint check examples/bad --fail-on error
~~~

Regenerate the README demo image from that fixture with `python scripts/render-demo.py`.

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
- Token counts are approximate (characters / 4).
- Gitignore matching covers common `.gitignore` patterns at the scan root; nested ignore files are not loaded.

Notes and benchmarks: [altikhonou.substack.com](https://altikhonou.substack.com/?utm_source=github&utm_medium=readme&utm_campaign=agentlint).

## License

MIT © 2026 Al Tikhonou. See [LICENSE](LICENSE).
