import { describe, expect, it } from 'bun:test';
import { listRunningAgents } from './agents.js';
import { agent, MACHINES, summary } from './spec-fixtures.js';

describe('listRunningAgents', () => {
	it('every session and task → its running agents, oldest first', () => {
		const rows = listRunningAgents({
			machines: [],
			sessions: [
				summary('a/main', { label: 'a', subagents: [agent('t1', { startedAt: 5 })] }),
				summary('b/main#2', {
					label: 'b#2',
					subagents: [
						agent('t1', { startedAt: 2, agentType: null }),
						agent('t2', { startedAt: 9 }),
					],
				}),
				summary('c/main'),
			],
		});

		expect(rows.map((row) => [row.id, row.session, row.type])).toEqual([
			['b/main#2:t1', 'b#2', 'sub-agent'],
			['a/main:t1', 'a', 'Explore'],
			['b/main#2:t2', 'b#2', 'Explore'],
		]);
	});

	it("a machine out of reach → left out; the Crew session's own → listed", () => {
		const rows = listRunningAgents({
			machines: MACHINES,
			sessions: [
				summary('vm1:signals/main', { subagents: [agent('t1')] }),
				summary('setup', { kind: 'setup', subagents: [agent('t2')] }),
			],
		});

		expect(rows.map((row) => row.id)).toEqual(['setup:t2']);
	});
});
