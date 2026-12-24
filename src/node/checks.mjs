/** Lint rules for AGENTS.md, CLAUDE.md and SKILL.md files. */
import fs from 'node:fs';
import path from 'node:path';
import { GitIgnore, isGeneratedOrIgnored, isSlashPhrase } from './ignore.mjs';
import { applySuppressions } from './suppress.mjs';

const LINK_RE = /!?\[[^\]]*\]\(([^)]+)\)/g;
const INLINE_CODE_RE = /`([^`\n]+)`/g;
const HEADING_RE = /^(#{1,6})\s+(.+?)\s*#*\s*$/;
const PATH_EXT_RE = /\.(?:md|markdown|py|pyi|ts|tsx|js|jsx|mjs|cjs|json|jsonc|ya?ml|toml|ini|cfg|sh|bash|zsh|ps1|bat|cmd|go|rs|rb|java|kt|swift|c|cc|cpp|h|hpp|css|scss|html|htm|txt|lock|sql|proto|graphql|tf|tfvars)$/i;
const PACKAGE_RE = /\b(?:npm|pnpm|yarn|bun)\s+(?:(?:run|run-script)\s+)?([A-Za-z0-9_:@.\\/-]+)/g;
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

function makeTargets(file) {
	let targets = new Set();
	let text;
	try {
		text = readUtf8(file);
	} catch {
		return targets;
	}
	for (const line of text.split(/\r?\n/)) {
		const clean = line.split('#')[0];
		const match = /^([A-Za-z0-9_.][A-Za-z0-9_.-]*)\s*:(?!=)/.exec(clean);
		if (match && !match[1].startsWith('.')) targets.add(match[1]);
	}
	return targets;
}

function* commandMentions(text) {
	const packageRe = new RegExp(PACKAGE_RE.source, 'g');
	let match;
	while ((match = packageRe.exec(text)) !== null) {
		const script = match[1].toLowerCase();
		if (!PACKAGE_BUILTINS.has(script)) yield ['package', match[1]];
	}
	const makeRe = new RegExp(MAKE_RE.source, 'g');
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
	} = {},
) {
	const issues = [];
	const seen = new Set();
	const ignore = gitignore || new GitIgnore(root);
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

	for (const [number, line] of content) {
		const linkRe = new RegExp(LINK_RE.source, 'g');
		let match;
		while ((match = linkRe.exec(line)) !== null) {
			const rawTarget = match[1].trim();
			let target;
			if (rawTarget.startsWith('<')) target = rawTarget.slice(1).split('>')[0];
			else target = rawTarget ? rawTarget.split(/\s+/)[0] : '';
			if (!target || /^(?:https?:\/\/|mailto:|tel:|data:|#)/.test(target)) continue;
			if (target.startsWith('/') || target.startsWith('~')) continue;
			if (pathMissing(target, fileDir, root, ignore)) {
				add('AGL-PATH-001', 'error', number, `Link target "${target}" does not exist`, 'Fix the path, restore the file, or remove the link.');
			}
		}
		const inlineRe = new RegExp(INLINE_CODE_RE.source, 'g');
		while ((match = inlineRe.exec(line)) !== null) {
			for (const token of match[1].split(/\s+/)) {
				const cleaned = token.trim().replace(/^["']|["']$/g, '').replace(/[.,;:]+$/, '');
				if (looksLikePath(cleaned) && pathMissing(cleaned, fileDir, root, ignore)) {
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
		if (!makeCache.has(makeFile)) makeCache.set(makeFile, makeTargets(makeFile));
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
				if (packageFile === null) {
					add('AGL-CMD-001', 'error', number, `Package script "${name}" is referenced but no package.json was found`, 'Add package.json, or update the command to match the project.');
				} else if (scripts !== null && !scripts.has(name)) {
					add('AGL-CMD-001', 'error', number, `Package script "${name}" is not defined in ${displayPath(packageFile, root)}`, 'Add the script to package.json or fix the command in the instructions.');
				}
			} else if (makeFile === null) {
				add('AGL-CMD-002', 'error', number, `Make target "${name}" is referenced but no Makefile was found`, 'Add a Makefile target or update the instructions.');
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
	for (const file of files) {
		let text;
		try {
			text = readUtf8(file);
		} catch {
			issues.push({ rule_id: 'AGL-IO-001', severity: 'error', file: displayPath(file, root), line: 1, message: 'Could not read instruction file as UTF-8', fix: 'Check that the file exists and is valid UTF-8.' });
			continue;
		}
		filesChecked++;
		const result = lintText(text, { displayPath: displayPath(file, root), fileDir: path.dirname(file), root, maxTokens, packageCache, makeCache, gitignore, disabledRules });
		issues.push(...result.issues);
		totalTokens += result.tokens;
	}
	return { issues, totalTokens, filesChecked };
}

export { displayPath };
