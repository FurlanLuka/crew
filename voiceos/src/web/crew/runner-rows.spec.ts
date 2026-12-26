import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { listRunnerRows } from './runner-rows.js';
import type { CrewSetupStatus } from './types.js';

const golden = (name: string): CrewSetupStatus =>
	JSON.parse(
		readFileSync(join(import.meta.dir, '..', '..', '..', 'testdata', name), 'utf8'),
	) as CrewSetupStatus;

describe("a workstream being made (crew's setup status goldens)", () => {
	it('ok → every row ready with its steps done', () => {
		const rows = listRunnerRows(golden('setup-status-ok.json'));

		expect(rows.length).toBeGreaterThan(0);
		expect(rows.every((row) => row.state === 'ok' && row.side === 'ready')).toBe(true);
	});

	it('failed → that row failed, the rest ready', () => {
		const states = listRunnerRows(golden('setup-status-failed.json')).map((row) => row.state);

		expect(states).toContain('failed');
		expect(new Set(states)).toEqual(new Set(['failed', 'ok']));
	});

	it('starting → the running step names the row; a repo with no step yet waits', () => {
		const rows = listRunnerRows(golden('setup-status-starting.json'));
		const running = rows.find((row) => row.state === 'running');

		expect(running?.side).toBe(
			running?.steps.findLast((step) => step.state === 'wait')?.name ?? '',
		);
		expect(
			rows.filter((row) => row.steps.length === 0).every((row) => row.state === 'waiting'),
		).toBe(true);
	});

	it('not read yet → no rows', () => expect(listRunnerRows(null)).toEqual([]));
});
