/** Lint rules for AGENTS.md, CLAUDE.md and SKILL.md files. */
import fs from 'node:fs';
import path from 'node:path';
import { isRuleFile, stripFrontMatter } from './discovery.mjs';
import { GitIgnore, isGeneratedOrIgnored, isSlashPhrase } from './ignore.mjs';
import { applySuppressions } from './suppress.mjs';

const LINK_START_RE = /!?\[[^\]]*\]\(\s*/g;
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
]);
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
	if (!sawRun) {
		const lowered = name.toLowerCase();
		if (PM_EXEC_WORDS.has(lowered)) return null;
		if (PACKAGE_BUILTINS.has(lowered) && !PM_SCRIPT_BUILTINS.has(lowered)) return null;
		if (PM_EXTRA_BUILTINS.has(lowered) && !PM_SCRIPT_BUILTINS.has(lowered)) return null;
		if (PM_TOOL_BINARIES.has(lowered)) return null;
	}
	for (const tok of tokens.slice(0, index)) {
		if (['-e', '--eval', '--print', '-p'].includes(tok.split('=', 1)[0])) return null;
	}
	if (name.startsWith('-') || name.startsWith('~') || name.startsWith('/') || name.startsWith('$')) return null;
	if (name === '.' || name === '..') return null;
	if ([...'<>{}[]*$|'].some((ch) => name.includes(ch))) return null;
	if (name.includes('...') || name.includes('\u2026') || name.includes('YOUR_') || name.includes('EXAMPLE_')) return null;
	if (['-', ':', '/', '.'].some((ch) => name.endsWith(ch))) return null;
	if (name.includes('/') && SCRIPT_FILE_EXT_RE.test(name)) return null;
	if (name.includes('/') && name.startsWith('./')) return null;
	if (!SCRIPT_NAME_RE.test(name)) return null;
	return name;
}

function* packageMentions(text) {
	for (const segment of splitCommandSegments(text)) {
		const re = new RegExp(PM_START_RE.source, 'g');
		let match;
		while ((match = re.exec(segment)) !== null) {
			const rest = segment.slice(match.index + match[0].length);
			if (!/^\s/.test(rest)) continue;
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
const PLACEHOLDER_RE = /(?:<[^>]*>|\{[^}]*\}|\[[^\]]*\]|\*|\.{3}|\u2026|(?:^|[/_.-])(?:YOUR|EXAMPLE)[_.-]|(?:^|\/)path\/to\/|:|\\|\$)/i;
const BARE_EXT_RE = /^\.[A-Za-z0-9]+(?:\.[A-Za-z0-9]+)?$/;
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
		const targets = new Set();
		let hasPackage = false;
		for (const [current, filenames] of this.walk()) {
			if (filenames.includes('package.json')) {
				hasPackage = true;
				const found = packageScripts(path.join(current, 'package.json'));
				if (found) for (const s of found) scripts.add(s);
			}
			for (const filename of filenames) {
				if (['Makefile', 'makefile', 'GNUmakefile'].includes(filename) || filename.endsWith('.mk')) {
					for (const t of makeTargets(path.join(current, filename), this.root)) targets.add(t);
				}
			}
		}
		this.nestedScripts = scripts;
		this.hasPackage = hasPackage;
		this.nestedTargets = targets;
	}

	getNestedScripts() {
		if (this.nestedScripts === null) this.scanManifests();
		return this.nestedScripts;
	}

	hasAnyPackage() {
		if (this.hasPackage === null) this.scanManifests();
		return Boolean(this.hasPackage);
	}

	getNestedMakeTargets() {
		if (this.nestedTargets === null) this.scanManifests();
		return this.nestedTargets;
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

function skipPathReference(value, line, start, end, fileDir, root, previous = '') {
	const cleaned = value.split('#', 1)[0];
	if (PLACEHOLDER_RE.test(value) || BARE_EXT_RE.test(cleaned)) return true;
	if (cleaned.startsWith(':')) return true;
	if (GIT_REF_RE.test(cleaned) || EXTRA_SLASH_PHRASES.has(cleaned.toLowerCase())) return true;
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
	const prefix = plainText.slice(0, match.index);
	return NEGATION_RE.test(prefix) ? 'neg' : 'pos';
}

function directive(line) {
	const text = plain(line);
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
	if (/^(?:https?:\/\/|mailto:|tel:|data:|#|@)/.test(value)) return false;
	if (/[?*<>{}[\]()|$=]/.test(value)) return false;
	if (value.startsWith('~') || value.startsWith('/') || value.startsWith('-')) return false;
	value = value.replace(/:\d+(?:-\d+)?$/, '');
	if (!value) return false;
	if (isSlashPhrase(value)) return false;
	if (value.startsWith('./') || value.startsWith('../')) return true;
	if (value.includes('/') && !value.endsWith('/')) return true;
	return PATH_EXT_RE.test(value);
}

// Count parentheses only in bare destinations, outside link titles.
function* linkTargets(line) {
	const linkRe = new RegExp(LINK_START_RE.source, 'g');
	let match;
	while ((match = linkRe.exec(line)) !== null) {
		let start = linkRe.lastIndex;
		let end = start;
		if (line[start] === '<') {
			start++;
			end = line.indexOf('>', start);
			if (end === -1) continue;
		} else {
			let depth = 0;
			while (end < line.length && !/\s/.test(line[end])) {
				if (line[end] === '(') {
					depth++;
				} else if (line[end] === ')') {
					if (depth === 0) break;
					depth--;
				}
				end++;
			}
			if (depth) {
				linkRe.lastIndex = end;
				continue;
			}
		}

		const close = line.indexOf(')', end);
		if (close === -1) break;
		yield line.slice(start, end);
		linkRe.lastIndex = close + 1;
	}
}

function targetExists(token, fileDir, root) {
	let target = token.trim().replace(/^["']|["']$/g, '');
	try {
		target = decodeURIComponent(target);
	} catch {
		/* keep raw */
	}
	target = target.split('#')[0].split('?')[0].replace(/:\d+(?:-\d+)?$/, '');
	if (!target) return true;
	for (const base of [fileDir, root]) {
		try {
			if (fs.existsSync(path.resolve(base, target))) return true;
		} catch {
			/* ignore */
		}
	}
	return false;
}

function pathMissing(token, fileDir, root, gitignore) {
	if (targetExists(token, fileDir, root)) return false;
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
	if (tokens > maxTokens) {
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
		if (normalized.length >= 12) {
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

	for (const [number, line] of content) {
		for (const target of linkTargets(line)) {
			if (!target || /^(?:https?:\/\/|mailto:|tel:|data:|#)/.test(target)) continue;
			if (target.startsWith('/') || target.startsWith('~')) continue;
			if (!PLACEHOLDER_RE.test(target) && pathMissing(target, fileDir, root, ignore)) {
				add('AGL-PATH-001', 'error', number, `Link target "${target}" does not exist`, 'Fix the path, restore the file, or remove the link.');
			}
		}
		let match;
		const inlineRe = new RegExp(INLINE_CODE_RE.source, 'g');
		while ((match = inlineRe.exec(line)) !== null) {
			const spanStart = match.index + 1;
			const tokenRe = /\S+/g;
			let tokenMatch;
			while ((tokenMatch = tokenRe.exec(match[1])) !== null) {
				const token = tokenMatch[0];
				const cleaned = token.trim().replace(/^["']|["']$/g, '').replace(/[.,;:]+$/, '');
				if (!looksLikePath(cleaned)) continue;
				const offset = spanStart + tokenMatch.index + token.indexOf(cleaned);
				if (skipPathReference(cleaned, line, offset, offset + cleaned.length, fileDir, root, previousLines.get(number) ?? '')) continue;
				const bare = !cleaned.includes('/') && !cleaned.startsWith('.');
				const matches = bare ? index.basenamePaths(cleaned) : [];
				if (matches.length >= 2) {
					add('AGL-PATH-002', 'info', number, ambiguousMessage(cleaned, matches), 'Use a path relative to the instruction file or the repository root.');
					continue;
				}
				if (pathMissing(cleaned, fileDir, root, ignore)) {
					if (bare && matches.length) continue;
					add('AGL-PATH-001', 'error', number, `Path "${cleaned}" does not exist`, 'Fix the path, restore the file, or remove the reference.');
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
