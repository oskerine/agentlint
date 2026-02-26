/** Terminal, JSON-safe and GitHub workflow-command output for agentlint. */

function counts(issues) {
	const errors = issues.filter((issue) => issue.severity === 'error').length;
	const warnings = issues.filter((issue) => issue.severity === 'warning').length;
	return { findings: issues.length, errors, warnings };
}

export function renderText(issues, { filesChecked, totalTokens, warnings = [] }) {
	const c = counts(issues);
	const lines = [
		`agentlint: ${filesChecked} file(s), ~${totalTokens.toLocaleString('en-US')} tokens, ` +
			`${c.findings} finding(s) (${c.errors} error(s), ${c.warnings} warning(s))`,
	];
	for (const issue of issues) {
		lines.push(`${issue.file}:${issue.line}: ${issue.severity} ${issue.rule_id}: ${issue.message}`);
		if (issue.fix) lines.push(`  fix: ${issue.fix}`);
	}
	for (const warning of warnings) lines.push(`warning: ${warning}`);
	return lines.join('\n');
}

function escapeMessage(text) {
	return String(text).replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
}

function escapeProperty(text) {
	return escapeMessage(text).replace(/:/g, '%3A').replace(/,/g, '%2C');
}

export function renderGithub(issues) {
	const lines = [];
	for (const issue of issues) {
		const level = issue.severity === 'error' ? 'error' : 'warning';
		let message = issue.message;
		if (issue.fix) message += ' Fix: ' + issue.fix;
		lines.push(
			`::${level} file=${escapeProperty(issue.file)},line=${issue.line},` +
				`title=${escapeProperty(issue.rule_id)}::${escapeMessage(message)}`,
		);
	}
	return lines.join('\n');
}

export function reportDict(
	issues,
	{ files, filesChecked, totalTokens, warnings = [], maxTokens = 2000 },
) {
	const c = counts(issues);
	return {
		schemaVersion: 1,
		files: [...files],
		summary: {
			filesChecked,
			tokens: totalTokens,
			maxTokens,
			findings: c.findings,
			errors: c.errors,
			warnings: c.warnings,
		},
		findings: issues,
		warnings: [...warnings],
	};
}
