import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { lintFiles } from '../src/node/checks.mjs';
import { discoverFiles } from '../src/node/discovery.mjs';

function tempDir() {
	return fs.mkdtempSync(path.join(os.tmpdir(), 'agentlint-v030-'));
}

function write(file, text) {
	fs.mkdirSync(path.dirname(file), { recursive: true });
	fs.writeFileSync(file, text, 'utf8');
}

function lint(root, opts = {}) {
	const { files } = discoverFiles([root]);
	return lintFiles(files, { root, ...opts }).issues;
}

test('placeholder and example paths are ignored', () => {
	const root = tempDir();
	write(
		path.join(root, 'AGENTS.md'),
		'# Naming & Examples\n\n' +
			'- Place files in `path/to/widget.ts` or `foo.test.ts`.\n' +
			'- Use `kebab-case.ts`, `example.py`, `YourService.node.ts`, `name.test.ts`.\n' +
			'- Daily notes go in `memory/YYYY-MM-DD.md` and imports like `./module`.\n' +
			'- Multi-dot suffix ` .integration.test.ts ` is a convention.\n' +
			"- Trailing quote: `'./src/real.ts';` should resolve.\n",
	);
	write(path.join(root, 'src', 'real.ts'), 'export const x = 1;\n');
	assert.deepEqual(lint(root), []);
});

test('URLs, domain modules, and non-path tokens are ignored', () => {
	const root = tempDir();
	write(
		path.join(root, 'AGENTS.md'),
		'# References\n\n' +
			'- Go tool: `go.uber.org/mock/mockgen` and `golang.org/x/tools`.\n' +
			'- URLs: `ftp://files.example.com/a.tar.gz`, `ws://localhost:8080/ws`, `ssh://git@host/repo`.\n' +
			'- Macros: `SAFE_MALLOC/CALLOC/FREE`.\n' +
			'- Tailwind: `bg-black/20` and `text-white/80`.\n' +
			'- Elixir arity: `calculate_total_price/2`.\n' +
			'- Git branch: `claude/fix-description` and `feature/123-description`.\n',
	);
	assert.deepEqual(lint(root), []);
});

test('monorepo workspace paths resolve across package.json, pnpm, go.work, Cargo, and Python', () => {
	const root = tempDir();
	write(path.join(root, 'package.json'), '{"workspaces": ["apps/*", "packages/*"]}');
	write(path.join(root, 'pnpm-workspace.yaml'), "packages:\n  - 'services/*'\n");
	write(path.join(root, 'go.work'), 'go 1.22\n\nuse (\n  ./go-mod-a\n)\n');
	write(path.join(root, 'Cargo.toml'), '[workspace]\nmembers = ["crates/*"]\n');
	write(path.join(root, 'apps', 'web', 'src', 'components', 'Button.tsx'), '');
	write(path.join(root, 'packages', 'core', 'src', 'cli.ts'), '');
	write(path.join(root, 'services', 'api', 'handler.ts'), '');
	write(path.join(root, 'go-mod-a', 'internal', 'server.go'), '');
	write(path.join(root, 'crates', 'engine', 'src', 'lib.rs'), '');
	write(path.join(root, 'pypkg', 'pyproject.toml'), '[project]\nname = "pypkg"\n');
	write(path.join(root, 'pypkg', 'mypkg', '__init__.py'), '');
	write(path.join(root, 'pypkg', 'mypkg', 'cli', 'decorators.py'), '');
	write(
		path.join(root, 'AGENTS.md'),
		'# Architecture\n\n' +
			'- UI components: `src/components/Button.tsx`\n' +
			'- Core CLI: `src/cli.ts`\n' +
			'- API handler: `handler.ts`\n' +
			'- Go server: `internal/server.go`\n' +
			'- Rust lib: `src/lib.rs`\n' +
			'- Python decorators: `cli/decorators.py`\n',
	);
	assert.deepEqual(lint(root), []);
});

test('removed and deprecated sections skip missing paths', () => {
	const root = tempDir();
	write(
		path.join(root, 'AGENTS.md'),
		'# Project\n\n' +
			'## Removed Implementations\n\n' +
			'- `src/protocol/legacy_zero_copy.rs` was removed.\n' +
			'- `executor_v2.rs` was replaced.\n' +
			'\n## Active Files\n\n' +
			'- Edit `src/missing_active.rs`.\n',
	);
	const issues = lint(root);
	assert.equal(issues.length, 1);
	assert.equal(issues[0].rule_id, 'AGL-PATH-001');
	assert.ok(issues[0].message.includes('src/missing_active.rs'));
});

test('generic bare filename mentions skip AGL-PATH-002', () => {
	const root = tempDir();
	write(path.join(root, 'a', 'SKILL.md'), '# A\n');
	write(path.join(root, 'b', 'SKILL.md'), '# B\n');
	write(path.join(root, 'a', 'package.json'), '{}');
	write(path.join(root, 'b', 'package.json'), '{}');
	write(
		path.join(root, 'AGENTS.md'),
		'# Rules\n\n' +
			'- Keep all `package.json` files formatted.\n' +
			'- Each skill directory contains a `SKILL.md`.\n' +
			'- Update `SKILL.md` directly.\n',
	);
	const issues = lint(root);
	assert.deepEqual(issues.map((i) => [i.rule_id, i.line]), [['AGL-PATH-002', 5]]);
});

test('command prose, direct file execution, and CLI binaries are ignored', () => {
	const root = tempDir();
	write(path.join(root, 'package.json'), '{"scripts": {"build": "tsc"}}');
	write(path.join(root, 'server.ts'), '');
	write(
		path.join(root, 'AGENTS.md'),
		'# Commands\n\n' +
			'- Note: `(uses bun monorepo)` and `(pnpm ONLY, NOT npm or yarn)`.\n' +
			'- Run `bun run server.ts` for dev.\n' +
			'- Run `pnpm changeset` and `bun run tsc --noEmit`.\n' +
			'- Run `pnpm run nonexistent-script` to fail.\n',
	);
	const issues = lint(root);
	assert.deepEqual(
		issues.map((i) => [i.rule_id, i.message]),
		[['AGL-CMD-001', 'Package script "nonexistent-script" is not defined in package.json']],
	);
});

test('template and doc files skip token budget', () => {
	const root = tempDir();
	const big = '# Guide\n\n' + 'word '.repeat(600);
	write(path.join(root, 'server', 'templates', 'CLAUDE.md'), big);
	write(path.join(root, 'docs', 'user-guide', 'agents.md'), big);
	write(path.join(root, 'AGENTS.md'), big);
	const issues = lint(root, { maxTokens: 100 });
	const tokenFiles = issues.filter((i) => i.rule_id === 'AGL-TOKEN-001').map((i) => i.file);
	assert.deepEqual(tokenFiles, ['AGENTS.md']);
});

test('duplicate structural labels and metadata badges are ignored', () => {
	const root = tempDir();
	write(
		path.join(root, 'AGENTS.md'),
		'# Rules\n\n' +
			'## Agent A\n' +
			'**Capabilities**:\n' +
			'**Impact: CRITICAL (2-10x improvement)**\n' +
			'Version: 1.1\n' +
			'Always run the full test suite before opening a PR.\n\n' +
			'## Agent B\n' +
			'**Capabilities**:\n' +
			'**Impact: CRITICAL (2-10x improvement)**\n' +
			'Version: 1.1\n' +
			'Always run the full test suite before opening a PR.\n',
	);
	const issues = lint(root);
	const dupIssues = issues.filter((i) => i.rule_id === 'AGL-DUP-001');
	assert.equal(dupIssues.length, 1);
	assert.ok(dupIssues[0].message.includes('full test suite'));
});


test('npm dependency subpath imports are ignored', () => {
	const root = tempDir();
	write(
		path.join(root, 'package.json'),
		'{"devDependencies": {"vitest": "^2.0.0", "storybook": "^8.0.0"}}',
	);
	write(
		path.join(root, 'AGENTS.md'),
		'# Testing\n\n' +
			'- Import from `vitest/browser` and `storybook/test`.\n' +
			'- Missing local file: `src/missing_local.ts`.\n',
	);
	const issues = lint(root);
	assert.deepEqual(
		issues.map((i) => [i.rule_id, i.message]),
		[['AGL-PATH-001', 'Path "src/missing_local.ts" does not exist']],
	);
});

test('bold removed label skips missing paths', () => {
	const root = tempDir();
	write(
		path.join(root, 'AGENTS.md'),
		'# Notes\n\n' +
			'**Removed Implementations**:\n' +
			'- `executor_v2.rs`\n' +
			'\n## Active\n' +
			'- `src/missing_active.rs`\n',
	);
	const issues = lint(root);
	assert.equal(issues.length, 1);
	assert.ok(issues[0].message.includes('src/missing_active.rs'));
});

test('template files skip path checks', () => {
	const root = tempDir();
	write(
		path.join(root, 'server', 'templates', 'CLAUDE.md'),
		'# Template\n\nRead `instance.json` and `research_brief.json` at runtime.\n',
	);
	assert.deepEqual(lint(root), []);
});
