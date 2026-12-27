import { describe, expect, it } from 'bun:test';
import type { ApiAsk, ApiWorkstream } from '../../api/schema.js';
import { listNeeds } from './needs.js';
import { MACHINES, permission, summary, task } from './spec-fixtures.js';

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
			machines: [],
		});

		expect(rows.map((row) => [row.title, row.sub])).toEqual([
			['Approve the plan?', 'store-front/main · plan'],
			['git push was blocked', 'signals/wrk1 · blocked call'],
			['Task 1', 'store-front/main#1 · task'],
			['Run pnpm add @stripe/stripe-js?', 'store-front/main · permission'],
			['worker died · EADDRINUSE', 'signals/wrk1 · dev server'],
		]);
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
			machines: [],
		});

		expect(rows.map((row) => row.screen)).toEqual([
			{ kind: 'session', ref: 'b/main' },
			{ kind: 'session', ref: 'store-front/main#1' },
		]);
	});

	it('a reply that ended by asking → its question, unless that session has a row, works again or is handed over', () => {
		const needsUser = { text: 'Should I push it?', at: 7 };
		const rows = listNeeds({
			asks: [{ ...permission, ref: 'store-api/main' }],
			denials: [],
			sessions: [
				summary('store-front/main', { needsUser }),
				summary('store-api/main', { needsUser }),
				summary('admin/main', { needsUser, status: 'running' }),
				summary('store-front/main#1', { needsUser }),
				summary('store-front/main#2', { needsUser }),
			],
			workstreams: [],
			tasks: [task(1, { status: 'needs_you' }), task(2, { isHanded: true })],
			machines: [],
		});

		expect(rows.map((row) => [row.title, row.sub])).toEqual([
			['Run pnpm add @stripe/stripe-js?', 'store-api/main · permission'],
			['Should I push it?', 'store-front/main · asked you'],
			['Task 1', 'store-front/main#1 · task'],
		]);
	});

	it('a Claude that stopped by itself → listed with why, its task once; stopped on purpose, out of reach or handed over → not', () => {
		const crashed = { status: 'stopped', error: 'exit code 1' } as const;
		const rows = listNeeds({
			asks: [],
			denials: [],
			sessions: [
				summary('store-front/main', crashed),
				summary('store-front/main#1', crashed),
				summary('store-front/main#2', crashed),
				summary('store-api/main', { ...crashed, isActive: false }),
				summary('admin/main', { status: 'stopped' }),
				summary('vm1:signals/wrk1', { ...crashed, machine: 'vm1' }),
			],
			workstreams: [],
			tasks: [task(1, { status: 'needs_you' }), task(2, { isHanded: true })],
			machines: MACHINES,
		});

		expect(rows.map((row) => [row.title, row.sub, row.screen.ref])).toEqual([
			['Claude stopped: exit code 1', 'store-front/main · restart it', 'store-front/main'],
			['Claude stopped: exit code 1', 'store-front/main#1 · restart it', 'store-front/main#1'],
		]);
	});
});
