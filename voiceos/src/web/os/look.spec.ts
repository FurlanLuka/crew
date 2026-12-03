import { describe, expect, it } from 'bun:test';
import type { ApiAsk, ApiSessionSummary } from '../../api/schema.js';
import {
	askTitle,
	describeSessionSub,
	isServerFailing,
	lookOfSession,
	miniLines,
	screenTitle,
} from './look.js';
import { MACHINES, permission, session, summary, task } from './spec-fixtures.js';

describe('lookOfSession', () => {
	const look = (
		session: ApiSessionSummary,
		extra: { asks?: ApiAsk[]; denials?: number; isOffline?: boolean } = {},
	) =>
		lookOfSession({
			session,
			asks: extra.asks ?? [],
			denials: extra.denials ?? 0,
			isOffline: extra.isOffline ?? false,
		});

	it('an ask, then a blocked call, then waiting → red, named', () => {
		expect(look(summary('store-front/main'), { asks: [permission] })).toEqual({
			tone: 'needs',
			state: 'Needs you · permission',
		});
		expect(look(summary('store-front/main'), { denials: 1 })).toEqual({
			tone: 'needs',
			state: 'Needs you · blocked call',
		});
	});

	it('offline beats working; inactive and idle are told apart', () => {
		expect(look(summary('vm1:a/main', { status: 'running' }), { isOffline: true })).toEqual({
			tone: 'off',
			state: 'Offline',
		});
		expect(look(summary('a/main', { status: 'running' })).tone).toBe('running');
		expect(look(summary('a/main', { isActive: false, status: 'stopped' })).state).toBe('Inactive');
		expect(look(summary('a/main#1', { isActive: false, status: 'stopped' })).state).toBe('Stopped');
		expect(look(summary('a/main')).tone).toBe('good');
	});
});

describe('describeSessionSub', () => {
	it('a task names its number and workstream; an offline machine says so', () => {
		expect(describeSessionSub(summary('store-front/main#2', { branch: 'task/8f21a0' }), [])).toBe(
			'task #2 of store-front/main · This Mac · branch task/8f21a0',
		);
		expect(describeSessionSub(summary('vm1:signals/wrk1'), MACHINES)).toBe(
			'main session · studio-mini is offline · branch main',
		);
	});
});

describe('askTitle', () => {
	it('each kind in a line', () => {
		expect(askTitle(permission)).toBe('Run pnpm add @stripe/stripe-js?');
		expect(
			askTitle({
				id: 'q',
				ref: 'r',
				at: 1,
				kind: 'question',
				questions: [
					{ question: 'First?', options: [], multiSelect: false },
					{ question: 'Second?', options: [], multiSelect: false },
				],
				answers: { 'First?': 'yes' },
			}),
		).toBe('Second?');
		expect(
			askTitle({
				id: 's',
				ref: 'a/main',
				at: 1,
				kind: 'secret',
				to: 'b/main',
				what: 'STRIPE_KEY',
				fromLabel: 'a/main',
				toLabel: 'b/main',
			}),
		).toBe('Copy STRIPE_KEY to a/main?');
	});
});

describe('screenTitle', () => {
	it('a task by its title, a session by its label, a list by its name', () => {
		expect(
			screenTitle(
				{ kind: 'session', ref: 'store-front/main#2' },
				[],
				[task(2, { title: 'Checkout retry' })],
			),
		).toBe('Checkout retry');
		expect(screenTitle({ kind: 'list', list: 'tasks' }, [], [])).toBe('All tasks');
	});
});

describe('miniLines', () => {
	it('the last few said and done lines, never results or diffs', () => {
		const lines = miniLines(
			session({
				stream: {
					items: [
						{ id: '1', at: 1, kind: 'user', text: 'add stripe' },
						{ id: '2', at: 2, kind: 'tool_result', ok: false, summary: 'x' },
						{ id: '3', at: 3, kind: 'tool', name: 'Read', summary: 'Read cart.tsx' },
						{ id: '4', at: 4, kind: 'text', text: 'Reading\nit' },
					],
					before: null,
				},
			}),
		);

		expect(lines).toEqual([
			{ kind: 'user', text: '› add stripe' },
			{ kind: 'tool', text: '▸ Read cart.tsx' },
			{ kind: 'text', text: 'Reading it' },
		]);
	});
});

describe('isServerFailing', () => {
	it('died or not listening → failing; running or starting → not', () => {
		const server = { name: 'api', port: 1, url: null, detail: null };

		expect(isServerFailing({ ...server, state: 'died' })).toBe(true);
		expect(isServerFailing({ ...server, state: 'not listening' })).toBe(true);
		expect(isServerFailing({ ...server, state: 'running' })).toBe(false);
		expect(isServerFailing({ ...server, state: 'starting' })).toBe(false);
	});
});
