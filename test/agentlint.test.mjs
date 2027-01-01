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

test('SARIF reports rules, locations and fixes and respects --fail-on', () => {
	const root = tempDir();
	write(path.join(root, 'docs #1', 'AGENTS.md'), '# Rules\n# Rules\n\n`src/gone.py`\n`src/other.py`\n');
	const args = [bin, 'check', '.', '--format', 'sarif', '--fail-on'];
	const options = { cwd: root, encoding: 'utf8' };
	const report = spawnSync(process.execPath, [...args, 'never'], options);
	assert.equal(report.status, 0, report.stderr);
	const log = JSON.parse(report.stdout);
	assert.equal(log.version, '2.1.0');
	assert.equal(log.runs.length, 1);
	const [run] = log.runs;
	const { driver } = run.tool;
	assert.equal(driver.name, 'agentlint');
	assert.equal(driver.version, JSON.parse(fs.readFileSync(path.join(here, '..', 'package.json'), 'utf8')).version);
	assert.deepEqual(driver.rules.map((rule) => rule.id), ['AGL-DUP-002', 'AGL-PATH-001']);
	assert.deepEqual(run.results.map((r) => [r.ruleId, r.level]), [
		['AGL-DUP-002', 'warning'],
		['AGL-PATH-001', 'error'],
		['AGL-PATH-001', 'error'],
	]);
	const result = run.results[1];
	assert.ok(result.message.text.includes('Path "src/gone.py" does not exist'));
	assert.ok(result.message.text.includes('Fix: Fix the path'));
	const { physicalLocation } = result.locations[0];
	assert.equal(physicalLocation.artifactLocation.uri, 'docs%20%231/AGENTS.md');
	assert.equal(physicalLocation.region.startLine, 4);
	assert.equal(spawnSync(process.execPath, [...args, 'error'], options).status, 1);
});

test('SARIF clean run has no rules or results', () => {
	const root = tempDir();
	write(path.join(root, 'AGENTS.md'), '# Rules\n');
	const report = spawnSync(process.execPath, [bin, 'check', '.', '--format', 'sarif'], { cwd: root, encoding: 'utf8' });
	assert.equal(report.status, 0, report.stderr);
	const [run] = JSON.parse(report.stdout).runs;
	assert.deepEqual(run.tool.driver.rules, []);
	assert.deepEqual(run.results, []);
});

test('SARIF missing path keeps stdout valid', () => {
	const report = spawnSync(process.execPath, [bin, 'check', 'missing-path', '--format', 'sarif', '--fail-on', 'never'], {
		cwd: tempDir(), encoding: 'utf8',
	});
	assert.equal(report.status, 2);
	assert.match(report.stderr, /path not found/);
	assert.deepEqual(JSON.parse(report.stdout).runs[0].results, []);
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

test('English make phrases are not treated as targets', () => {
	const root = tempDir();
	write(path.join(root, 'AGENTS.md'), '# Rules\n\nUse `make sure` tests pass and `make it` clear.\n\n```bash\nmake test\n```\n');
	write(path.join(root, 'Makefile'), 'lint:\n\techo ok\n');
	const { files } = discoverFiles([root]);
	const { issues } = lintFiles(files, { root });
	const messages = issues.map((issue) => issue.message);
	assert.ok(!messages.some((message) => message.includes('Make target "sure"')));
	assert.ok(!messages.some((message) => message.includes('Make target "it"')));
	assert.ok(messages.some((message) => message.includes('Make target "test"')));
});

test('slash phrases and generated paths are not missing files', () => {
	const root = tempDir();
	write(
		path.join(root, 'AGENTS.md'),
		'# Rules\n\nSupport `and/or`, `read/write`, and `CI/CD`.\nSee `dist/index.js`, `coverage/lcov.info` and `artifacts/out.js`.\nKeep `src/missing.py`.\n',
	);
	write(path.join(root, '.gitignore'), 'artifacts/\n');
	const { files } = discoverFiles([root]);
	const { issues } = lintFiles(files, { root });
	const messages = issues.map((issue) => issue.message);
	assert.ok(!messages.some((message) => message.includes('and/or')));
	assert.ok(!messages.some((message) => message.includes('read/write')));
	assert.ok(!messages.some((message) => message.includes('CI/CD')));
	assert.ok(!messages.some((message) => message.includes('dist/index.js')));
	assert.ok(!messages.some((message) => message.includes('coverage/lcov.info')));
	assert.ok(!messages.some((message) => message.includes('artifacts/out.js')));
	assert.ok(messages.some((message) => message.includes('src/missing.py')));
});

test('apostrophes in conflict checks', () => {
	const root = tempDir();
	function conflicts(text) {
		const { issues } = lintText(text, { displayPath: 'AGENTS.md', fileDir: root, root });
		return issues.filter((issue) => issue.rule_id === 'AGL-CONFLICT-001');
	}

	for (const word of ["Don't", 'Don\u2019t']) {
		const found = conflicts(`- Always run tests before merging.\n- ${word} run tests before merging.`);
		assert.deepEqual(found.map((issue) => issue.line), [2]);
		assert.ok(found[0].message.includes(word));
		assert.deepEqual(conflicts(`- ${word} use tabs.\n- Use spaces.`), []);
	}
});

test('negated style rules are consistent', () => {
	const root = tempDir();
	write(path.join(root, 'AGENTS.md'), '# Rules\n\n- Never use tabs for indentation.\n- Use spaces for indentation.\n');
	let { files } = discoverFiles([root]);
	let { issues } = lintFiles(files, { root });
	assert.ok(!issues.some((issue) => issue.rule_id === 'AGL-CONFLICT-001'));

	write(path.join(root, 'CLAUDE.md'), '# Rules\n\n- Use tabs for indentation.\n- Use spaces for indentation.\n');
	({ files } = discoverFiles([path.join(root, 'CLAUDE.md')]));
	({ issues } = lintFiles(files, { root }));
	assert.ok(issues.some((issue) => issue.rule_id === 'AGL-CONFLICT-001'));
});

test('duplicate headings are scoped by parent section', () => {
	const root = tempDir();
	write(path.join(root, 'AGENTS.md'), '# Backend\n## Testing\nRun backend tests.\n\n# Frontend\n## Testing\nRun frontend tests.\n');
	let { files } = discoverFiles([root]);
	let { issues } = lintFiles(files, { root });
	assert.ok(!issues.some((issue) => issue.rule_id === 'AGL-DUP-002'));

	write(path.join(root, 'CLAUDE.md'), '# Backend\n## Testing\nOne.\n## Testing\nTwo.\n');
	({ files } = discoverFiles([path.join(root, 'CLAUDE.md')]));
	({ issues } = lintFiles(files, { root }));
	assert.ok(issues.some((issue) => issue.rule_id === 'AGL-DUP-002'));
});

test('inline comments and config can suppress findings', () => {
	const root = tempDir();
	write(
		path.join(root, 'AGENTS.md'),
		'# Rules\n\n<!-- agentlint-disable-next-line AGL-PATH-001 -->\nSee `src/missing.py`.\nSee `src/also-missing.py`. <!-- agentlint-disable-line AGL-PATH-001 -->\n<!-- agentlint-disable AGL-CMD-001 -->\nRun `npm run missing-script`.\n<!-- agentlint-enable AGL-CMD-001 -->\nStill `src/visible-missing.py`.\n',
	);
	write(path.join(root, 'package.json'), JSON.stringify({ scripts: { test: 'pytest' } }));
	const { files } = discoverFiles([path.join(root, 'AGENTS.md')]);
	let { issues } = lintFiles(files, { root });
	let messages = issues.map((issue) => issue.message);
	assert.ok(!messages.some((message) => message.includes('src/missing.py')));
	assert.ok(!messages.some((message) => message.includes('src/also-missing.py')));
	assert.ok(!messages.some((message) => message.includes('missing-script')));
	assert.ok(messages.some((message) => message.includes('src/visible-missing.py')));

	({ issues } = lintFiles(files, { root, disabledRules: new Set(['AGL-PATH-001']) }));
	assert.ok(!issues.some((issue) => issue.rule_id === 'AGL-PATH-001'));
});

test('CLI missing path exits 2', () => {
	const root = tempDir();
	const result = spawnSync(process.execPath, [bin, 'check', 'does-not-exist'], { cwd: root, encoding: 'utf8' });
	assert.equal(result.status, 2, result.stderr);
	assert.match(result.stdout, /path not found/);
});

test('CLI config disables rules', () => {
	const root = tempDir();
	write(path.join(root, 'AGENTS.md'), '# Rules\n\nSee `src/missing.py`.\n');
	write(path.join(root, '.agentlint.json'), JSON.stringify({ disable: ['AGL-PATH-001'] }));
	const result = spawnSync(process.execPath, [bin, 'check', '.', '--format', 'json'], { cwd: root, encoding: 'utf8' });
	assert.equal(result.status, 0, result.stderr);
	const data = JSON.parse(result.stdout);
	assert.equal(data.summary.findings, 0);
});

test('monorepo walks up to root package scripts', () => {
	const root = tempDir();
	write(path.join(root, 'package.json'), JSON.stringify({ scripts: { build: 'echo root' } }));
	write(path.join(root, 'packages', 'api', 'package.json'), JSON.stringify({ scripts: { test: 'echo' } }));
	write(path.join(root, 'packages', 'api', 'CLAUDE.md'), 'Run `npm run build`.\n');
	const { files } = discoverFiles([path.join(root, 'packages', 'api', 'CLAUDE.md')]);
	const { issues } = lintFiles(files, { root });
	assert.deepEqual(issues, []);
});

test('non-UTF-8 instruction files are AGL-IO-001', () => {
	const root = tempDir();
	const file = path.join(root, 'AGENTS.md');
	fs.writeFileSync(file, Buffer.from([0x23, 0x20, 0x52, 0x0a, 0xff, 0xfe, 0x0a]));
	const { files } = discoverFiles([file]);
	const { issues, filesChecked } = lintFiles(files, { root });
	assert.equal(filesChecked, 0);
	assert.deepEqual(issues.map((issue) => issue.rule_id), ['AGL-IO-001']);
});

test('encoded link delimiters are part of the filename', () => {
	const root = tempDir();
	const file = path.join(root, 'AGENTS.md');
	write(path.join(root, 'docs/C#.md'), '');
	write(path.join(root, 'docs/index.md'), '');
	write(file, '[Guide](docs/C%23.md?view=raw#intro) and [Copy](docs/index.md%3Fcopy)\n');

	const { issues } = lintFiles([file], { root });
	assert.deepEqual(issues.map((issue) => issue.message), ['Link target "docs/index.md%3Fcopy" does not exist']);
});

test('line numbers and ranges are stripped for local path checks', () => {
	const root = tempDir();
	write(path.join(root, 'src/app.py'), '');
	write(path.join(root, '.gitignore'), 'artifacts/\n');
	const text = [
		'[one](src/missing.py:42) [range](src/other.py:42-50)',
		'`src/third.py:42` `src/fourth.py:42-50`',
		'[ok](src/app.py:42) `src/app.py:42-50`',
		'[url](https://example.org:42) `src/:name.py:42` `artifacts/out.py:42`',
	].join('\n');
	const { issues } = lintText(text, { displayPath: 'AGENTS.md', fileDir: root, root });
	assert.deepEqual(issues.filter(i => i.rule_id === 'AGL-PATH-001').map(i => i.line), [1, 1, 2, 2]);
});
