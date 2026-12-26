/** Discover AGENTS.md, CLAUDE.md, SKILL.md and editor rule files. */
import fs from 'node:fs';
import path from 'node:path';

export const INSTRUCTION_FILENAMES = new Set(['agents.md', 'claude.md', 'skill.md']);
// Legacy single-file rule files kept at the repository root or in subprojects.
export const RULE_FILENAMES = new Set(['.cursorrules', '.windsurfrules', '.clinerules']);
export const SKIP_DIRECTORIES = new Set([
	'.git',
	'.hg',
	'.svn',
	'.venv',
	'venv',
	'node_modules',
	'__pycache__',
	'.mypy_cache',
	'.pytest_cache',
	'.ruff_cache',
	'dist',
	'build',
	'.next',
	'.cache',
	'vendor',
	'coverage',
	'htmlcov',
]);

function hasDirectoryPair(parts, first, second) {
	for (let i = 0; i < parts.length - 1; i++) {
		if (parts[i] === first && parts[i + 1] === second) return true;
	}
	return false;
}

function directoryParts(file) {
	return path.dirname(file).split(/[\\/]+/).map((part) => part.toLowerCase());
}

export function isRuleFile(file) {
	const name = path.basename(file).toLowerCase();
	if (RULE_FILENAMES.has(name) || name.endsWith('.mdc')) return true;
	const directories = directoryParts(file);
	if (name.endsWith('.md')) {
		if (hasDirectoryPair(directories, '.cursor', 'rules')) return true;
		if (hasDirectoryPair(directories, '.windsurf', 'rules')) return true;
		if (directories.includes('.clinerules')) return true;
	}
	return false;
}

export function isInstructionFile(file) {
	const name = path.basename(file).toLowerCase();
	if (INSTRUCTION_FILENAMES.has(name) || RULE_FILENAMES.has(name)) return true;
	const directories = directoryParts(file);
	if (name.endsWith('.mdc') && hasDirectoryPair(directories, '.cursor', 'rules')) return true;
	if (name.endsWith('.md')) {
		if (hasDirectoryPair(directories, '.cursor', 'rules')) return true;
		if (hasDirectoryPair(directories, '.windsurf', 'rules')) return true;
		if (directories.includes('.clinerules')) return true;
	}
	return false;
}

export function discoverFiles(paths) {
	const files = [];
	const warnings = [];
	const seen = new Set();
	for (const raw of paths) {
		const resolved = path.resolve(String(raw));
		let stat;
		try {
			stat = fs.statSync(resolved);
		} catch {
			warnings.push(`path not found: ${resolved}`);
			continue;
		}
		const candidates = [];
		if (stat.isFile()) candidates.push(resolved);
		else {
			const walk = (directory) => {
				let entries;
				try {
					entries = fs.readdirSync(directory, { withFileTypes: true });
				} catch {
					return;
				}
				entries.sort((a, b) => a.name.localeCompare(b.name));
				for (const entry of entries) {
					const full = path.join(directory, entry.name);
					if (entry.isDirectory()) {
						if (!SKIP_DIRECTORIES.has(entry.name)) walk(full);
					} else if (entry.isFile() && isInstructionFile(full)) {
						candidates.push(full);
					}
				}
			};
			walk(resolved);
		}
		for (const candidate of candidates) {
			const real = fs.realpathSync(candidate);
			if (!seen.has(real)) {
				seen.add(real);
				files.push(real);
			}
		}
	}
	files.sort((a, b) => {
		const byParent = path.dirname(a).toLowerCase().localeCompare(path.dirname(b).toLowerCase());
		return byParent || path.basename(a).toLowerCase().localeCompare(path.basename(b).toLowerCase());
	});
	return { files, warnings };
}

export function stripFrontMatter(text) {
	const lines = text.match(/[^\n]*\n|[^\n]+$/g) || [];
	if (!lines.length) return text;
	if (lines[0].replace(/^\uFEFF/, '').trim() !== '---') return text;
	for (let index = 1; index < lines.length; index++) {
		const marker = lines[index].trim();
		if (marker === '---' || marker === '...') {
			const blanked = lines.slice(0, index + 1).map((line) => {
				if (line.endsWith('\r\n')) return '\r\n';
				if (line.endsWith('\n')) return '\n';
				return '';
			});
			return blanked.join('') + lines.slice(index + 1).join('');
		}
	}
	return text;
}
