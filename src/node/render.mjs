/** Text, JSON, GitHub workflow-command and SARIF output for agentlint. */
import path from 'node:path';
import { pathToFileURL } from 'node:url';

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

function messageWithFix(issue) {
	return issue.fix ? `${issue.message} Fix: ${issue.fix}` : issue.message;
}

export function renderGithub(issues) {
	const lines = [];
	for (const issue of issues) {
		const level = { error: 'error', info: 'notice' }[issue.severity] ?? 'warning';
		lines.push(
			`::${level} file=${escapeProperty(issue.file)},line=${issue.line},` +
				`title=${escapeProperty(issue.rule_id)}::${escapeMessage(messageWithFix(issue))}`,
		);
	}
	return lines.join('\n');
}

export function sarifReport(issues, version) {
	const ruleIds = [...new Set(issues.map((issue) => issue.rule_id))].sort();
	const driver = { name: 'agentlint', version, rules: ruleIds.map((id) => ({ id })) };
	const results = issues.map((issue) => {
		const uri = path.isAbsolute(issue.file)
			? pathToFileURL(issue.file).href
			: issue.file.split('/').map(encodeURIComponent).join('/');
		const physicalLocation = {
			artifactLocation: { uri },
			region: { startLine: issue.line },
		};
		return {
			ruleId: issue.rule_id,
			level: issue.severity === 'info' ? 'note' : issue.severity,
			message: { text: messageWithFix(issue) },
			locations: [{ physicalLocation }],
		};
	});
	return {
		$schema: 'https://docs.oasis-open.org/sarif/sarif/v2.1.0/os/schemas/sarif-schema-2.1.0.json',
		version: '2.1.0',
		runs: [{ tool: { driver }, results }],
	};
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
