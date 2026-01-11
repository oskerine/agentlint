/** Discover AGENTS.md, CLAUDE.md and SKILL.md files. */
import fs from 'node:fs';
import path from 'node:path';

export const INSTRUCTION_FILENAMES = new Set(['agents.md', 'claude.md', 'skill.md']);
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
					} else if (entry.isFile() && INSTRUCTION_FILENAMES.has(entry.name.toLowerCase())) {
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
