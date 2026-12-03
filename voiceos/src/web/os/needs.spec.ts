import { describe, expect, it } from 'bun:test';
import type { ApiAsk, ApiWorkstream } from '../../api/schema.js';
import { listNeeds } from './needs.js';
import { permission, summary, task } from './spec-fixtures.js';

describe('listNeeds', () => {
	const workstreams: ApiWorkstream[] = [
		{
			ref: 'vm1:signals/wrk1',
			machine: 'vm1',
			label: 'signals/wrk1',
			name: null,
			branch: 'wrk1',
			isChat: false,
			isRepoless: false,
			root: null,
			status: 'idle',
			isActive: true,
			openTasks: 0,
			servers: [{ name: 'worker', port: 7070, url: null, state: 'died', detail: 'EADDRINUSE' }],
		},
	];

	it('asks, blocked calls, tasks that need you, oldest first, then servers that died', () => {
		const rows = listNeeds({
			asks: [permission, { ...permission, id: 'a0', at: 1, kind: 'plan', plan: '…' } as ApiAsk],
			denials: [
				{ id: 'd1', ref: 'vm1:signals/wrk1', toolName: 'Bash', summary: 'git push', at: 3 },
			],
			sessions: [
				summary('store-front/main'),
				summary('vm1:signals/wrk1', { label: 'signals/wrk1' }),
			],
			workstreams,
			tasks: [
				task(1, { status: 'needs_you', updated: '1970-01-01T00:00:00.004Z' }),
				task(2, { status: 'needs_you', isClosed: true }),
			],
		});

		expect(rows.map((row) => [row.title, row.sub])).toEqual([
			['Approve the plan?', 'store-front/main · plan'],
			['git push was blocked', 'signals/wrk1 · blocked call'],
			['Task 1', 'store-front/main#1 · task'],
			['Run pnpm add @stripe/stripe-js?', 'store-front/main · permission'],
			['worker died · EADDRINUSE', 'signals/wrk1 · dev server'],
		]);
		expect(rows.at(-1)?.side).toEqual({ kind: 'servers' });
	});

	it('a secret goes to the session that holds it; a task with an ask is listed once', () => {
		const rows = listNeeds({
			asks: [
				{
					id: 's',
					ref: 'a/main',
					at: 1,
					kind: 'secret',
					to: 'b/main',
					what: 'KEY',
					fromLabel: 'a/main',
					toLabel: 'b/main',
				},
				{ ...permission, ref: 'store-front/main#1' },
			],
			denials: [],
			sessions: [],
			workstreams: [],
			tasks: [task(1, { status: 'needs_you' })],
		});

		expect(rows.map((row) => row.screen)).toEqual([
			{ kind: 'session', ref: 'b/main' },
			{ kind: 'session', ref: 'store-front/main#1' },
		]);
	});
});
