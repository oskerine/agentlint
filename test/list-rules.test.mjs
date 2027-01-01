import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import process from 'node:process';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const bin = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'agentlint.mjs');
const expectedIds = [
    'AGL-PATH-001',
    'AGL-PATH-002',
    'AGL-CMD-001',
    'AGL-CMD-002',
    'AGL-DUP-001',
    'AGL-DUP-002',
    'AGL-CONFLICT-001',
    'AGL-TOKEN-001',
    'AGL-IO-001',
];

function run(args) {
    return execFileSync(process.execPath, [bin, ...args], { encoding: 'utf8' });
}

test('--list-rules prints every rule in text form', () => {
    const lines = run(['--list-rules']).trim().split(String.fromCharCode(10));
    assert.deepEqual(lines.map((line) => line.split(' ')[0]), expectedIds);
    assert.ok(lines[0].startsWith('AGL-PATH-001 error '));
    assert.ok(lines[1].startsWith('AGL-PATH-002 info '));
});

test('--list-rules --format json prints rule objects', () => {
    const rules = JSON.parse(run(['--list-rules', '--format', 'json']));
    assert.deepEqual(rules.map((rule) => rule.id), expectedIds);
    for (const rule of rules) {
        assert.deepEqual(Object.keys(rule).sort(), ['description', 'id', 'severity']);
        assert.ok(rule.description.length > 0);
    }
});
