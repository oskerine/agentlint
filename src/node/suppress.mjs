/** Inline HTML comment suppressions for agentlint findings. */

const COMMENT_RE =
	/<!--\s*agentlint-(disable-next-line|disable-line|disable|enable)(?:\s+([A-Za-z0-9_.,\s-]+))?\s*-->/gi;
const ALL = '*';

function parseRules(raw) {
	if (raw == null || !String(raw).trim()) return new Set([ALL]);
	const rules = new Set(
		String(raw)
			.split(/[\s,]+/)
			.map((part) => part.trim())
			.filter(Boolean),
	);
	return rules.size ? rules : new Set([ALL]);
}

function covers(disabled, ruleId) {
	return disabled.has(ALL) || disabled.has(ruleId);
}

export function lineSuppressions(text) {
	const current = new Set();
	let pendingNext = null;
	const perLine = new Map();
	const lines = text.split(/\r?\n/);
	for (let i = 0; i < lines.length; i++) {
		const number = i + 1;
		const disabledHere = new Set(current);
		if (pendingNext) {
			for (const rule of pendingNext) disabledHere.add(rule);
			pendingNext = null;
		}
		const commentRe = new RegExp(COMMENT_RE.source, 'gi');
		let match;
		while ((match = commentRe.exec(lines[i])) !== null) {
			const kind = match[1].toLowerCase();
			const rules = parseRules(match[2]);
			if (kind === 'disable') {
				if (rules.has(ALL)) {
					current.clear();
					current.add(ALL);
				} else if (!current.has(ALL)) {
					for (const rule of rules) current.add(rule);
				}
				for (const rule of current) disabledHere.add(rule);
			} else if (kind === 'enable') {
				if (rules.has(ALL)) current.clear();
				else {
					for (const rule of rules) current.delete(rule);
					current.delete(ALL);
				}
				disabledHere.clear();
				for (const rule of current) disabledHere.add(rule);
			} else if (kind === 'disable-line') {
				for (const rule of rules) disabledHere.add(rule);
			} else if (kind === 'disable-next-line') {
				pendingNext = new Set(rules);
			}
		}
		perLine.set(number, disabledHere);
	}
	return perLine;
}

export function applySuppressions(text, issues, disabledRules = new Set()) {
	const perLine = lineSuppressions(text);
	return issues.filter((issue) => {
		if (disabledRules.has(issue.rule_id)) return false;
		const disabled = perLine.get(issue.line) || new Set();
		return !covers(disabled, issue.rule_id);
	});
}
