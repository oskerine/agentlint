import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { lintFiles } from '../src/node/checks.mjs';
import { discoverFiles } from '../src/node/discovery.mjs';
import { lineSuppressions } from '../src/node/suppress.mjs';

function tempDir() {
	return fs.mkdtempSync(path.join(os.tmpdir(), 'agentlint-suppress-code-'));
}

function write(file, text) {
	fs.mkdirSync(path.dirname(file), { recursive: true });
	fs.writeFileSync(file, text, 'utf8');
}

function lintMessages(text) {
	const root = tempDir();
	write(path.join(root, 'AGENTS.md'), text);
	const { files } = discoverFiles([path.join(root, 'AGENTS.md')]);
	const { issues } = lintFiles(files, { root });
	return issues.map((issue) => issue.message);
}

test('suppressions in fenced code examples are ignored', () => {
	const text =
		'# Rules\n\n~~~markdown\n<!-- agentlint-disable -->\n~~~\n[tilde guide](docs/tilde-missing.md)\n\n```markdown\n<!-- agentlint-disable-next-line AGL-PATH-001 -->\n<!-- agentlint-disable-line AGL-PATH-001 -->\n<!-- agentlint-enable -->\n```\n[backtick guide](docs/backtick-missing.md)\n';
	const messages = lintMessages(text);
	assert.ok(messages.some((message) => message.includes('docs/tilde-missing.md')));
	assert.ok(messages.some((message) => message.includes('docs/backtick-missing.md')));
	const perLine = lineSuppressions(text);
	for (const number of [3, 4, 5, 8, 9, 10, 11, 12]) {
		assert.deepEqual(perLine.get(number), new Set());
	}
});

test('suppressions in inline code examples are ignored', () => {
	const text =
		'# Rules\n\nUse `<!-- agentlint-disable -->` in an example.\n[first](docs/first-missing.md)\nUse ``<!-- agentlint-enable -->`` with double backticks.\n[second](docs/second-missing.md)\nUse `<!-- agentlint-disable-next-line AGL-PATH-001 -->` here.\n[third](docs/third-missing.md)\nInline `<!-- agentlint-disable-line AGL-PATH-001 -->` example with [fourth](docs/fourth-missing.md).\n';
	const messages = lintMessages(text);
	for (const name of [
		'docs/first-missing.md',
		'docs/second-missing.md',
		'docs/third-missing.md',
		'docs/fourth-missing.md',
	]) {
		assert.ok(messages.some((message) => message.includes(name)), name);
	}
	const perLine = lineSuppressions(text);
	assert.deepEqual(perLine.get(4), new Set());
	assert.deepEqual(perLine.get(9), new Set());
});

test('real comments still suppress after inline code on the same line', () => {
	const text =
		'# Rules\n\nSee [hidden](docs/hidden.md) and `vendor/lib.js`. <!-- agentlint-disable-line AGL-PATH-001 -->\nSee [shown](docs/shown.md).\n<!-- agentlint-disable-next-line AGL-PATH-001 -->\nSee [skipped](docs/skipped.md).\n<!-- agentlint-disable AGL-PATH-001 -->\nSee [off](docs/off.md).\n<!-- agentlint-enable AGL-PATH-001 -->\nSee [on](docs/on.md).\n';
	const messages = lintMessages(text).join('\n');
	assert.ok(!messages.includes('docs/hidden.md'));
	assert.ok(messages.includes('docs/shown.md'));
	assert.ok(!messages.includes('docs/skipped.md'));
	assert.ok(!messages.includes('docs/off.md'));
	assert.ok(messages.includes('docs/on.md'));
});

test('an unmatched backtick does not hide a real comment', () => {
	const text =
		'# Rules\n\nA ` stray backtick before [hidden](docs/hidden.md). <!-- agentlint-disable-line AGL-PATH-001 -->\n';
	assert.deepEqual(lintMessages(text), []);
});
