#!/usr/bin/env node
/** agentlint CLI: lint AGENTS.md, CLAUDE.md and SKILL.md files. */
import path from 'node:path';
import process from 'node:process';
import { lintFiles } from '../src/node/checks.mjs';
import { discoverFiles } from '../src/node/discovery.mjs';
import { disabledRulesFromConfig, loadConfig, projectSettings } from '../src/node/ignore.mjs';
import { renderGithub, renderText, reportDict, sarifReport } from '../src/node/render.mjs';

const VERSION = '0.2.0';
const USAGE = `Usage: agentlint [check] [paths...] [options]

Lint AGENTS.md, CLAUDE.md and SKILL.md files for broken paths/commands,
duplicates, conflicting instructions and token-budget waste.

Options:
  --format text|json|github|sarif  Output format (default: text, github emits workflow annotations, sarif emits SARIF 2.1.0)
  --max-tokens N                   Warn per file above this estimated token budget (default: 2000)
  --fail-on error|warning|never    Lowest severity that exits 1 (default: warning)
  --version                        Print the version
  -h, --help                       Show this help
`;

function fail(message, code = 2) {
	process.stderr.write(`agentlint: ${message}\n`);
	process.exit(code);
}

function parseArgs(argv) {
	const options = { format: 'text', failOn: 'warning', paths: [] };
	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i];
		if (arg === '-h' || arg === '--help') {
			process.stdout.write(USAGE);
			process.exit(0);
		}
		if (arg === '--version') {
			process.stdout.write(VERSION + '\n');
			process.exit(0);
		}
		if (arg === 'check') continue;
		if (arg.startsWith('--')) {
			let key = arg;
			let value = null;
			const eq = arg.indexOf('=');
			if (eq > 0) {
				key = arg.slice(0, eq);
				value = arg.slice(eq + 1);
			}
			const keys = new Map([
				['--format', 'format'],
				['--max-tokens', 'maxTokens'],
				['--fail-on', 'failOn'],
			]);
			if (!keys.has(key)) fail(`unknown option: ${arg}\n\n${USAGE}`);
			if (value === null) value = argv[++i];
			if (value === undefined) fail(`missing value for ${key}`);
			const name = keys.get(key);
			if (name === 'maxTokens') options[name] = Number(value);
			else options[name] = value;
			continue;
		}
		if (arg.startsWith('-') && arg !== '-') fail(`unknown option: ${arg}\n\n${USAGE}`);
		options.paths.push(arg);
	}
	if (!['text', 'json', 'github', 'sarif'].includes(options.format)) fail('--format must be text, json, github or sarif');
	if (!['error', 'warning', 'never'].includes(options.failOn)) fail('--fail-on must be error, warning or never');
	if (options.maxTokens !== undefined && (!Number.isInteger(options.maxTokens) || options.maxTokens <= 0)) {
		fail('--max-tokens must be a positive integer');
	}
	if (!options.paths.length) options.paths.push('.');
	return options;
}

const options = parseArgs(process.argv.slice(2));
const root = process.cwd();
try {
	const { files, warnings } = discoverFiles(options.paths);
	const missingPaths = warnings.filter((warning) => warning.startsWith('path not found:'));
	const config = loadConfig(root);
	const settings = projectSettings(config);
	const maxTokens = options.maxTokens ?? settings.maxTokens;
	const { issues: found, totalTokens, filesChecked } = lintFiles(files, {
		root,
		maxTokens,
		disabledRules: disabledRulesFromConfig(config),
	});
	const issues = found
		.filter((issue) => settings.rules[issue.rule_id] !== 'off')
		.map((issue) => ({ ...issue, severity: settings.rules[issue.rule_id] ?? issue.severity }));
	issues.sort((a, b) => {
		const byFile = a.file.toLowerCase().localeCompare(b.file.toLowerCase());
		return byFile || a.line - b.line || a.rule_id.localeCompare(b.rule_id) || a.message.localeCompare(b.message);
	});
	const displayFiles = files.map((file) => {
		const relative = path.relative(root, file);
		return relative && !relative.startsWith('..') && !path.isAbsolute(relative)
			? relative.split(path.sep).join('/')
			: file.split(path.sep).join('/');
	});
	const c = {
		errors: issues.filter((issue) => issue.severity === 'error').length,
		warnings: issues.filter((issue) => issue.severity === 'warning').length,
		findings: issues.length,
	};
	if (options.format === 'json') {
		process.stdout.write(
			JSON.stringify(
				reportDict(issues, {
					files: displayFiles,
					filesChecked,
					totalTokens,
					warnings,
					maxTokens,
				}),
				null,
				2,
			) + '\n',
		);
	} else if (options.format === 'sarif') {
		process.stdout.write(JSON.stringify(sarifReport(issues, VERSION), null, 2) + '\n');
		for (const warning of warnings) process.stderr.write(`warning: ${warning}\n`);
	} else if (options.format === 'github') {
		const annotations = renderGithub(issues);
		if (annotations) process.stdout.write(annotations + '\n');
		process.stdout.write(
			`agentlint: ${filesChecked} file(s), ~${totalTokens.toLocaleString('en-US')} tokens, ` +
				`${c.findings} finding(s) (${c.errors} error(s), ${c.warnings} warning(s))\n`,
		);
	} else {
		process.stdout.write(
			renderText(issues, { filesChecked, totalTokens, warnings }) + '\n',
		);
	}
	if (missingPaths.length) process.exitCode = 2;
	else if (options.failOn === 'warning') process.exitCode = c.errors || c.warnings ? 1 : 0;
	else if (options.failOn === 'error') process.exitCode = c.errors ? 1 : 0;
	else process.exitCode = 0;
} catch (error) {
	fail(error && error.message ? error.message : String(error), 2);
}
