# Changelog

## Unreleased

- Add `--list-rules` to the Node and Python CLIs: print every rule ID, default severity and one-line description without scanning; combine with `--format json` for machine-readable output.

- Keep encoded `#` and `?` characters in filenames when checking local links in Python and Node.
- Conflict checks now recognize `Don’t` and `Don't` equally and keep the original spelling in findings.
- Ignore `agentlint-disable`, `agentlint-disable-line`, `agentlint-disable-next-line` and `agentlint-enable` comments shown inside fenced code blocks or inline code spans, in both the Node and Python implementations, so documented examples cannot suppress findings. Real comments after an inline code span on the same line still work.

## 0.3.0 (2026-12-31)

- Reduce false positives in path checks (`AGL-PATH-001`): ignore placeholder and example paths (`path/to/...`, `foo.test.ts`, `example.py`, `kebab-case.ts`, `YourService.node.ts`, `memory/YYYY-MM-DD.md`), URL schemes, domain-qualified module paths, npm dependency subpath imports, git branch patterns, Tailwind opacity utilities, all-caps slash lists, function arity notation, and paths listed under removed/deprecated sections.
- Resolve monorepo and workspace-relative paths across `package.json` workspaces, `pnpm-workspace.yaml`, `go.work`, `Cargo.toml` workspaces, and nested project manifests.
- Resolve bare filenames unambiguously when a matching file sits in the same directory as the instruction file, and skip generic or plural prose mentions in `AGL-PATH-002`.
- Reduce false positives in package script checks (`AGL-CMD-001`): ignore prose mentions of package managers, direct script file execution (`bun run server.ts`), and local CLI binaries invoked through `run` (`tsc`, `changeset`, and similar tools).
- Skip token-budget and missing-path checks on template instruction files under `templates/` directories, and skip repeated structural lead-in labels and short metadata badges in `AGL-DUP-001`.

## 0.2.0 (2026-12-26)

- Discover Cursor rule files (`.cursor/rules/**/*.mdc`, `.cursor/rules/**/*.md` and the legacy `.cursorrules`), Windsurf rule files (`.windsurfrules` and `.windsurf/rules/**/*.md`) and Cline rule files (`.clinerules` and `.clinerules/**/*.md`) automatically, including nested copies, with the same skipped directories as before.
- Skip the leading YAML front matter block (`description`, `globs`, `alwaysApply`) in these rule files so its metadata is not reported as broken paths, broken commands or duplicate headings, while keeping original 1-based line numbers for findings in the body.
- Keep discovery and checks for `AGENTS.md`, `CLAUDE.md` and `SKILL.md` unchanged. Node.js and Python discover the same files in the same order.

## 0.1.3 (2026-12-25)

- Add `--format sarif` to the Node and Python CLIs for uploading SARIF 2.1.0 findings to GitHub code scanning.
- Report bare filenames that match files in two or more different directories as the info-level `AGL-PATH-002` finding, listing the match count and up to three sorted example paths. Bare filenames with no match are still reported as missing, and a single match stays silent. Info findings do not fail `--fail-on warning`; GitHub output annotates them as notices and SARIF reports them with level `note`.
- Check paths and Markdown links that contain non-ASCII characters (CJK, Cyrillic, accented Latin and others) for existence instead of treating them as placeholders.

## 0.1.2 (2026-12-24)

- Parse package manager options (`--filter`, `-F`, `-C`, `--dir`, `--prefix`, `--cwd`, `--workspace`, `-r`, ...) and their values before the script name, and resolve the script after `run`/`run-script`.
- Do not treat package manager built-in commands, `exec`/`dlx`/`x` invocations, inline `bun -e` code or package version specifiers such as `pnpm@10.33.2` as missing scripts.
- Accept package scripts that are defined in any `package.json` in the repository, including nested workspace packages.
- Ignore git refs (`origin/main`, `upstream/main`, `HEAD~1`, `refs/...`), prose slash pairs such as `try/except` and `if/else`, GitHub `owner/repo` references, placeholder paths, bare extensions and negated mentions such as "there is no `requirements.txt`".
- Accept bare filenames that exist anywhere in the repository; explicit relative paths are still checked at their resolved location.
- Read multi-target Makefile rules (`check test:`), follow `include`/`-include`/`sinclude` directives, and index Makefiles in subdirectories.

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
- Ignore English `make …` phrases, slash phrases such as `and/or`, and missing generated or gitignored paths.
- Treat negated style rules as consistent with the opposing positive rule, and scope duplicate headings by parent section.
- Add `.agentlint.json` and inline `agentlint-disable` comments for suppressing findings.
- Exit `2` when an explicit target path does not exist.
- Resolve package scripts from ancestor `package.json` files in a monorepo.
- Report non-UTF-8 instruction files as `AGL-IO-001` in the Node CLI as well as Python.
