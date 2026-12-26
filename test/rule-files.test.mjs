import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

import { lintFiles } from '../src/node/checks.mjs';
import { discoverFiles, isRuleFile, stripFrontMatter } from '../src/node/discovery.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const bin = path.join(here, '..', 'bin', 'agentlint.mjs');
const repoRoot = path.join(here, '..');

const RULE_FILES = {
	'AGENTS.md': '# Agents\n',
	'.cursorrules': 'Legacy rules\n',
	'.windsurfrules': 'Windsurf rules\n',
	'.clinerules': 'Cline rules\n',
	'.cursor/rules/style.mdc': '# Style\n',
	'.cursor/rules/nested/deep.mdc': '# Deep\n',
	'.cursor/rules/plain.md': '# Plain\n',
	'.cursor/rules/notes.txt': 'not a rule\n',
	'.cursor/other.mdc': 'outside rules\n',
	'.windsurf/rules/team.md': '# Team\n',
	'.windsurf/rules/nested/extra.md': '# Extra\n',
	'.windsurf/rules/skip.mdc': '# Not markdown\n',
	'tools/cline/.clinerules/testing.md': '# Testing\n',
	'tools/cline/.clinerules/nested/more.md': '# More\n',
	'packages/api/.cursor/rules/api.mdc': '# API\n',
	'packages/api/.cursorrules': 'API legacy\n',
	'node_modules/pkg/.cursor/rules/ignored.mdc': '# Ignored\n',
	'.git/rules/.cursor/rules/ignored.mdc': '# Ignored\n',
	'dist/.windsurfrules': 'Ignored\n',
	'docs/guide.md': '# Guide\n',
	'rules/loose.mdc': '# Loose\n',
};

const EXPECTED = [
	'.clinerules',
	'.cursorrules',
	'.windsurfrules',
	'AGENTS.md',
	'.cursor/rules/plain.md',
	'.cursor/rules/style.mdc',
	'.cursor/rules/nested/deep.mdc',
	'.windsurf/rules/team.md',
	'.windsurf/rules/nested/extra.md',
	'packages/api/.cursorrules',
	'packages/api/.cursor/rules/api.mdc',
	'tools/cline/.clinerules/nested/more.md',
	'tools/cline/.clinerules/testing.md',
];

function tempDir() {
	return fs.mkdtempSync(path.join(os.tmpdir(), 'agentlint-rules-'));
}

function write(file, text) {
	fs.mkdirSync(path.dirname(file), { recursive: true });
	fs.writeFileSync(file, text, 'utf8');
}

function buildTree(root) {
	for (const [name, text] of Object.entries(RULE_FILES)) write(path.join(root, name), text);
}

function relative(root, files) {
	return files.map((file) => path.relative(fs.realpathSync(root), file).split(path.sep).join('/'));
}

function expectedOrder(root) {
	const real = fs.realpathSync(root);
	const paths = EXPECTED.map((name) => path.join(real, name));
	paths.sort((a, b) => {
		const byParent = path.dirname(a).toLowerCase().localeCompare(path.dirname(b).toLowerCase());
		return byParent || path.basename(a).toLowerCase().localeCompare(path.basename(b).toLowerCase());
	});
	return relative(root, paths);
}

function lint(root) {
	const { files } = discoverFiles([root]);
	return lintFiles(files, { root: fs.realpathSync(root) }).issues;
}

const FRONT_MATTER = [
	'---',
	'description: Read `docs/missing-meta.md` and run `npm run missing-meta`',
	'globs: src/missing-glob/*.ts',
	'alwaysApply: false',
	'---',
	'',
].join('\n');

const RULE_NAMES = [
	'.cursor/rules/style.mdc',
	'.cursor/rules/style.md',
	'.cursorrules',
	'.windsurfrules',
	'.windsurf/rules/team.md',
	'.clinerules',
	'.clinerules/testing.md',
];

test('discovers editor rule files and skips ignored directories', () => {
	const root = tempDir();
	buildTree(root);
	const { files, warnings } = discoverFiles([root]);
	assert.deepEqual(warnings, []);
	assert.deepEqual(relative(root, files), expectedOrder(root));
});

test('existing instruction files are still discovered', () => {
	const root = tempDir();
	write(path.join(root, 'AGENTS.md'), '# A\n');
	write(path.join(root, 'CLAUDE.md'), '# C\n');
	write(path.join(root, 'skills', 'demo', 'SKILL.md'), '# S\n');
	const { files } = discoverFiles([root]);
	assert.deepEqual(relative(root, files), ['AGENTS.md', 'CLAUDE.md', 'skills/demo/SKILL.md']);
});

test('rule file detection for front matter', () => {
	assert.equal(isRuleFile('.cursor/rules/a.mdc'), true);
	assert.equal(isRuleFile('pkg/.windsurf/rules/a.md'), true);
	assert.equal(isRuleFile('.clinerules/a.md'), true);
	assert.equal(isRuleFile('.cursorrules'), true);
	assert.equal(isRuleFile('AGENTS.md'), false);
	assert.equal(isRuleFile('docs/guide.md'), false);
});

test('stripFrontMatter keeps line count', () => {
	const text = '---\ndescription: x\nglobs: y\n---\n# Body\n';
	const stripped = stripFrontMatter(text);
	assert.equal(stripped.split('\n')[4], '# Body');
	assert.equal(stripped.split('\n').length, text.split('\n').length);
	assert.ok(!stripped.includes('description'));
	assert.equal(stripFrontMatter('# Body\n---\nx\n---\n'), '# Body\n---\nx\n---\n');
	assert.equal(stripFrontMatter('---\nno closing\n'), '---\nno closing\n');
});

for (const name of RULE_NAMES) {
	test(`front matter is not linted and body lines stay accurate: ${name}`, () => {
		const root = tempDir();
		write(path.join(root, name), FRONT_MATTER + '# Style\n\nSee `docs/missing-body.md`.\n');
		const issues = lint(root);
		const messages = issues.map((issue) => issue.message).join(' ');
		assert.ok(!messages.includes('missing-meta'), messages);
		assert.ok(!messages.includes('missing-glob'), messages);
		const missing = issues.filter((issue) => issue.message.includes('missing-body'));
		assert.equal(missing.length, 1);
		assert.equal(missing[0].rule_id, 'AGL-PATH-001');
		assert.equal(missing[0].line, 8);
		assert.equal(missing[0].file, name);
	});
}

test('front matter headings do not count as duplicates', () => {
	const root = tempDir();
	write(path.join(root, '.cursor', 'rules', 'dup.mdc'), '---\n# Style\ndescription: x\n---\n# Style\n\nKeep edits small.\n');
	const issues = lint(root);
	assert.equal(issues.filter((issue) => issue.rule_id === 'AGL-DUP-002').length, 0);
});

test('AGENTS.md front matter behavior is unchanged', () => {
	const root = tempDir();
	write(path.join(root, 'AGENTS.md'), '---\nSee `docs/missing-meta.md`\n---\n# A\n');
	const issues = lint(root);
	assert.deepEqual(issues.filter((issue) => issue.message.includes('missing-meta')).map((issue) => issue.line), [2]);
});

test('CLI reports editor rule files', () => {
	const root = tempDir();
	buildTree(root);
	const result = spawnSync(process.execPath, [bin, 'check', '.', '--format', 'json', '--fail-on', 'never'], {
		cwd: root,
		encoding: 'utf8',
	});
	const report = JSON.parse(result.stdout);
	assert.deepEqual(report.files, expectedOrder(root));
});

test('Python discovers the same rule files', (t) => {
	const python = ['python3', 'python'].find((candidate) => spawnSync(candidate, ['--version']).status === 0);
	if (!python) {
		t.skip('python is not installed');
		return;
	}
	const root = tempDir();
	buildTree(root);
	const script = 'import json, sys; from agentlint.discovery import discover_files; files, _ = discover_files([sys.argv[1]]); print(json.dumps([str(f) for f in files]))';
	const output = spawnSync(python, ['-c', script, root], {
		encoding: 'utf8',
		env: { ...process.env, PYTHONPATH: path.join(repoRoot, 'src') },
	});
	assert.equal(output.status, 0, output.stderr);
	const pythonFiles = JSON.parse(output.stdout).map((file) =>
		path.relative(fs.realpathSync(root), file).split(path.sep).join('/'),
	);
	const { files } = discoverFiles([root]);
	assert.deepEqual(pythonFiles, relative(root, files));
	assert.deepEqual(pythonFiles, expectedOrder(root));
});
