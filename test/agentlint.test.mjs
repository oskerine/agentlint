import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

import { lintFiles, lintText } from '../src/node/checks.mjs';
import { discoverFiles } from '../src/node/discovery.mjs';
import { renderGithub } from '../src/node/render.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const bin = path.join(here, '..', 'bin', 'agentlint.mjs');

function tempDir() {
	return fs.mkdtempSync(path.join(os.tmpdir(), 'agentlint-test-'));
}

function write(file, text) {
	fs.mkdirSync(path.dirname(file), { recursive: true });
	fs.writeFileSync(file, text, 'utf8');
}

test('clean repo has no findings', () => {
	const root = tempDir();
	write(path.join(root, 'AGENTS.md'), '# Rules\n\n- Run `npm test` before committing.\n- Read `src/app.py` first.\n');
	write(path.join(root, 'src', 'app.py'), "print('hi')\n");
	write(path.join(root, 'package.json'), JSON.stringify({ scripts: { test: 'pytest' } }));
	const { files, warnings } = discoverFiles([root]);
	assert.deepEqual(warnings, []);
	assert.deepEqual(files.map((file) => path.basename(file)), ['AGENTS.md']);
	const { issues, filesChecked, totalTokens } = lintFiles(files, { root });
	assert.deepEqual(issues, []);
	assert.equal(filesChecked, 1);
	assert.ok(totalTokens > 0);
});

test('broken paths, links and commands are errors', () => {
	const root = tempDir();
	write(
		path.join(root, 'AGENTS.md'),
		'# Rules\n\nSee [the guide](docs/missing.md) and `src/missing.py`.\n\n```bash\nnpm run nope\nmake nope\n```\n',
	);
	write(path.join(root, 'package.json'), JSON.stringify({ scripts: { test: 'pytest' } }));
	write(path.join(root, 'Makefile'), 'test:\n\techo ok\n');
	const { files } = discoverFiles([path.join(root, 'AGENTS.md')]);
	const { issues } = lintFiles(files, { root });
	const messages = issues.map((issue) => issue.message);
	assert.ok(messages.some((message) => message.includes('docs/missing.md')));
	assert.ok(messages.some((message) => message.includes('src/missing.py')));
	assert.ok(messages.some((message) => message.includes('Package script "nope"')));
	assert.ok(messages.some((message) => message.includes('Make target "nope"')));
	assert.ok(issues.every((issue) => issue.severity === 'error'));
});

test('duplicate headings, lines and conflicting rules are reported', () => {
	const root = tempDir();
	write(
		path.join(root, 'CLAUDE.md'),
		'# Rules\n# Rules\n\n- Always use tabs for indentation.\n- Never use tabs for indentation.\n- Run the test suite before every push.\n- Run the test suite before every push.\n',
	);
	const { files } = discoverFiles([root]);
	const { issues } = lintFiles(files, { root });
	const ids = new Set(issues.map((issue) => issue.rule_id));
	assert.ok(ids.has('AGL-DUP-002'));
	assert.ok(ids.has('AGL-DUP-001'));
	assert.ok(ids.has('AGL-CONFLICT-001'));
	const conflict = issues.find((issue) => issue.rule_id === 'AGL-CONFLICT-001');
	assert.match(conflict.message, /Always use tabs/);
	assert.match(conflict.message, /Never use tabs/);
});

test('token budget is a warning', () => {
	const root = tempDir();
	write(path.join(root, 'AGENTS.md'), '# Rules\n\n' + 'Follow this long instruction carefully. '.repeat(30) + '\n');
	const { files } = discoverFiles([root]);
	const { issues, totalTokens } = lintFiles(files, { root, maxTokens: 50 });
	assert.ok(totalTokens > 50);
	const token = issues.find((issue) => issue.rule_id === 'AGL-TOKEN-001');
	assert.ok(token);
	assert.equal(token.severity, 'warning');
});

test('discovery skips node_modules and .git but finds nested SKILL.md', () => {
	const root = tempDir();
	write(path.join(root, 'node_modules', 'pkg', 'AGENTS.md'), '# Ignored\n');
	write(path.join(root, '.git', 'AGENTS.md'), '# Ignored too\n');
	write(path.join(root, 'skills', 'demo', 'SKILL.md'), '# Skill\n');
	const { files, warnings } = discoverFiles([root]);
	assert.deepEqual(warnings, []);
	assert.deepEqual(files.map((file) => path.relative(root, file).split(path.sep).join('/')), ['skills/demo/SKILL.md']);
});

test('CLI emits JSON and applies fail-on thresholds', () => {
	const root = tempDir();
	write(path.join(root, 'AGENTS.md'), '# Rules\n# Rules\n\n- Repeat this instruction exactly.\n- Repeat this instruction exactly.\n');
	const first = spawnSync(process.execPath, [bin, 'check', '.', '--format', 'json'], { cwd: root, encoding: 'utf8' });
	assert.equal(first.status, 1, first.stderr);
	const data = JSON.parse(first.stdout);
	assert.ok(data.summary.findings >= 2);
	assert.equal(data.summary.errors, 0);
	assert.ok(data.summary.warnings >= 2);
	const second = spawnSync(process.execPath, [bin, 'check', '.', '--format', 'json', '--fail-on', 'error'], { cwd: root, encoding: 'utf8' });
	assert.equal(second.status, 0, second.stderr);
	const third = spawnSync(process.execPath, [bin, 'check', '.', '--fail-on', 'never'], { cwd: root, encoding: 'utf8' });
	assert.equal(third.status, 0, third.stderr);
});

test('GitHub annotations escape properties and message text', () => {
	const annotation = renderGithub([
		{ rule_id: 'AGL-PATH-001', severity: 'error', file: 'dir/a,b.md', line: 4, message: 'Bad: 50%', fix: 'Fix it\nnow' },
	]);
	assert.ok(annotation.startsWith('::error file=dir/a%2Cb.md,line=4,title=AGL-PATH-001::'));
	assert.ok(annotation.includes('50%25'));
	assert.ok(annotation.includes('%0A'));
});

test('direct lintText reports relative file', () => {
	const result = lintText('# H\n\n`missing/file.txt`\n', { displayPath: 'AGENTS.md', fileDir: path.resolve('.'), root: path.resolve('.') });
	assert.ok(result.tokens > 0);
	assert.ok(result.issues.some((issue) => issue.file === 'AGENTS.md'));
});
