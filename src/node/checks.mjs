/** Lint rules for AGENTS.md, CLAUDE.md and SKILL.md files. */
import fs from 'node:fs';
import path from 'node:path';
import { isRuleFile, stripFrontMatter } from './discovery.mjs';
import { GitIgnore, isGeneratedOrIgnored, isSlashPhrase } from './ignore.mjs';
import { applySuppressions } from './suppress.mjs';

const LINK_RE = /!?\[[^\]]*\]\(([^)]+)\)/g;
const INLINE_CODE_RE = /`([^`\n]+)`/g;
const HEADING_RE = /^(#{1,6})\s+(.+?)\s*#*\s*$/;
const PATH_EXT_RE = /\.(?:md|markdown|py|pyi|ts|tsx|js|jsx|mjs|cjs|json|jsonc|ya?ml|toml|ini|cfg|sh|bash|zsh|ps1|bat|cmd|go|rs|rb|java|kt|swift|c|cc|cpp|h|hpp|css|scss|html|htm|txt|lock|sql|proto|graphql|tf|tfvars)$/i;
const MAKE_RE = /\bmake\s+([A-Za-z0-9_.][A-Za-z0-9_.-]*)/g;
const DIRECTIVE_RE = /^(always|never|do not|don't|must not|should not|must|should|avoid|prefer)\b(.*)$/i;
const NEGATIVE = new Set(['never', 'do not', "don't", 'must not', 'should not', 'avoid']);
const PACKAGE_BUILTINS = new Set([
	'add', 'audit', 'cache', 'ci', 'config', 'create', 'dedupe', 'deploy', 'dlx', 'exec',
	'explain', 'fund', 'help', 'i', 'info', 'init', 'install', 'link', 'list', 'login',
	'logout', 'ls', 'outdated', 'pack', 'patch', 'prune', 'publish', 'rebuild', 'remove',
	'rm', 'search', 'set', 'store', 'unlink', 'up', 'update', 'version', 'view', 'why',
	'whoami', 'x',
]);
const SHELL_LANGS = new Set([
	'', 'sh', 'bash', 'zsh', 'shell', 'console', 'terminal', 'powershell', 'pwsh', 'ps',
	'text', 'txt',
]);
const STYLE_PAIRS = [
	[
		'tabs',
		'spaces',
		/\b(?:use|prefer|indent(?:ation)?\s+with)\s+tabs?\b/i,
		/\b(?:use|prefer|indent(?:ation)?\s+with)\s+(?:2|4)?\s*spaces?\b/i,
	],
	[
		'single quotes',
		'double quotes',
		/\b(?:use|prefer)\s+single\s+quotes?\b/i,
		/\b(?:use|prefer)\s+double\s+quotes?\b/i,
	],
];
const MAKE_ENGLISH = new Set([
	'a', 'about', 'an', 'any', 'available', 'better', 'best', 'certain', 'change', 'changes',
	'clear', 'each', 'easier', 'easy', 'every', 'for', 'from', 'good', 'her', 'him', 'his',
	'into', 'it', 'its', 'less', 'me', 'more', 'my', 'no', 'of', 'our', 'out', 'over',
	'possible', 'progress', 'sense', 'some', 'sure', 'surely', 'that', 'the', 'their', 'them',
	'these', 'this', 'those', 'to', 'up', 'us', 'use', 'with', 'you', 'your',
]);
const NEGATION_RE = /\b(?:never|avoid|don't|do\s+not|must\s+not|should\s+not|cannot|can't)\b/i;

// --- Package manager command parsing -------------------------------------------------

const PM_START_RE = /(?<![\w./@-])(npm|pnpm|yarn|bun)(?![\w.-])/g;
const PM_RUN_WORDS = new Set(['run', 'run-script']);
const PM_EXEC_WORDS = new Set(['exec', 'x', 'dlx']);
const PM_VALUE_OPTIONS = new Set([
	'--filter', '-F', '--filter-prod', '-C', '--dir', '--prefix', '--cwd', '--workspace',
	'--package', '-p', '--registry', '--userconfig', '--cache', '--loglevel', '--omit',
	'--include', '--tag', '--access', '--shell-mode', '-c', '--config', '--tsconfig-override',
	'--env-file', '--conditions', '--import', '--preload', '--require', '--loader', '--define',
	'-d', '--reporter', '--timeout', '--grep', '--workspace-concurrency', '-e', '--eval', '--print',
]);
// Options whose value is a directory or package: a following "run" belongs to the
// package manager. Other value options only take a value before the script name.
const PM_SCOPE_OPTIONS = new Set([
	'--filter', '-F', '--filter-prod', '-C', '--dir', '--prefix', '--cwd', '--workspace', '-w',
]);
const PM_TOOL_BINARIES = new Set([
	'vitest', 'jest', 'eslint', 'tsc', 'prettier', 'biome', 'turbo', 'tsx', 'webpack', 'vite',
	'playwright', 'mocha', 'rollup', 'esbuild', 'supabase', 'next', 'nx',
	'changeset', 'changesets', 'wrangler', 'drizzle-kit', 'prisma', 'storybook', 'astro',
	'nuxt', 'svelte-kit', 'cypress', 'knip', 'oxlint', 'oxfmt', 'typedoc', 'tsup', 'unbuild',
	'tsdown', 'rimraf', 'concurrently', 'husky', 'lint-staged', 'swc', 'babel', 'nodemon',
	'pm2', 'serve',
]);
const PM_PROSE_WORDS = new Set([
	'or', 'and', 'not', 'only', 'monorepo', 'monorepos', 'repo', 'repos', 'project', 'projects',
	'package', 'packages', 'workspace', 'workspaces', 'instead', 'here', 'too', 'also', 'for',
	'with', 'to', 'from', 'in', 'on', 'is', 'are', 'will', 'can', 'should', 'must', 'if',
	'when', 'that', 'this', 'it', 'as', 'by', 'at', 'of', 'the', 'a', 'an', 'over', 'vs',
	'versus', 'rather', 'than', 'still', 'just', 'never', 'always', 'scripts', 'script',
	'commands', 'command', 'cli', 'tool', 'tools', 'manager', 'lockfile', 'lock', 'cache',
	'store', 'registry', 'version',
]);
const PM_PROSE_BEFORE_RE = /\b(?:uses?|using|prefer|with|via|from|not|or|and|for|like|vs\.?|versus|over|instead\s+of|only)\s+$/i;
const PM_EXTRA_BUILTINS = new Set([
	'upgrade', 'env', 'setup', 'self-update', 'workspaces', 'workspace', 'down', 'uninstall',
	'dist-tag', 'dist-tags', 'pm', 'pkg', 'root', 'bin', 'bugs', 'docs', 'repo', 'home', 'owner',
	'team', 'star', 'unpublish', 'deprecate', 'licenses', 'completion', 'doctor', 'install-test',
	'it', 'run', 'run-script', 'test', 'start', 'stop', 'restart',
]);
const PM_SCRIPT_BUILTINS = new Set(['test', 'start', 'stop', 'restart']);
const SCRIPT_FILE_EXT_RE = /\.(?:[cm]?[jt]sx?|py|rb|sh|bash|json|wasm)$/i;
const SCRIPT_NAME_RE = /^[A-Za-z_][A-Za-z0-9_:@./-]*$/;

function splitCommandSegments(text) {
	return text.split(/&&|\|\||[;|]/);
}

function stripChars(value, chars) {
	let start = 0;
	let end = value.length;
	while (start < end && chars.includes(value[start])) start++;
	while (end > start && chars.includes(value[end - 1])) end--;
	return value.slice(start, end);
}

function rstripChars(value, chars) {
	let end = value.length;
	while (end > 0 && chars.includes(value[end - 1])) end--;
	return value.slice(0, end);
}

function packageScriptFromTokens(tokens) {
	let index = 0;
	let sawRun = false;
	while (index < tokens.length) {
		const token = tokens[index];
		if (token.startsWith('-') && token !== '-') {
			const name = token.split('=', 1)[0];
			const takesValue = PM_VALUE_OPTIONS.has(name) && (!sawRun || PM_SCOPE_OPTIONS.has(name));
			if (!token.includes('=') && takesValue && index + 1 < tokens.length) index += 2;
			else index += 1;
			continue;
		}
		if (PM_RUN_WORDS.has(token) && !sawRun) {
			sawRun = true;
			index += 1;
			continue;
		}
		break;
	}
	if (index >= tokens.length) return null;
	const name = tokens[index];
	const lowered = name.toLowerCase();
	if (PM_TOOL_BINARIES.has(lowered)) return null;
	if (!sawRun) {
		if (PM_EXEC_WORDS.has(lowered)) return null;
		if (PACKAGE_BUILTINS.has(lowered) && !PM_SCRIPT_BUILTINS.has(lowered)) return null;
		if (PM_EXTRA_BUILTINS.has(lowered) && !PM_SCRIPT_BUILTINS.has(lowered)) return null;
		if (PM_PROSE_WORDS.has(lowered) || /^[A-Z]{2,}$/.test(name)) return null;
	}
	for (const tok of tokens.slice(0, index)) {
		if (['-e', '--eval', '--print', '-p'].includes(tok.split('=', 1)[0])) return null;
	}
	if (name.startsWith('-') || name.startsWith('~') || name.startsWith('/') || name.startsWith('$')) return null;
	if (name === '.' || name === '..') return null;
	if ([...'<>{}[]*$|'].some((ch) => name.includes(ch))) return null;
	if (name.includes('...') || name.includes('\u2026') || name.includes('YOUR_') || name.includes('EXAMPLE_')) return null;
	if (['-', ':', '/', '.'].some((ch) => name.endsWith(ch))) return null;
	if (SCRIPT_FILE_EXT_RE.test(name)) return null;
	if (name.includes('/') && name.startsWith('./')) return null;
	if (!SCRIPT_NAME_RE.test(name)) return null;
	return name;
}

function* packageMentions(text) {
	for (const segment of splitCommandSegments(text)) {
		const re = new RegExp(PM_START_RE.source, 'g');
		let match;
		while ((match = re.exec(segment)) !== null) {
			const before = segment.slice(0, match.index);
			const rest = segment.slice(match.index + match[0].length);
			if (!/^\s/.test(rest)) continue;
			const parts = rest.trim().split(/\s+/);
			const firstWord = parts[0] ? rstripChars(stripChars(parts[0], '"\x27()\u0060'), ',\u0060') : '';
			if (!PM_RUN_WORDS.has(firstWord) && PM_PROSE_BEFORE_RE.test(before)) continue;
			const tokens = [];
			for (const raw of rest.split(/\s+/)) {
				if (!raw) continue;
				if (['"', "'", '\u201c', '\u2018'].includes(raw[0])) {
					tokens.push('\u0000');
					continue;
				}
				const tok = rstripChars(stripChars(raw, '"\'()\u0060'), ',\u0060');
				if (tok) tokens.push(tok);
			}
			const name = packageScriptFromTokens(tokens);
			if (name !== null) yield name;
		}
	}
}

// --- Path reference filtering ---------------------------------------------------------

const GIT_REF_RE = /^(?:(?:origin|upstream|remotes?)\/[\w./@+-]+|refs\/(?:heads|tags|remotes|pull)\/.*|HEAD(?:[~^]\d*)*|[\w.-]+\.{2,3}[\w./-]+)$/;
const EXTRA_SLASH_PHRASES = new Set([
	'try/except', 'try/catch', 'try/finally', 'if/else', 'async/await', 'stdin/stdout',
	'stdout/stderr', 'stdin/stdout/stderr', 'get/set', 'serialize/deserialize',
	'request/response', 'ipv4/ipv6', 'utf-8/ascii', 'utf8/ascii', 'arm64/amd64', 'amd64/arm64',
	'x86/x64', 'x64/x86', 'macos/linux', 'linux/macos', 'windows/linux', 'linux/windows',
	'prod/staging', 'staging/prod', 'dev/prod', 'prod/dev', 'light/dark', 'dark/light',
	'frontend/backend', 'client/server',
]);
const LINE_SUFFIX_RE = /:\d+(?:-\d+)?$/;
const PLACEHOLDER_RE = /(?:<[^>]*>|\{[^}]*\}|\[[^\]]*\]|\*|\.{3}|\u2026|(?:^|[/_.-])(?:YOUR|EXAMPLE)[_.-]|(?:^|\/)path\/to\/|:|\\|\$)/i;
const BARE_EXT_RE = /^\.[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)+$|^\.[A-Za-z0-9]+$/;
const URL_SCHEME_PREFIXES = [
	'http://', 'https://', 'ftp://', 'ws://', 'wss://', 'ssh://', 'git://',
	'file://', 'mailto:', 'tel:', 'data:',
];
const PLACEHOLDER_PATH_RE = /(?:^path\/to(?:\/|$)|\b(?:YYYY|MM|DD)[-_](?:MM|DD|YYYY)\b|^\.\/(?:module|file|example|component|service|utils?)$)/i;
const PLACEHOLDER_STEM_RE = /^(?:foo|bar|baz|qux|example|sample|demo|dummy|placeholder|template|kebab-case|snake_case|camel-?case|pascal-?case|my[-_]?(?:file|app|module|component|service|plugin|test|script|package)|your[-_]?(?:file|app|module|component|service|plugin|test|script|package)|name|filename|specific_test|newcommand)(?:\.[A-Za-z0-9_-]+)*$/i;
const PLACEHOLDER_PASCAL_RE = /^(?:Your|My)[A-Z][A-Za-z0-9]*(?:\.[A-Za-z0-9_-]+)*$/;
const DOMAIN_MODULE_RE = /^[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:com|org|net|io|dev|app|ai|co|edu|gov|gg|me|in|xyz|sh|rs|uk|de|fr|jp|cn|cloud|tech|tools|pkg)\//i;
const ALL_CAPS_SLASH_RE = /^[A-Z0-9_]{2,}(?:\/[A-Z0-9_]{2,})+$/;
const TAILWIND_OPACITY_RE = /^(?:bg|text|border|ring|fill|stroke|from|via|to|divide|outline|shadow|accent|caret|decoration|placeholder)-[a-z0-9-]+\/\d{1,3}$/;
const ARITY_RE = /^[a-z_][a-z0-9_?!]*\/\d{1,2}$/;
const BRANCH_PREFIXES = new Set([
	'feature', 'feat', 'fix', 'bugfix', 'hotfix', 'chore', 'release', 'claude', 'codex',
	'copilot', 'cursor', 'devin', 'agent', 'ci', 'docs', 'refactor', 'test', 'perf', 'wip',
]);
const REMOVED_HEADING_RE = /\b(?:removed|deleted|deprecated|legacy\s+files?|changelog|migration\s+history)\b/i;
const GENERIC_BARE_AFTER_RE = /^\s*(?:\x60|\*|_)*\s*(?:files?|configs?|manifests?|templates?|entries|directories|folders)\b/i;
const GENERIC_BARE_BEFORE_RE = /\b(?:each|every|any|a|an|root|appropriate|new|create|creating|per[-\s]+\w+)\s+(?:\x60|\*|_)*$/i;
const TEMPLATE_DIR_NAMES = new Set(['templates', 'template', 'archetypes', 'scaffolds', 'boilerplates']);
const DOC_DIR_NAMES = new Set(['docs', 'doc', 'documentation', 'user-guide', 'user-guide-zh']);
const DUP_METADATA_RE = /^(?:impact|version|placeholders|status|priority|category|severity|author|license|owner|stage|phase|type|tags|level)\s*:/i;
const PROJECT_MANIFESTS = new Set([
	'package.json', 'pyproject.toml', 'Cargo.toml', 'go.mod', 'pom.xml',
	'build.gradle', 'build.gradle.kts', 'setup.py',
]);
const NEGATED_BEFORE_RE = /(?:\bno\b|\bwithout\b|\bnot\s+(?:use|using|have|create|need)\b|\b(?:doesn['\u2019]t|does\s+not|don['\u2019]t|do\s+not|never)\s+(?:use|uses|have|has|create|need|include|ship|contain|require)\b|\bavoid\s+(?:creating|adding)\b)[^.;!?]*$/i;
const NEGATED_AFTER_RE = /^[^.;!?]*?\b(?:does\s+not\s+exist|doesn['\u2019]t\s+exist|is\s+(?:absent|missing)|not\s+(?:present|created|needed|required)|may\s+not\s+exist|might\s+not\s+exist)\b/i;
const GITHUB_CONTEXT_RE = /(?:github\.com\/|\buses:|\bgithub:|\brepositor(?:y|ies)\b|\brepos?\b|\bgithub\b|\bgh\s+(?:repo|api|pr|issue)|\bfork(?:s|ed)?\b|\bremote\b)/i;
const PATH_LIKE_FIRST_SEGMENTS = new Set([
	'api', 'app', 'apps', 'assets', 'bin', 'build', 'client', 'cmd', 'config', 'configs',
	'coverage', 'dist', 'doc', 'docs', 'example', 'examples', 'include', 'internal', 'lib',
	'libs', 'packages', 'pkg', 'public', 'script', 'scripts', 'server', 'src', 'static',
	'test', 'tests', 'tool', 'tools', 'types', 'typings', 'web', 'crates', 'components',
	'pages', 'fixtures', 'spec', 'specs', 'e2e', 'styles', 'hooks', 'utils', 'shared',
	'common', 'core', 'data', 'images', 'locale', 'locales', 'migrations', 'plugins',
	'services', 'site', 'source', 'templates', 'themes', 'vendor', '.github', '.changeset',
]);
const REPO_INDEX_SKIP = new Set(['.git', 'node_modules', 'dist', 'build', '__pycache__', '.venv', 'venv', 'vendor']);

function isDir(p) {
	try {
		return fs.statSync(p).isDirectory();
	} catch {
		return false;
	}
}

function isFile(p) {
	try {
		return fs.statSync(p).isFile();
	} catch {
		return false;
	}
}

function compareCodePoints(a, b) {
	const left = Array.from(a);
	const right = Array.from(b);
	const length = Math.min(left.length, right.length);
	for (let i = 0; i < length; i++) {
		const diff = left[i].codePointAt(0) - right[i].codePointAt(0);
		if (diff !== 0) return diff;
	}
	return left.length - right.length;
}

function ambiguousMessage(name, matches) {
	const examples = matches.slice(0, 3).join(', ');
	const more = matches.length > 3 ? ', and ' + (matches.length - 3) + ' more' : '';
	return 'Bare filename "' + name + '" matches ' + matches.length + ' files in different directories: ' + examples + more;
}

class RepoIndex {
	constructor(root) {
		this.root = root;
		this.basenames = null;
		this.nestedScripts = null;
		this.hasPackage = null;
		this.nestedTargets = null;
		this.workspaceRootsCache = null;
		this.packageDeps = null;
	}

	*walk() {
		const stack = [this.root];
		while (stack.length) {
			const current = stack.pop();
			let entries;
			try {
				entries = fs.readdirSync(current, { withFileTypes: true });
			} catch {
				continue;
			}
			const dirs = [];
			const filenames = [];
			for (const entry of entries) {
				const full = path.join(current, entry.name);
				let isDirectory = entry.isDirectory();
				let isRegular = entry.isFile();
				if (entry.isSymbolicLink()) {
					isRegular = isFile(full) && !isDir(full);
				}
				if (isDirectory) {
					if (!REPO_INDEX_SKIP.has(entry.name)) dirs.push(entry.name);
				} else if (isRegular) {
					filenames.push(entry.name);
				}
			}
			for (const d of dirs) stack.push(path.join(current, d));
			yield [current, filenames];
		}
	}

	indexBasenames() {
		if (this.basenames === null) {
			this.basenames = new Map();
			for (const [current, filenames] of this.walk()) {
				for (const f of filenames) {
					if (!this.basenames.has(f)) this.basenames.set(f, []);
					this.basenames.get(f).push(displayPath(path.join(current, f), this.root));
				}
			}
			for (const paths of this.basenames.values()) paths.sort(compareCodePoints);
		}
		return this.basenames;
	}

	hasBasename(name) {
		return this.indexBasenames().has(name);
	}

	basenamePaths(name) {
		return [...(this.indexBasenames().get(name) ?? [])];
	}

	scanManifests() {
		const scripts = new Set();
		const deps = new Set();
		const targets = new Set();
		let hasPackage = false;
		for (const [current, filenames] of this.walk()) {
			if (filenames.includes('package.json')) {
				hasPackage = true;
				const pkgPath = path.join(current, 'package.json');
				const found = packageScripts(pkgPath);
				if (found) for (const s of found) scripts.add(s);
				try {
					const data = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
					if (data && typeof data === 'object') {
						for (const field of ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies']) {
							const block = data[field];
							if (block && typeof block === 'object') {
								for (const k of Object.keys(block)) deps.add(k.toLowerCase());
							}
						}
					}
				} catch {}
			}
			for (const filename of filenames) {
				if (['Makefile', 'makefile', 'GNUmakefile'].includes(filename) || filename.endsWith('.mk')) {
					for (const t of makeTargets(path.join(current, filename), this.root)) targets.add(t);
				}
			}
		}
		this.nestedScripts = scripts;
		this.packageDeps = deps;
		this.hasPackage = hasPackage;
		this.nestedTargets = targets;
	}

	getNestedScripts() {
		if (this.nestedScripts === null) this.scanManifests();
		return this.nestedScripts;
	}

	getPackageDependencies() {
		if (this.packageDeps === null) this.scanManifests();
		return this.packageDeps;
	}

	hasAnyPackage() {
		if (this.hasPackage === null) this.scanManifests();
		return Boolean(this.hasPackage);
	}

	getNestedMakeTargets() {
		if (this.nestedTargets === null) this.scanManifests();
		return this.nestedTargets;
	}

	expandWorkspaceGlobs(patterns, out) {
		for (const raw of patterns) {
			const pat = stripChars(String(raw).trim(), '"\x27').replace(/^\.\//, '').replace(/\/+$/, '');
			if (!pat || pat.startsWith('!')) continue;
			if (/[*?[]/.test(pat)) {
				const segments = pat.split('/').filter(Boolean);
				const walkGlob = (dir, idx) => {
					if (idx >= segments.length) {
						if (isDir(dir)) out.add(dir);
						return;
					}
					const seg = segments[idx];
					if (seg === '**') {
						walkGlob(dir, idx + 1);
						let entries;
						try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
						for (const e of entries) {
							if (e.isDirectory() && !REPO_INDEX_SKIP.has(e.name)) {
								walkGlob(path.join(dir, e.name), idx);
							}
						}
						return;
					}
					const re = globToRegExp(seg);
					let entries;
					try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
					for (const e of entries) {
						if (e.isDirectory() && !REPO_INDEX_SKIP.has(e.name) && re.test(e.name)) {
							walkGlob(path.join(dir, e.name), idx + 1);
						}
					}
				};
				walkGlob(this.root, 0);
			} else {
				const candidate = path.join(this.root, pat);
				if (isDir(candidate)) out.add(candidate);
			}
		}
	}

	declaredWorkspaceRoots() {
		const found = new Set();
		const pkg = path.join(this.root, 'package.json');
		if (isFile(pkg)) {
			try {
				const data = JSON.parse(fs.readFileSync(pkg, 'utf8'));
				const ws = data?.workspaces;
				if (Array.isArray(ws)) this.expandWorkspaceGlobs(ws.filter((x) => typeof x === 'string'), found);
				else if (ws && typeof ws === 'object' && Array.isArray(ws.packages)) {
					this.expandWorkspaceGlobs(ws.packages.filter((x) => typeof x === 'string'), found);
				}
			} catch {}
		}
		const pnpmWs = path.join(this.root, 'pnpm-workspace.yaml');
		if (isFile(pnpmWs)) {
			try {
				let inPackages = false;
				const patterns = [];
				for (const rawLine of fs.readFileSync(pnpmWs, 'utf8').split(/\r?\n/)) {
					const stripped = rawLine.trim();
					if (!stripped || stripped.startsWith('#')) continue;
					if (stripped.startsWith('packages:')) { inPackages = true; continue; }
					if (inPackages) {
						if (/^\s/.test(rawLine) || stripped.startsWith('-')) {
							if (stripped.startsWith('-')) patterns.push(stripped.slice(1).trim());
						} else {
							inPackages = false;
						}
					}
				}
				this.expandWorkspaceGlobs(patterns, found);
			} catch {}
		}
		const goWork = path.join(this.root, 'go.work');
		if (isFile(goWork)) {
			try {
				let inUse = false;
				for (const rawLine of fs.readFileSync(goWork, 'utf8').split(/\r?\n/)) {
					const stripped = rawLine.split('//', 1)[0].trim();
					if (!stripped) continue;
					if (stripped.startsWith('use (')) { inUse = true; continue; }
					if (inUse) {
						if (stripped === ')') { inUse = false; continue; }
						this.expandWorkspaceGlobs([stripped], found);
					} else if (stripped.startsWith('use ')) {
						this.expandWorkspaceGlobs([stripped.slice(4).trim()], found);
					}
				}
			} catch {}
		}
		const cargo = path.join(this.root, 'Cargo.toml');
		if (isFile(cargo)) {
			try {
				const text = fs.readFileSync(cargo, 'utf8');
				const wsMatch = text.match(/\[workspace\]([\s\S]*?)(?:\n\[|$)/);
				if (wsMatch) {
					const memMatch = wsMatch[1].match(/members\s*=\s*\[([\s\S]*?)\]/);
					if (memMatch) {
						const members = [...memMatch[1].matchAll(/["\x27]([^"\x27]+)["\x27]/g)].map((m) => m[1]);
						this.expandWorkspaceGlobs(members, found);
					}
				}
			} catch {}
		}
		return found;
	}

	getWorkspaceRoots() {
		if (this.workspaceRootsCache === null) {
			const roots = this.declaredWorkspaceRoots();
			for (const [current, filenames] of this.walk()) {
				if (filenames.some((name) => PROJECT_MANIFESTS.has(name))) {
					roots.add(current);
					if (isDir(path.join(current, 'src'))) roots.add(path.join(current, 'src'));
					if (filenames.includes('pyproject.toml') || filenames.includes('setup.py')) {
						try {
							for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
								if (!entry.isDirectory() || REPO_INDEX_SKIP.has(entry.name)) continue;
								const subDir = path.join(current, entry.name);
								if (isFile(path.join(subDir, '__init__.py'))) roots.add(subDir);
								if (entry.name === 'src') {
									for (const sub of fs.readdirSync(subDir, { withFileTypes: true })) {
										if (sub.isDirectory() && isFile(path.join(subDir, sub.name, '__init__.py'))) {
											roots.add(path.join(subDir, sub.name));
										}
									}
								}
							}
						} catch {}
					}
				}
			}
			for (const ws of [...roots]) {
				if (isDir(path.join(ws, 'src'))) roots.add(path.join(ws, 'src'));
			}
			this.workspaceRootsCache = [...roots].sort(compareCodePoints);
		}
		return this.workspaceRootsCache;
	}
}

function mentionNegated(line, start, end, previous = '') {
	let before = line.slice(0, start);
	const after = line.slice(end);
	const parts = before.split(/[.;!?]\s/);
	before = parts[parts.length - 1];
	if (previous && !stripChars(before, ' \t-*+>(' + "'" + String.fromCharCode(96))) {
		const prevParts = previous.split(/[.;!?]\s/);
		before = prevParts[prevParts.length - 1] + ' ' + before;
	}
	return NEGATED_BEFORE_RE.test(before) || NEGATED_AFTER_RE.test(after);
}

function githubRepoReference(value, line, fileDir, root) {
	if (value.startsWith('./') || value.startsWith('../')) return false;
	const parts = value.split('/');
	if (parts.length !== 2 || !parts[0] || !parts[1]) return false;
	const [first, second] = parts;
	if (PATH_LIKE_FIRST_SEGMENTS.has(first.toLowerCase())) return false;
	for (const base of [fileDir, root]) if (isDir(path.join(base, first))) return false;
	if (line.includes('github.com/' + value) || line.includes('\u0060' + value + '\u0060](http')) return true;
	if (second.includes('.') && !PATH_EXT_RE.test(second)) return true;
	if (GITHUB_CONTEXT_RE.test(line)) return true;
	return /[A-Z]/.test(first);
}

function isPlaceholder(value, isLink = false) {
	if (PLACEHOLDER_RE.test(value)) return true;
	if (isLink) return false;
	if (PLACEHOLDER_PATH_RE.test(value)) return true;
	let cleaned = value.split('#', 1)[0].split('?', 1)[0];
	cleaned = cleaned.replace(/:\d+(?:-\d+)?$/, '');
	const basename = cleaned.includes('/') ? cleaned.slice(cleaned.lastIndexOf('/') + 1) : cleaned;
	return PLACEHOLDER_STEM_RE.test(basename) || PLACEHOLDER_PASCAL_RE.test(basename);
}

function isTemplateFile(relPath) {
	const parts = String(relPath).replace(/\\/g, '/').split('/').filter(Boolean);
	if (parts.length < 2) return false;
	const dirs = new Set(parts.slice(0, -1).map((p) => p.toLowerCase()));
	for (const d of dirs) if (TEMPLATE_DIR_NAMES.has(d)) return true;
	return false;
}

function isTemplateOrDocFile(relPath) {
	if (isTemplateFile(relPath)) return true;
	const parts = String(relPath).replace(/\\/g, '/').split('/').filter(Boolean);
	if (parts.length < 2) return false;
	const dirs = new Set(parts.slice(0, -1).map((p) => p.toLowerCase()));
	if (parts[parts.length - 1] === 'agents.md') {
		for (const d of dirs) if (DOC_DIR_NAMES.has(d)) return true;
	}
	return false;
}

function isGenericBareMention(line, start, end) {
	const beforeParts = line.slice(0, start).split(/[.;!?]\s/);
	const before = beforeParts[beforeParts.length - 1];
	const after = line.slice(end);
	return GENERIC_BARE_AFTER_RE.test(after) || GENERIC_BARE_BEFORE_RE.test(before);
}

function skipDuplicateLine(line) {
	const p = plain(line);
	if (p.endsWith(':')) return true;
	if (DUP_METADATA_RE.test(p) && p.split(/\s+/).length <= 8) return true;
	return false;
}

function skipPathReference(value, line, start, end, fileDir, root, previous = '') {
	const cleaned = value.split('#', 1)[0];
	if (isPlaceholder(value, false) || BARE_EXT_RE.test(cleaned)) return true;
	if (cleaned.startsWith(':')) return true;
	if (GIT_REF_RE.test(cleaned) || EXTRA_SLASH_PHRASES.has(cleaned.toLowerCase())) return true;
	if (ALL_CAPS_SLASH_RE.test(cleaned) || TAILWIND_OPACITY_RE.test(cleaned) || ARITY_RE.test(cleaned)) {
		return true;
	}
	if (DOMAIN_MODULE_RE.test(cleaned)) {
		const firstSeg = cleaned.split('/', 1)[0];
		if (!isDir(path.join(fileDir, firstSeg)) && !isDir(path.join(root, firstSeg))) return true;
	}
	if (cleaned.includes('/') && !cleaned.startsWith('./') && !cleaned.startsWith('../')) {
		const parts = cleaned.split('/');
		if (
			parts.length === 2 &&
			BRANCH_PREFIXES.has(parts[0].toLowerCase()) &&
			!PATH_EXT_RE.test(parts[1]) &&
			!isDir(path.join(fileDir, parts[0])) &&
			!isDir(path.join(root, parts[0]))
		) {
			return true;
		}
	}
	if (mentionNegated(line, start, end, previous)) return true;
	return githubRepoReference(cleaned, line, fileDir, root);
}

// --- Makefile parsing -----------------------------------------------------------------

const MAKE_TARGET_NAME_RE = /^[A-Za-z0-9_./][A-Za-z0-9_.+@/-]*$/;
const MAKE_INCLUDE_RE = /^(?:include|-include|sinclude)\s+(.+)$/;
const MAKE_ASSIGN_RE = /^(?:override\s+|export\s+|private\s+)*(?:define\b|[^\s:#=]+\s*(?::=|\?=|\+=|!=|=))/;

function makeRuleTargets(clean) {
	if (!clean || clean[0] === ' ' || clean[0] === '\t') return [];
	const stripped = clean.trim();
	if (!stripped || stripped.startsWith('#')) return [];
	if (MAKE_ASSIGN_RE.test(stripped)) return [];
	let sep = -1;
	for (let i = 0; i < stripped.length; i++) {
		if (stripped[i] !== ':') continue;
		if (stripped[i + 1] === '=') return [];
		sep = i;
		break;
	}
	if (sep < 0) return [];
	const head = stripped.slice(0, sep).trim();
	if (!head || head.startsWith('define ')) return [];
	const names = [];
	for (let word of head.split(/\s+/)) {
		if (word.startsWith('.') || word.includes('%') || word.includes('$') || word.includes('=')) continue;
		word = rstripChars(word, ':');
		if (MAKE_TARGET_NAME_RE.test(word)) names.push(word);
	}
	return names;
}

const REGEX_SPECIAL = new Set(['.', '+', '^', '$', '{', '}', '(', ')', '|', '\\']);

function globToRegExp(pattern) {
	let out = '';
	for (let i = 0; i < pattern.length; i++) {
		const ch = pattern[i];
		if (ch === '*') out += '[^/]*';
		else if (ch === '?') out += '[^/]';
		else if (ch === '[') {
			const close = pattern.indexOf(']', i + 1);
			if (close === -1) out += '\\[';
			else {
				out += '[' + pattern.slice(i + 1, close) + ']';
				i = close;
			}
		} else out += REGEX_SPECIAL.has(ch) ? '\\' + ch : ch;
	}
	return new RegExp('^' + out + '$');
}

function globFiles(anchor, pattern) {
	const segments = pattern.split('/').filter((s) => s && s !== '.');
	let current = [anchor];
	for (const segment of segments) {
		const next = [];
		const isGlob = /[*?[]/.test(segment);
		const re = isGlob ? globToRegExp(segment) : null;
		for (const dir of current) {
			if (!isGlob) {
				next.push(path.join(dir, segment));
				continue;
			}
			let entries;
			try {
				entries = fs.readdirSync(dir);
			} catch {
				continue;
			}
			for (const entry of entries.sort()) if (re.test(entry)) next.push(path.join(dir, entry));
		}
		current = next;
	}
	return current;
}

function insideRoot(candidate, root) {
	try {
		const resolved = fs.realpathSync(candidate);
		const rootReal = fs.realpathSync(root);
		const rel = path.relative(rootReal, resolved);
		if (rel.startsWith('..') || path.isAbsolute(rel)) return null;
		return resolved;
	} catch {
		return null;
	}
}

function makeIncludePaths(baseDir, root, spec) {
	const paths = [];
	for (let word of spec.split(/\s+/)) {
		word = stripChars(word, '"\'');
		if (!word || word.includes('$')) continue;
		const isGlob = /[*?[]/.test(word);
		let candidates = [];
		if (isGlob) {
			for (const anchor of [baseDir, root]) candidates.push(...globFiles(anchor, word));
		} else if (path.isAbsolute(word)) {
			candidates.push(word);
		} else {
			candidates.push(path.join(baseDir, word), path.join(root, word));
		}
		for (const candidate of candidates) {
			const resolved = insideRoot(candidate, root);
			if (resolved === null || !isFile(resolved)) continue;
			if (!paths.includes(resolved)) {
				paths.push(resolved);
				if (!isGlob) break;
			}
		}
	}
	return paths;
}

function makeTargets(file, root = null, seen = null) {
	let resolved;
	try {
		resolved = fs.realpathSync(file);
	} catch {
		return new Set();
	}
	const visited = seen ?? new Set();
	if (visited.has(resolved)) return new Set();
	visited.add(resolved);
	const baseRoot = root ?? path.dirname(file);
	let text;
	try {
		text = readUtf8(file);
	} catch {
		return new Set();
	}
	const targets = new Set();
	const joined = text.replace(/\\\r?\n[ \t]*/g, ' ');
	for (const line of joined.split(/\r?\n/)) {
		if (line.startsWith('\t')) continue;
		const clean = line.split('#', 1)[0];
		const include = MAKE_INCLUDE_RE.exec(clean.trim());
		if (include && !clean.startsWith(' ')) {
			for (const included of makeIncludePaths(path.dirname(file), baseRoot, include[1])) {
				for (const t of makeTargets(included, baseRoot, visited)) targets.add(t);
			}
			continue;
		}
		for (const t of makeRuleTargets(clean)) targets.add(t);
	}
	return targets;
}

function displayPath(file, root) {
	const relative = path.relative(root, file);
	return relative && !relative.startsWith('..') && !path.isAbsolute(relative)
		? relative.split(path.sep).join('/')
		: file.split(path.sep).join('/');
}

function stripBullet(line) {
	let text = line.trim();
	text = text.replace(/^(?:[-*+]|\d+[.)])\s+/, '');
	text = text.replace(/^>+\s*/, '');
	return text.trim();
}

function normalizedLine(line) {
	let text = stripBullet(line);
	text = text.replace(/[*_`]/g, '');
	text = text.replace(/\s+/g, ' ').trim().toLowerCase();
	return text.replace(/[ .;:!?]+$/, '');
}

function plain(line) {
	return stripBullet(line).replace(/[*_`]/g, '').trim();
}

function stylePolarity(plainText, match) {
	const prefix = plainText.slice(0, match.index).replaceAll('\u2019', "'");
	return NEGATION_RE.test(prefix) ? 'neg' : 'pos';
}

function directive(line) {
	const text = plain(line).replaceAll('\u2019', "'");
	const match = DIRECTIVE_RE.exec(text);
	if (!match) return null;
	const polarity = NEGATIVE.has(match[1].toLowerCase()) ? 'neg' : 'pos';
	let rest = match[2].toLowerCase().trim();
	rest = rest.replace(/^to\s+/, '');
	rest = rest.replace(/\s+/g, ' ').replace(/^[ .;:!?]+|[ .;:!?]+$/g, '');
	return rest.length >= 3 ? [polarity, rest] : null;
}

function looksLikePath(token) {
	let value = token.trim().replace(/^["']|["']$/g, '');
	if (!value || value.length > 200 || /\s/.test(value)) return false;
	if ([...URL_SCHEME_PREFIXES, '#', '@'].some((p) => value.startsWith(p))) return false;
	if (/[?*<>{}[\]()|$=]/.test(value)) return false;
	if (value.startsWith('~') || value.startsWith('/') || value.startsWith('-')) return false;
	value = value.replace(LINE_SUFFIX_RE, '');
	if (!value) return false;
	if (isSlashPhrase(value)) return false;
	if (value.startsWith('./') || value.startsWith('../')) return true;
	if (value.includes('/') && !value.endsWith('/')) return true;
	return PATH_EXT_RE.test(value);
}

function targetExists(token, fileDir, root, repoIndex = null) {
	let target = token.trim().replace(/^["']|["']$/g, '');
	target = target.split('#')[0].split('?')[0];
	try {
		target = decodeURIComponent(target);
	} catch {
		/* keep raw */
	}
	target = target.replace(LINE_SUFFIX_RE, '');
	if (!target) return true;
	for (const base of [fileDir, root]) {
		try {
			if (fs.existsSync(path.resolve(base, target))) return true;
		} catch {
			/* ignore */
		}
	}
	if (repoIndex && target.includes('/') && !target.startsWith('./') && !target.startsWith('../')) {
		for (const wsRoot of repoIndex.getWorkspaceRoots()) {
			try {
				if (fs.existsSync(path.resolve(wsRoot, target))) return true;
			} catch {
				/* ignore */
			}
		}
	}
	return false;
}

function pathMissing(token, fileDir, root, gitignore, repoIndex = null) {
	if (targetExists(token, fileDir, root, repoIndex)) return false;
	return !isGeneratedOrIgnored(token, fileDir, root, gitignore);
}

function nearestFile(start, root, names) {
	let current = start;
	for (;;) {
		for (const name of names) {
			const candidate = path.join(current, name);
			try {
				if (fs.statSync(candidate).isFile()) return candidate;
			} catch {
				/* keep looking */
			}
		}
		if (current === root || path.dirname(current) === current) break;
		current = path.dirname(current);
	}
	return null;
}

function packageScripts(file) {
	try {
		const data = JSON.parse(fs.readFileSync(file, 'utf8'));
		const scripts = data && typeof data === 'object' ? data.scripts : null;
		return scripts && typeof scripts === 'object' && !Array.isArray(scripts)
			? new Set(Object.keys(scripts))
			: new Set();
	} catch {
		return null;
	}
}

function ancestorPackageFiles(start, root) {
	const files = [];
	let current = start;
	for (;;) {
		const candidate = path.join(current, 'package.json');
		try {
			if (fs.statSync(candidate).isFile()) files.push(candidate);
		} catch {
			/* keep looking */
		}
		if (current === root || path.dirname(current) === current) break;
		current = path.dirname(current);
	}
	return files;
}

function mergedPackageScripts(files, cache) {
	const merged = new Set();
	let anyValid = false;
	for (const file of files) {
		if (!cache.has(file)) cache.set(file, packageScripts(file));
		const scripts = cache.get(file);
		if (scripts === null) continue;
		anyValid = true;
		for (const script of scripts) merged.add(script);
	}
	return anyValid ? merged : null;
}

function readUtf8(file) {
	const buffer = fs.readFileSync(file);
	return new TextDecoder('utf-8', { fatal: true }).decode(buffer);
}

function* commandMentions(text) {
	for (const name of packageMentions(text)) yield ['package', name];
	const makeRe = new RegExp(MAKE_RE.source, 'g');
	let match;
	while ((match = makeRe.exec(text)) !== null) {
		if (MAKE_ENGLISH.has(match[1].toLowerCase())) continue;
		yield ['make', match[1]];
	}
}

function splitFencedBlocks(text) {
	const content = [];
	const code = [];
	let fence = null;
	let lang = '';
	const lines = text.split(/\r?\n/);
	for (let i = 0; i < lines.length; i++) {
		const line = lines[i];
		const stripped = line.trim();
		if (fence === null && (stripped.startsWith('```') || stripped.startsWith('~~~'))) {
			fence = stripped.slice(0, 3);
			lang = stripped.slice(3).trim().toLowerCase();
			continue;
		}
		if (fence !== null && stripped.startsWith(fence)) {
			fence = null;
			lang = '';
			continue;
		}
		if (fence !== null) code.push([i + 1, line, lang]);
		else content.push([i + 1, line]);
	}
	return { content, code };
}

export function lintText(
	text,
	{
		displayPath: shown = '',
		fileDir,
		root,
		maxTokens = 2000,
		packageCache = new Map(),
		makeCache = new Map(),
		gitignore = null,
		disabledRules = new Set(),
		repoIndex = null,
	} = {},
) {
	const issues = [];
	const seen = new Set();
	const ignore = gitignore || new GitIgnore(root);
	const index = repoIndex || new RepoIndex(root);
	const add = (ruleId, severity, line, message, fix) => {
		const key = `${ruleId}\0${line}\0${message}`;
		if (seen.has(key)) return;
		seen.add(key);
		issues.push({ rule_id: ruleId, severity, file: shown, line, message, fix });
	};
	const { content, code } = splitFencedBlocks(text);
	const tokens = text ? Math.max(1, Math.ceil(text.length / 4)) : 0;
	if (tokens > maxTokens && !isTemplateOrDocFile(shown)) {
		add('AGL-TOKEN-001', 'warning', 1, `File is about ${tokens} tokens, above the ${maxTokens}-token budget`, 'Move details into linked docs or remove repeated instructions.');
	}
	const seenHeadings = new Map();
	const headingStack = [];
	const seenLines = new Map();
	const directives = new Map();
	const styleMentions = new Map();

	for (const [number, line] of content) {
		const stripped = line.trim();
		const heading = HEADING_RE.exec(stripped);
		if (heading) {
			const level = heading[1].length;
			const title = heading[2].replace(/\s+/g, ' ').trim().toLowerCase().replace(/[ :]+$/, '');
			while (headingStack.length && headingStack[headingStack.length - 1][0] >= level) headingStack.pop();
			const parent = headingStack.map((item) => item[1]).join('\0');
			const key = `${parent}\0${title}`;
			if (seenHeadings.has(key)) {
				add('AGL-DUP-002', 'warning', number, `Duplicate heading "${heading[2].trim()}" (first on line ${seenHeadings.get(key)})`, 'Merge the repeated section or give it a distinct heading.');
			} else seenHeadings.set(key, number);
			headingStack.push([level, title]);
			continue;
		}
		if (!stripped || stripped.startsWith('|') || stripped.startsWith('<!--')) continue;
		const normalized = normalizedLine(line);
		if (normalized.length >= 12 && !skipDuplicateLine(line)) {
			if (seenLines.has(normalized)) {
				add('AGL-DUP-001', 'warning', number, `Duplicate instruction "${stripBullet(line)}" (first on line ${seenLines.get(normalized)})`, 'Keep one copy and link to it instead of repeating the rule.');
			} else seenLines.set(normalized, number);
		}
		const dir = directive(line);
		if (dir) {
			const [polarity, rest] = dir;
			if (!directives.has(rest)) directives.set(rest, []);
			directives.get(rest).push([polarity, number, plain(line)]);
		}
		const textPlain = plain(line);
		for (const [firstTopic, secondTopic, firstRe, secondRe] of STYLE_PAIRS) {
			const firstMatch = firstRe.exec(textPlain);
			if (firstMatch) {
				if (!styleMentions.has(firstTopic)) styleMentions.set(firstTopic, []);
				styleMentions.get(firstTopic).push([number, textPlain, stylePolarity(textPlain, firstMatch)]);
			}
			const secondMatch = secondRe.exec(textPlain);
			if (secondMatch) {
				if (!styleMentions.has(secondTopic)) styleMentions.set(secondTopic, []);
				styleMentions.get(secondTopic).push([number, textPlain, stylePolarity(textPlain, secondMatch)]);
			}
		}
	}

	for (const entries of directives.values()) {
		const first = entries[0];
		for (const later of entries.slice(1)) {
			if (later[0] !== first[0]) {
				add('AGL-CONFLICT-001', 'error', later[1], `Conflicting rule "${later[2]}" contradicts "${first[2]}" on line ${first[1]}`, 'Keep one directive or scope each rule to a different file type or task.');
				break;
			}
		}
	}
	for (const [firstTopic, secondTopic] of STYLE_PAIRS) {
		const firstEntries = styleMentions.get(firstTopic) || [];
		const secondEntries = styleMentions.get(secondTopic) || [];
		let conflict = null;
		for (const polarity of ['pos', 'neg']) {
			const firstHit = firstEntries.find((entry) => entry[2] === polarity);
			const secondHit = secondEntries.find((entry) => entry[2] === polarity);
			if (firstHit && secondHit) {
				conflict = [firstHit[0], secondHit[1], secondHit[0]];
				break;
			}
		}
		if (conflict) {
			const [firstLine, secondText, secondLine] = conflict;
			add('AGL-CONFLICT-001', 'error', secondLine, `Conflicting style rule "${secondText}" contradicts ${firstTopic} on line ${firstLine}`, 'Pick one style for the repository and remove the opposing rule.');
		}
	}

	const previousLines = new Map();
	let lastNumber = -10;
	let lastLine = '';
	for (const [number, line] of content) {
		previousLines.set(number, number === lastNumber + 1 ? lastLine : '');
		lastNumber = number;
		lastLine = line;
	}

	const isTemplate = isTemplateFile(shown);
	const pathHeadingStack = [];
	let inRemovedBold = false;
	for (const [number, line] of content) {
		if (isTemplate) continue;
		const strippedLine = line.trim();
		const heading = HEADING_RE.exec(strippedLine);
		if (heading) {
			const level = heading[1].length;
			const title = heading[2].trim();
			while (pathHeadingStack.length && pathHeadingStack[pathHeadingStack.length - 1][0] >= level) {
				pathHeadingStack.pop();
			}
			pathHeadingStack.push([level, title]);
			inRemovedBold = false;
			continue;
		}
		if (strippedLine.startsWith('**') && strippedLine.replace(/:+$/, '').endsWith('**')) {
			inRemovedBold = REMOVED_HEADING_RE.test(strippedLine);
		}
		const inRemovedSection = inRemovedBold || pathHeadingStack.some(([, h]) => REMOVED_HEADING_RE.test(h));
		const linkRe = new RegExp(LINK_RE.source, 'g');
		let match;
		while ((match = linkRe.exec(line)) !== null) {
			const rawTarget = match[1].trim();
			let target;
			if (rawTarget.startsWith('<')) target = rawTarget.slice(1).split('>')[0];
			else target = rawTarget ? rawTarget.split(/\s+/)[0] : '';
			if (!target || [...URL_SCHEME_PREFIXES, '#'].some((p) => target.startsWith(p))) continue;
			if (target.startsWith('/') || target.startsWith('~')) continue;
			const linkPath = target.replace(LINE_SUFFIX_RE, '');
			if (!inRemovedSection && !isPlaceholder(linkPath, true) && pathMissing(linkPath, fileDir, root, ignore, index)) {
				add('AGL-PATH-001', 'error', number, `Link target "${target}" does not exist`, 'Fix the path, restore the file, or remove the link.');
			}
		}
		const inlineRe = new RegExp(INLINE_CODE_RE.source, 'g');
		while ((match = inlineRe.exec(line)) !== null) {
			const spanStart = match.index + 1;
			const tokenRe = /\S+/g;
			let tokenMatch;
			while ((tokenMatch = tokenRe.exec(match[1])) !== null) {
				const token = tokenMatch[0];
				const reference = token.trim().replace(/^["']+|["']+$/g, '').replace(/[.,;:]+$/, '').replace(/^["']+|["']+$/g, '');
				const cleaned = reference.replace(LINE_SUFFIX_RE, '');
				if (cleaned.includes(':') || !looksLikePath(cleaned)) continue;
				const offset = spanStart + tokenMatch.index + token.indexOf(reference);
				if (skipPathReference(cleaned, line, offset, offset + reference.length, fileDir, root, previousLines.get(number) ?? '')) continue;
				if (cleaned.includes('/') && !cleaned.startsWith('./') && !cleaned.startsWith('../') && !PATH_EXT_RE.test(cleaned)) {
					const firstSeg = cleaned.split('/', 1)[0].toLowerCase();
					if (index.getPackageDependencies().has(firstSeg) && !isDir(path.join(fileDir, firstSeg)) && !isDir(path.join(root, firstSeg))) {
						continue;
					}
				}
				const bare = !cleaned.includes('/') && !cleaned.startsWith('.');
				const matches = bare ? index.basenamePaths(cleaned) : [];
				if (matches.length >= 2) {
					if (isFile(path.join(fileDir, cleaned))) continue;
					if (isGenericBareMention(line, offset, offset + cleaned.length)) continue;
					add('AGL-PATH-002', 'info', number, ambiguousMessage(cleaned, matches), 'Use a path relative to the instruction file or the repository root.');
					continue;
				}
				if (!inRemovedSection && pathMissing(cleaned, fileDir, root, ignore, index)) {
					if (bare && matches.length) continue;
					add('AGL-PATH-001', 'error', number, `Path "${reference}" does not exist`, 'Fix the path, restore the file, or remove the reference.');
				}
			}
		}
	}

	const packageFiles = ancestorPackageFiles(fileDir, root);
	const packageFile = packageFiles.length ? packageFiles[0] : null;
	const scripts = mergedPackageScripts(packageFiles, packageCache);
	const makeFile = nearestFile(fileDir, root, ['Makefile', 'makefile', 'GNUmakefile']);
	let targets = new Set();
	if (makeFile !== null) {
		if (!makeCache.has(makeFile)) makeCache.set(makeFile, makeTargets(makeFile, root));
		targets = makeCache.get(makeFile);
	}

	const commandSources = [];
	for (const [number, line, lang] of code) if (SHELL_LANGS.has(lang)) commandSources.push([number, line]);
	for (const [number, line] of content) {
		const inlineRe = new RegExp(INLINE_CODE_RE.source, 'g');
		let match;
		while ((match = inlineRe.exec(line)) !== null) commandSources.push([number, match[1]]);
	}
	for (const [number, fragment] of commandSources) {
		for (const [kind, name] of commandMentions(fragment)) {
			if (kind === 'package') {
				if (index.getNestedScripts().has(name)) {
					continue;
				} else if (packageFile === null && index.hasAnyPackage()) {
					add('AGL-CMD-001', 'error', number, `Package script "${name}" is not defined in any package.json`, 'Add the script to package.json or fix the command in the instructions.');
				} else if (packageFile === null) {
					add('AGL-CMD-001', 'error', number, `Package script "${name}" is referenced but no package.json was found`, 'Add package.json, or update the command to match the project.');
				} else if (scripts !== null && !scripts.has(name)) {
					add('AGL-CMD-001', 'error', number, `Package script "${name}" is not defined in ${displayPath(packageFile, root)}`, 'Add the script to package.json or fix the command in the instructions.');
				}
			} else if (targets.has(name) || index.getNestedMakeTargets().has(name)) {
				continue;
			} else if (makeFile === null && index.getNestedMakeTargets().size === 0) {
				add('AGL-CMD-002', 'error', number, `Make target "${name}" is referenced but no Makefile was found`, 'Add a Makefile target or update the instructions.');
			} else if (makeFile === null) {
				add('AGL-CMD-002', 'error', number, `Make target "${name}" is not defined in any Makefile`, 'Add the Makefile target or fix the command in the instructions.');
			} else if (!targets.has(name)) {
				add('AGL-CMD-002', 'error', number, `Make target "${name}" is not defined in ${displayPath(makeFile, root)}`, 'Add the Makefile target or fix the command in the instructions.');
			}
		}
	}
	return { issues: applySuppressions(text, issues, disabledRules), tokens };
}

export function lintFiles(files, { root, maxTokens = 2000, disabledRules = new Set() } = {}) {
	const issues = [];
	let totalTokens = 0;
	let filesChecked = 0;
	const packageCache = new Map();
	const makeCache = new Map();
	const gitignore = new GitIgnore(root);
	const repoIndex = new RepoIndex(root);
	for (const file of files) {
		let text;
		try {
			text = readUtf8(file);
		} catch {
			issues.push({ rule_id: 'AGL-IO-001', severity: 'error', file: displayPath(file, root), line: 1, message: 'Could not read instruction file as UTF-8', fix: 'Check that the file exists and is valid UTF-8.' });
			continue;
		}
		filesChecked++;
		if (isRuleFile(file)) text = stripFrontMatter(text);
		const result = lintText(text, { displayPath: displayPath(file, root), fileDir: path.dirname(file), root, maxTokens, packageCache, makeCache, gitignore, disabledRules, repoIndex });
		issues.push(...result.issues);
		totalTokens += result.tokens;
	}
	return { issues, totalTokens, filesChecked };
}

export { displayPath };
