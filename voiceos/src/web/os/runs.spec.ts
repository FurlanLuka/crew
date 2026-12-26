import { describe, expect, it } from 'bun:test';
import type { ApiSession, ApiSessionRuns } from '../../api/schema.js';
import { countRunningAgents, describeRunCount, findRun, listRuns } from './runs.js';

const RUNS: ApiSessionRuns = {
	ref: 'store-front/main',
	subagents: [
		{
			taskId: 't1',
			toolUseId: 'tu1',
			agentType: 'Explore',
			description: 'find the retry callers',
			startedAt: 1,
			isRunning: true,
			items: [{ id: 'i1', at: 2, kind: 'tool', name: 'Grep', summary: 'Grep retry' }],
		},
	],
	peers: [
		{
			requestId: 'r1',
			kind: 'ask',
			fromRef: 'checkout-api/main',
			fromLabel: 'checkout-api/main',
			text: 'Which port does the cart use?',
			status: 'answered',
			startedAt: 3,
			settledAt: 4,
			step: null,
			answer: '4100',
			items: [],
		},
	],
};

describe('what the counts say', () => {
	const [running, ended] = listRuns(RUNS);

	it.each([
		['running and finished', [running!, ended!], '1 running, 1 finished.'],
		['only running', [running!], '1 running.'],
		['only finished', [ended!, ended!], 'None running, 2 finished.'],
	])('%s', (_name, runs, said) => expect(describeRunCount(runs)).toBe(said));

	it('its machine out of reach → none counted as running', () => {
		const session = { subagents: [{ taskId: 't1' }] } as unknown as ApiSession;

		expect(countRunningAgents({ session, isOffline: false })).toBe(1);
		expect(countRunningAgents({ session, isOffline: true })).toBe(0);
	});
});

describe('listRuns', () => {
	it('sub-agents first, then asks of it, each with what it says of itself', () => {
		expect(
			listRuns(RUNS).map((run) => [run.kind, run.id, run.sub, run.isRunning, run.answer]),
		).toEqual([
			['subagent', 't1', 'Explore · running', true, null],
			['peer', 'r1', 'asked by checkout-api/main · answered', false, '4100'],
		]);
	});

	it('a secret is said as one; one still unsettled is running; nothing read yet → none', () => {
		const [peer] = listRuns({
			...RUNS,
			subagents: [],
			peers: [{ ...RUNS.peers[0]!, kind: 'secret', settledAt: null }],
		});

		expect(peer).toMatchObject({ sub: 'secret for checkout-api/main · answered', isRunning: true });
		expect(listRuns(null)).toEqual([]);
	});
});

describe('listRuns: the order', () => {
	it('what still runs is ahead of what ended', () => {
		const [ended] = RUNS.subagents;
		const runs = listRuns({
			...RUNS,
			subagents: [
				{ ...ended!, isRunning: false },
				{ ...ended!, taskId: 't2' },
			],
		});

		expect(runs.map((run) => run.id)).toEqual(['t2', 't1', 'r1']);
	});
});

describe('findRun', () => {
	it("by its own id or by its Agent call's id; unknown → none", () => {
		const runs = listRuns(RUNS);

		expect(findRun(runs, 't1')?.id).toBe('t1');
		expect(findRun(runs, 'tu1')?.id).toBe('t1');
		expect(findRun(runs, 'r1')?.kind).toBe('peer');
		expect(findRun(runs, 'nope')).toBeUndefined();
	});
});
