import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { lintFiles } from '../src/node/checks.mjs';
import { discoverFiles } from '../src/node/discovery.mjs';

function tempDir() {
	return fs.mkdtempSync(path.join(os.tmpdir(), 'agentlint-fp-'));
}

function write(file, text) {
	fs.mkdirSync(path.dirname(file), { recursive: true });
	fs.writeFileSync(file, text, 'utf8');
}

function lintMessages(root) {
	const { files } = discoverFiles([root]);
	const { issues } = lintFiles(files, { root });
	return issues.map((issue) => issue.message);
}

function flagged(messages, needle) {
	return messages.some((message) => message.includes(needle));
}

const fence = (lines) => '```bash\n' + lines.join('\n') + '\n```\n';
const code = (tokens) => '# Rules\n\n' + tokens.map((t) => '`' + t + '`').join(' ') + '\n';

test('package manager flags before the script name are skipped', () => {
	const root = tempDir();
	write(
		path.join(root, 'AGENTS.md'),
		fence([
			'pnpm --filter web run build', 'pnpm --filter=web build', 'pnpm -F web test',
			'npm --prefix apps/web run test', 'yarn --cwd packages/app run lint', 'pnpm -C web build',
			'pnpm --dir web lint', 'bun run --cwd packages/app test', 'pnpm -r build',
			'pnpm -r --parallel lint', 'pnpm --workspace web run test', 'yarn --silent build',
			'npm run --if-present build', 'pnpm --filter web run missing-one',
		]),
	);
	write(path.join(root, 'package.json'), JSON.stringify({ scripts: { build: 'x', test: 'x', lint: 'x' } }));
	const messages = lintMessages(root);
	for (const bad of ['"--filter"', '"--prefix"', '"--cwd"', '"-C"', '"-r"', '"-F"', '"--dir"', '"run"']) {
		assert.ok(!flagged(messages, 'Package script ' + bad), bad);
	}
	assert.ok(flagged(messages, 'Package script "missing-one"'));
	assert.equal(messages.filter((m) => m.includes('Package script')).length, 1);
});

test('package manager builtins and tool binaries are not scripts', () => {
	const root = tempDir();
	const commands = [
		'npm install', 'npm i', 'pnpm add left-pad', 'npm remove left-pad', 'npm rm x', 'pnpm exec tsc',
		'pnpm dlx cowsay', 'bun x cowsay', 'npm create vite', 'npm init -y', 'npm publish', 'npm pack',
		'npm login', 'npm whoami', 'npm config list', 'npm cache clean', 'npm audit', 'npm outdated',
		'npm update', 'pnpm upgrade', 'npm link', 'npm unlink', 'npm why x', 'npm list', 'npm ls',
		'npm info x', 'npm view x', 'npm version patch', 'npm help', 'pnpm patch x', 'pnpm dedupe',
		'npm prune', 'npm rebuild', 'npm ci', 'pnpm store prune', 'bun pm ls', 'pnpm setup',
		'pnpm -w build', 'pnpm vitest run', 'pnpm turbo run build', "bun -e 'const a = 1'",
		'pnpm@10.33.2', 'npm "markdown checker"', 'npm run lint, fix it',
	];
	write(path.join(root, 'AGENTS.md'), fence(commands));
	write(path.join(root, 'package.json'), JSON.stringify({ scripts: { build: 'x', lint: 'x' } }));
	const messages = lintMessages(root);
	assert.deepEqual(messages.filter((m) => m.includes('Package script')), []);
});

test('package scripts defined in nested packages are found', () => {
	const root = tempDir();
	write(path.join(root, 'AGENTS.md'), 'Run `pnpm --filter web build` and `npm run nope`.\n');
	write(path.join(root, 'package.json'), JSON.stringify({ scripts: {} }));
	write(path.join(root, 'apps', 'web', 'package.json'), JSON.stringify({ scripts: { build: 'x' } }));
	const messages = lintMessages(root);
	assert.ok(!flagged(messages, 'Package script "build"'));
	assert.ok(flagged(messages, 'Package script "nope"'));
});

test('git refs and slash phrases are not paths', () => {
	const root = tempDir();
	const tokens = [
		'origin/main', 'origin/master', 'upstream/main', 'HEAD~1', 'refs/heads/main', 'refs/tags/v1.0',
		'origin/dev...HEAD', 'try/except', 'try/catch', 'if/else', 'async/await', 'stdin/stdout',
		'stdout/stderr', 'true/false', 'yes/no', 'on/off', 'get/set', 'push/pull', 'import/export',
		'input/output', 'client/server', 'request/response', 'encode/decode', 'serialize/deserialize',
		'and/or', 'http/https', 'ipv4/ipv6', 'utf-8/ascii', 'arm64/amd64', 'x86/x64', 'macos/linux',
		'windows/linux', 'prod/staging', 'dev/prod', 'light/dark', 'try/finally',
	];
	write(path.join(root, 'AGENTS.md'), code(tokens) + '\nSee `src/missing.py`.\n');
	const messages = lintMessages(root);
	for (const token of tokens) assert.ok(!flagged(messages, '"' + token + '"'), token);
	assert.ok(flagged(messages, 'src/missing.py'));
});

test('GitHub owner/repo references are not paths', () => {
	const root = tempDir();
	write(
		path.join(root, 'AGENTS.md'),
		'# Rules\n\n' +
			'- Public repository (`octo/sample`, MIT).\n' +
			'- [`octo/other-repo`](https://github.com/octo/other-repo)\n' +
			'- GitHub Actions (`uses: octo/tool`).\n' +
			'- Fork of `vercel/next.js`.\n' +
			'- See `src/missing.py` and [gone](./foo/bar.md).\n',
	);
	const messages = lintMessages(root);
	for (const token of ['octo/sample', 'octo/other-repo', 'octo/tool', 'vercel/next.js']) {
		assert.ok(!flagged(messages, '"' + token + '"'), token);
	}
	assert.ok(flagged(messages, 'src/missing.py'));
	assert.ok(flagged(messages, './foo/bar.md'));
});

test('placeholder paths are ignored', () => {
	const root = tempDir();
	const tokens = [
		'format-<language>.txt', 'src/<module>/index.ts', 'docs/{name}.md', 'src/${name}.ts',
		'docs/[slug].md', 'src/*.py', 'release/...', 'your_file.py', 'EXAMPLE_config.json',
		'lib/path/to/file.js', '.ts', '.md',
	];
	write(path.join(root, 'AGENTS.md'), code(tokens));
	const messages = lintMessages(root);
	assert.deepEqual(messages.filter((m) => m.includes('does not exist')), []);
});

test('negated existence mentions are ignored', () => {
	const root = tempDir();
	write(
		path.join(root, 'AGENTS.md'),
		'# Rules\n\n' +
			'- Managed with uv, there is no `requirements.txt`.\n' +
			'- There is no workspace-level `pyproject.toml` here.\n' +
			'- Run without `setup.cfg` present.\n' +
			'- Do not create `bar.json`.\n' +
			"- The project doesn't use `setup.py`.\n" +
			'- Managed with uv, there is no\n`constraints.txt`.\n' +
			'- A root `CONTEXT.md` does not exist yet.\n' +
			'- Do not edit `src/keep.py` by hand.\n',
	);
	const messages = lintMessages(root);
	for (const token of ['requirements.txt', 'pyproject.toml', 'setup.cfg', 'bar.json', 'setup.py', 'constraints.txt', 'CONTEXT.md']) {
		assert.ok(!flagged(messages, '"' + token + '"'), token + ' ' + JSON.stringify(messages));
	}
	assert.ok(flagged(messages, 'src/keep.py'));
});

test('bare filenames found anywhere in the repo are not missing', () => {
	const root = tempDir();
	write(
		path.join(root, 'AGENTS.md'),
		'# Rules\n\nEdit `requirements.txt`, `Dockerfile.cfg`, `tsconfig.json` and `nowhere.txt`.\n' +
			'But `docs/tsconfig.json` is explicit.\n',
	);
	write(path.join(root, 'pkg', 'requirements.txt'), '');
	write(path.join(root, 'docker', 'Dockerfile.cfg'), '');
	write(path.join(root, 'apps', 'web', 'tsconfig.json'), '{}');
	write(path.join(root, 'node_modules', 'x', 'nowhere.txt'), '');
	const messages = lintMessages(root);
	for (const token of ['requirements.txt', 'Dockerfile.cfg', '"tsconfig.json"']) {
		assert.ok(!flagged(messages, token), token + ' ' + JSON.stringify(messages));
	}
	assert.ok(flagged(messages, 'nowhere.txt'));
	assert.ok(flagged(messages, 'docs/tsconfig.json'));
});

test('Makefile multi-target rules, includes and nested Makefiles', () => {
	const root = tempDir();
	write(path.join(root, 'AGENTS.md'), fence(['make check', 'make test', 'make build', 'make lint', 'make frontend', 'make unit', 'make nope']));
	write(
		path.join(root, 'Makefile'),
		'VAR := 1\nOTHER = 2\nMORE ?= 3\nPLUS += 4\n.PHONY: check\n%.o: %.c\n\tcc $<\n' +
			'check test: deps\n\techo ok\nbuild lint:\n\techo ok\ninclude Makefile.frontend\n-include missing.mk\n',
	);
	write(path.join(root, 'Makefile.frontend'), 'frontend: install_frontend\n\techo ok\n');
	write(path.join(root, 'libs', 'core', 'Makefile'), 'unit tests:\n\techo ok\n');
	const messages = lintMessages(root);
	for (const name of ['check', 'test', 'build', 'lint', 'frontend', 'unit']) {
		assert.ok(!flagged(messages, 'Make target "' + name + '"'), name + ' ' + JSON.stringify(messages));
	}
	assert.ok(flagged(messages, 'Make target "nope"'));
});

test('nested Makefiles count when the root has none', () => {
	const root = tempDir();
	write(path.join(root, 'AGENTS.md'), fence(['make test', 'make lint']));
	write(path.join(root, 'libs', 'core', 'Makefile'), 'test tests:\n\techo ok\n');
	const messages = lintMessages(root);
	assert.ok(!flagged(messages, 'Make target "test"'), JSON.stringify(messages));
	assert.ok(flagged(messages, 'Make target "lint"'));
	assert.ok(!flagged(messages, 'no Makefile was found'));
});

test('Makefile include globs and include cycles', () => {
	const root = tempDir();
	write(path.join(root, 'AGENTS.md'), fence(['make alpha', 'make beta']));
	write(path.join(root, 'Makefile'), 'include mk/*.mk\ninclude Makefile\nalpha:\n\techo\n');
	write(path.join(root, 'mk', 'b.mk'), 'beta:\n\techo\ninclude ../Makefile\n');
	const messages = lintMessages(root);
	assert.ok(!flagged(messages, 'Make target "alpha"'), JSON.stringify(messages));
	assert.ok(!flagged(messages, 'Make target "beta"'), JSON.stringify(messages));
});
