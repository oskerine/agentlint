# Changelog

## Unreleased

- Ignore English `make …` phrases, slash phrases such as `and/or`, and missing generated or gitignored paths.
- Treat negated style rules as consistent with the opposing positive rule, and scope duplicate headings by parent section.
- Add `.agentlint.json` and inline `agentlint-disable` comments for suppressing findings.
- Exit `2` when an explicit target path does not exist.
- Resolve package scripts from ancestor `package.json` files in a monorepo.
- Report non-UTF-8 instruction files as `AGL-IO-001` in the Node CLI as well as Python.
- Document published package names, pin the GitHub Action example to `v0.1.0`, and add a terminal demo image.

## 0.1.1 (2026-12-24)

- Exclude Python bytecode (`__pycache__`, `*.pyc`) from the npm package.

## 0.1.0 (2026-12-24)

First release.

- Discovers `AGENTS.md`, `CLAUDE.md` and `SKILL.md` files recursively while skipping vendor/cache directories.
- Checks broken relative paths and Markdown links, undefined package scripts and Make targets.
- Detects duplicate headings/instructions, contradictory directives and conflicting style rules (tabs/spaces, quotes).
- Warns when an instruction file exceeds the estimated token budget (`--max-tokens`, default 2000).
- Text, JSON and GitHub Actions annotation output, with `--fail-on error|warning|never` CI gating.
- Composite GitHub Action (install + run with annotations) and Node.js/Python implementations with CI.
