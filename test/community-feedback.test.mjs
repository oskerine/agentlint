import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { lintFiles } from '../src/node/checks.mjs';
import { discoverFiles } from '../src/node/discovery.mjs';

const bin = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'agentlint.mjs');

function tempDir() {
	return fs.mkdtempSync(path.join(os.tmpdir(), 'agentlint-community-'));
}

function write(file, text) {
	fs.mkdirSync(path.dirname(file), { recursive: true });
	fs.writeFileSync(file, text, 'utf8');
}

function lint(root) {
	const { files } = discoverFiles([root]);
	return lintFiles(files, { root }).issues;
}

const summary = (issues) => issues.map((issue) => [issue.rule_id, issue.severity]);

test('bare filename with no matches is still missing', () => {
	const root = tempDir();
	write(path.join(root, 'AGENTS.md'), '# Rules\n\nUpdate `tests.yaml` when adding cases.\n');
	write(path.join(root, 'src', 'app.py'), '');
	const issues = lint(root);
	assert.deepEqual(summary(issues), [['AGL-PATH-001', 'error']]);
	assert.equal(issues[0].message, 'Path "tests.yaml" does not exist');
});

test('bare filename with one match in a subdirectory is silent', () => {
	const root = tempDir();
	write(path.join(root, 'AGENTS.md'), '# Rules\n\nUpdate `tests.yaml` when adding cases.\n');
	write(path.join(root, 'ci', 'tests.yaml'), '');
	assert.deepEqual(lint(root), []);
});

test('bare filename with matches in several directories is an info finding', () => {
	const root = tempDir();
	write(path.join(root, 'AGENTS.md'), '# Rules\n\nUpdate `tests.yaml` when adding cases.\n');
	for (const directory of ['zeta', 'alpha/nested', 'mid', 'beta']) {
		write(path.join(root, directory, 'tests.yaml'), '');
	}
	const issues = lint(root);
	assert.deepEqual(issues.map((issue) => [issue.rule_id, issue.severity, issue.line]), [['AGL-PATH-002', 'info', 3]]);
	assert.equal(
		issues[0].message,
		'Bare filename "tests.yaml" matches 4 files in different directories: ' +
			'alpha/nested/tests.yaml, beta/tests.yaml, mid/tests.yaml, and 1 more',
	);
});

test('bare filename next to the instruction file is ambiguous when duplicated', () => {
	const root = tempDir();
	write(path.join(root, 'AGENTS.md'), '# Rules\n\nSee `config.json`.\n');
	write(path.join(root, 'config.json'), '{}');
	write(path.join(root, 'pkg', 'config.json'), '{}');
	const issues = lint(root);
	assert.deepEqual(summary(issues), [['AGL-PATH-002', 'info']]);
	assert.equal(
		issues[0].message,
		'Bare filename "config.json" matches 2 files in different directories: config.json, pkg/config.json',
	);
});

test('ambiguous bare filename does not fail the default gate', () => {
	const root = tempDir();
	write(path.join(root, 'AGENTS.md'), '# Rules\n\nUpdate `tests.yaml`.\n');
	write(path.join(root, 'a', 'tests.yaml'), '');
	write(path.join(root, 'b', 'tests.yaml'), '');
	const run = (...args) => spawnSync(process.execPath, [bin, 'check', '.', ...args], { cwd: root, encoding: 'utf8' });
	const text = run();
	assert.equal(text.status, 0, text.stdout + text.stderr);
	assert.ok(text.stdout.includes('info AGL-PATH-002'));
	const github = run('--format', 'github');
	assert.equal(github.status, 0);
	assert.ok(github.stdout.startsWith('::notice '));
	const sarif = run('--format', 'sarif');
	assert.equal(sarif.status, 0);
	assert.deepEqual(JSON.parse(sarif.stdout).runs[0].results.map((r) => r.level), ['note']);
});

test('existing non-ASCII paths are not flagged', () => {
	const root = tempDir();
	write(
		path.join(root, 'docs', 'sub', 'AGENTS.md'),
		'# Правила\n\nRead `../../Notes/阅读写作/指南.md` and [заметки](../../заметки/café.md).\n',
	);
	write(path.join(root, 'Notes', '阅读写作', '指南.md'), '');
	write(path.join(root, 'заметки', 'café.md'), '');
	assert.deepEqual(lint(root), []);
});

test('missing non-ASCII relative path is flagged', () => {
	const root = tempDir();
	write(path.join(root, 'docs', 'sub', 'AGENTS.md'), '# Rules\n\nRead `../../Notes/阅读写作/missing.md`.\n');
	const issues = lint(root);
	assert.deepEqual(summary(issues), [['AGL-PATH-001', 'error']]);
	assert.equal(issues[0].message, 'Path "../../Notes/阅读写作/missing.md" does not exist');
});

test('missing non-ASCII Markdown link is flagged', () => {
	const root = tempDir();
	write(path.join(root, 'AGENTS.md'), '# Rules\n\nSee [notes](Notes/阅读写作/missing.md) and [gone](../заметки/нет.md).\n');
	assert.deepEqual(lint(root).map((issue) => issue.message).sort(), [
		'Link target "../заметки/нет.md" does not exist',
		'Link target "Notes/阅读写作/missing.md" does not exist',
	]);
});

test('real placeholders are still ignored', () => {
	const root = tempDir();
	write(
		path.join(root, 'AGENTS.md'),
		'# Rules\n\n`path/to/file.md` `src/<name>.py` `docs/{lang}/index.md` ' +
			'`your_config.json` `EXAMPLE_notes.md` `src/*.py` [x](docs/....md)\n',
	);
	assert.deepEqual(lint(root), []);
});

function checkConfig(name, config, ...extra) {
	const root = tempDir();
	write(path.join(root, 'AGENTS.md'), 'See `src/missing.py`.\n');
	write(path.join(root, name), JSON.stringify(config));
	return spawnSync(process.execPath, [bin, 'check', '.', '--format', 'json', '--fail-on', 'error', ...extra], {
		cwd: root, encoding: 'utf8',
	});
}

test('project budget and severity apply unless the CLI overrides the budget', () => {
	const config = { ignore: ['AGL-PATH-001'], maxTokens: 1, rules: { 'AGL-TOKEN-001': 'error' } };
	const result = checkConfig('.agentlintrc.json', config);
	assert.equal(result.status, 1, result.stderr);
	const data = JSON.parse(result.stdout);
	assert.equal(data.summary.maxTokens, 1);
	assert.deepEqual(summary(data.findings), [['AGL-TOKEN-001', 'error']]);
	const override = checkConfig('.agentlintrc.json', config, '--max-tokens', '2000');
	assert.equal(override.status, 0, override.stderr);
	assert.equal(JSON.parse(override.stdout).summary.maxTokens, 2000);
});

test('agentlint.json can downgrade or silence a rule', () => {
	for (const severity of ['warning', 'off']) {
		const result = checkConfig('agentlint.json', { rules: { 'AGL-PATH-001': severity } });
		assert.equal(result.status, 0, result.stderr);
		assert.equal(JSON.parse(result.stdout).summary.warnings, severity === 'warning' ? 1 : 0);
	}
});

test('invalid project options are usage errors', () => {
	for (const [config, message] of [
		[{ rules: { UNKNOWN: 'off' } }, 'UNKNOWN'],
		[{ rules: { 'AGL-TOKEN-001': 'warn' } }, 'AGL-TOKEN-001'],
		[{ rules: [] }, 'rules'],
		[{ maxTokens: true }, 'maxTokens'],
		[{ maxTokens: 0 }, 'maxTokens'],
	]) {
		const result = checkConfig('.agentlint.json', config);
		assert.equal(result.status, 2);
		assert.ok(result.stderr.includes(message), result.stderr);
	}
});
