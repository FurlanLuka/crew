import { describe, expect, it } from 'bun:test';
import type { Subagent } from '../shared/protocol.js';
import { countRunningAgents, describeAgentsBadge, listAgentRows } from './agents.js';

const NOW = 1_000_000;

const subagent = (taskId: string, patch: Partial<Subagent> = {}): Subagent => ({
	taskId,
	agentType: 'Explore',
	description: `Look at ${taskId}`,
	startedAt: NOW - 30_000,
	step: null,
	isBackground: false,
	...patch,
});

describe('countRunningAgents', () => {
	it('no session → 0', () => {
		expect(countRunningAgents(undefined)).toBe(0);
	});

	it('every listed sub-agent is running → their count', () => {
		expect(countRunningAgents({ subagents: [subagent('a'), subagent('b')] })).toBe(2);
	});
});

describe('describeAgentsBadge', () => {
	it('one → singular', () => {
		expect(describeAgentsBadge(1, 'store-front/main')).toBe('1 agent running in store-front/main');
	});

	it('several → plural', () => {
		expect(describeAgentsBadge(3, 'store-front/main#4')).toBe(
			'3 agents running in store-front/main#4',
		);
	});
});

describe('listAgentRows', () => {
	it('oldest first, with type, description, step and how long it has run', () => {
		const rows = listAgentRows(
			{
				subagents: [
					subagent('late', { startedAt: NOW - 5_000, step: 'read src/cart.ts' }),
					subagent('early', { startedAt: NOW - 120_000, isBackground: true }),
				],
			},
			NOW,
		);

		expect(rows).toEqual([
			{
				taskId: 'early',
				type: 'Explore',
				description: 'Look at early',
				step: null,
				elapsed: '2m',
				isBackground: true,
			},
			{
				taskId: 'late',
				type: 'Explore',
				description: 'Look at late',
				step: 'read src/cart.ts',
				elapsed: '5s',
				isBackground: false,
			},
		]);
	});

	it('no agent type → "agent"', () => {
		expect(listAgentRows({ subagents: [subagent('a', { agentType: null })] }, NOW)[0]?.type).toBe(
			'agent',
		);
	});
});
