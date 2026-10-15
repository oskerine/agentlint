# Changelog

## Unreleased

## 0.1.0 (2026-12-24)

First release.

- Discovers `AGENTS.md`, `CLAUDE.md` and `SKILL.md` files recursively while skipping vendor/cache directories.
- Checks broken relative paths and Markdown links, undefined package scripts and Make targets.
- Detects duplicate headings/instructions, contradictory directives and conflicting style rules (tabs/spaces, quotes).
- Warns when an instruction file exceeds the estimated token budget (`--max-tokens`, default 2000).
- Text, JSON and GitHub Actions annotation output, with `--fail-on error|warning|never` CI gating.
- Composite GitHub Action (install + run with annotations) and Node.js/Python implementations with CI.
