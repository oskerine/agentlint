/** Generated-path, gitignore, slash-phrase and config helpers for agentlint. */
import fs from 'node:fs';
import path from 'node:path';

export const GENERATED_DIRECTORIES = new Set([
	'.cache', '.git', '.mypy_cache', '.next', '.nuxt', '.output', '.parcel-cache',
	'.pytest_cache', '.ruff_cache', '.turbo', 'build', 'coverage', 'dist', 'htmlcov',
	'node_modules', 'out', 'target', 'vendor',
]);

const CONFIG_NAMES = ['.agentlint.json', 'agentlint.json', '.agentlintrc.json'];
const RULE_IDS = new Set([
	'AGL-CMD-001', 'AGL-CMD-002', 'AGL-CONFLICT-001',
	'AGL-DUP-001', 'AGL-DUP-002', 'AGL-IO-001',
	'AGL-PATH-001', 'AGL-PATH-002', 'AGL-TOKEN-001',
]);

const SLASH_PHRASES = new Set([
	'and/or', 'before/after', 'black/white', 'ci/cd', 'client/server', 'day/night',
	'encode/decode', 'http/https', 'i/o', 'import/export', 'in/out', 'input/output',
	'left/right', 'lock/unlock', 'min/max', 'n/a', 'on/off', 'open/close', 'or/and',
	'os/arch', 'pass/fail', 'plus/minus', 'push/pull', 'read/write', 'start/end',
	'start/stop', 'tcp/ip', 'true/false', 'udp/ip', 'up/down', 'win/mac', 'write/read',
	'yes/no',
]);

const COMMON_PATH_SEGMENTS = new Set([
	'api', 'app', 'apps', 'assets', 'bin', 'build', 'client', 'cmd', 'config', 'configs',
	'coverage', 'dist', 'doc', 'docs', 'example', 'examples', 'include', 'internal', 'lib',
	'libs', 'packages', 'pkg', 'public', 'script', 'scripts', 'server', 'src', 'static',
	'test', 'tests', 'tool', 'tools', 'types', 'typings', 'web',
]);

const SLASH_WORDS = new Set([
	'after', 'and', 'before', 'black', 'cd', 'ci', 'client', 'close', 'day', 'decode',
	'delete', 'dev', 'dns', 'down', 'encode', 'end', 'export', 'fail', 'false', 'get',
	'http', 'https', 'import', 'in', 'input', 'io', 'ip', 'left', 'linux', 'lock', 'mac',
	'max', 'min', 'minus', 'night', 'no', 'off', 'on', 'open', 'or', 'out', 'output',
	'pass', 'plus', 'post', 'prod', 'pull', 'push', 'put', 'read', 'right', 'server',
	'set', 'ssh', 'ssl', 'start', 'stop', 'tcp', 'tls', 'true', 'udp', 'unix', 'unlock',
	'up', 'white', 'win', 'write', 'yes',
]);

const ACRONYM_RE = /^[A-Z]{1,5}$/;

export function isSlashPhrase(value) {
	const lowered = value.toLowerCase();
	if (SLASH_PHRASES.has(lowered)) return true;
	if ((value.match(/\//g) || []).length !== 1 || value.includes('.')) return false;
	const [left, right] = value.split('/');
	if (!left || !right) return false;
	if (COMMON_PATH_SEGMENTS.has(left.toLowerCase()) || COMMON_PATH_SEGMENTS.has(right.toLowerCase())) {
		return false;
	}
	if (ACRONYM_RE.test(left) && ACRONYM_RE.test(right)) return true;
	return SLASH_WORDS.has(left.toLowerCase()) && SLASH_WORDS.has(right.toLowerCase());
}

export function loadConfig(root) {
	for (const name of CONFIG_NAMES) {
		const file = path.join(root, name);
		try {
			if (!fs.statSync(file, { throwIfNoEntry: false })?.isFile()) continue;
			const data = JSON.parse(fs.readFileSync(file, 'utf8'));
			return data && typeof data === 'object' && !Array.isArray(data) ? data : {};
		} catch {
			return {};
		}
	}
	return {};
}

export function projectSettings({ maxTokens = 2000, rules = {} }) {
	if (!Number.isInteger(maxTokens) || maxTokens <= 0) throw new Error('maxTokens must be a positive integer');
	if (!rules || typeof rules !== 'object' || Array.isArray(rules)) throw new Error('rules must be an object');
	for (const [rule, severity] of Object.entries(rules)) {
		if (!RULE_IDS.has(rule)) throw new Error(`Unknown rule ID: ${rule}`);
		if (!['error', 'warning', 'off'].includes(severity)) throw new Error(`${rule}: expected error, warning or off`);
	}
	return { maxTokens, rules };
}

export function disabledRulesFromConfig(config) {
	const raw = config.disable ?? config.ignore ?? [];
	const items = typeof raw === 'string' ? [raw] : Array.isArray(raw) ? raw : [];
	return new Set(items.map((item) => String(item).trim()).filter(Boolean));
}

function globToRegex(pattern) {
	let i = 0;
	let source = '^';
	while (i < pattern.length) {
		const char = pattern[i];
		if (char === '*') {
			if (pattern[i + 1] === '*') {
				source += '.*';
				i += 2;
				if (pattern[i] === '/') i += 1;
				continue;
			}
			source += '[^/]*';
		} else if (char === '?') {
			source += '[^/]';
		} else {
			source += char.replace(/[|\\{}()[\]^$+?.]/g, '\\$&');
		}
		i += 1;
	}
	return new RegExp(source + '$');
}

export class GitIgnore {
	constructor(root) {
		this.root = root;
		this.rules = [];
		const file = path.join(root, '.gitignore');
		let text;
		try {
			text = fs.readFileSync(file, 'utf8');
		} catch {
			return;
		}
		for (const raw of text.split(/\r?\n/)) this.add(raw);
	}

	add(raw) {
		let line = raw.replace(/\s+$/, '');
		if (!line || line.startsWith('#')) return;
		let negated = false;
		if (line.startsWith('!')) {
			negated = true;
			line = line.slice(1);
		}
		if (line.startsWith('\\')) line = line.slice(1);
		const directoryOnly = line.endsWith('/');
		if (directoryOnly) line = line.slice(0, -1);
		const anchored = line.startsWith('/') || line.includes('/');
		if (line.startsWith('/')) line = line.slice(1);
		if (!line) return;
		this.rules.push({ negated, directoryOnly, anchored, regex: globToRegex(line) });
	}

	matches(relativePosix) {
		const rel = String(relativePosix).replace(/\\/g, '/').replace(/^\.\//, '');
		if (!rel || rel === '.') return false;
		let ignored = false;
		const parts = rel.split('/');
		const candidates = [rel];
		for (let i = 1; i < parts.length; i++) candidates.push(parts.slice(0, i).join('/'));
		for (const rule of this.rules) {
			let hit = false;
			for (const candidate of candidates) {
				if (rule.anchored) {
					if (rule.regex.test(candidate)) {
						hit = true;
						break;
					}
				} else {
					const name = candidate.split('/').pop();
					if (rule.regex.test(name) || rule.regex.test(candidate)) {
						hit = true;
						break;
					}
					if (candidate.split('/').some((part) => rule.regex.test(part))) {
						hit = true;
						break;
					}
				}
			}
			if (!hit) continue;
			ignored = !rule.negated;
		}
		return ignored;
	}
}

function relativeCandidates(token, fileDir, root) {
	let cleaned = token.trim().replace(/^["']|["']$/g, '').split('#')[0].split('?')[0];
	cleaned = cleaned.replace(/:\d+(?:-\d+)?$/, '').replace(/\\/g, '/');
	if (!cleaned) return [];
	const relatives = [cleaned.replace(/^\.\//, '')];
	const rootResolved = path.resolve(root);
	for (const base of [fileDir, root]) {
		try {
			const resolved = path.resolve(base, cleaned);
			const relative = path.relative(rootResolved, resolved);
			if (relative && !relative.startsWith('..') && !path.isAbsolute(relative)) {
				relatives.push(relative.split(path.sep).join('/'));
			}
		} catch {
			/* ignore */
		}
	}
	return [...new Set(relatives.filter(Boolean))];
}

export function isGeneratedOrIgnored(token, fileDir, root, gitignore) {
	for (const relative of relativeCandidates(token, fileDir, root)) {
		const parts = relative.split('/').filter((part) => part && part !== '.');
		if (parts.some((part) => GENERATED_DIRECTORIES.has(part))) return true;
		if (gitignore.matches(relative)) return true;
	}
	return false;
}
