import { isServerFailing } from '../crew/derive.js';
import { describe, expect, it } from 'bun:test';
import type { ApiAsk, ApiSessionSummary } from '../../api/schema.js';
import {
	askTitle,
	describeKind,
	describeSessionSub,
	lookOfSession,
	latestLine,
	screenTitle,
	subLineOf,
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

	it('an ask, then a blocked call, then waiting → needs you, named', () => {
		expect(look(summary('store-front/main'), { asks: [permission] })).toEqual({
			tone: 'needs',
			state: 'Needs you · permission',
		});
		expect(look(summary('store-front/main'), { denials: 1 })).toEqual({
			tone: 'needs',
			state: 'Needs you · blocked call',
		});
	});

	it('it ended by asking → needs you, until it works again', () => {
		const asked = summary('a/main', { needsUser: { text: 'Which cart?', at: 1 } });

		expect(look(asked).state).toBe('Needs you');
		expect(look({ ...asked, status: 'running' }).state).toBe('Working');
		expect(look({ ...asked, status: 'stopped' }).state).toBe('Stopped');
	});

	it('its Claude stopped by itself → said, over a stale wait; an ask still comes first', () => {
		const crashed = summary('a/main', { status: 'stopped', error: 'exit 1' });

		expect(look({ ...crashed, needsUser: { text: 'Which cart?', at: 1 } })).toEqual({
			tone: 'needs',
			state: 'Claude stopped',
		});
		expect(look(crashed, { asks: [{ ...permission, ref: 'a/main' }] }).state).toBe(
			'Needs you · permission',
		);
		expect(look({ ...crashed, isActive: false }).state).toBe('Inactive');
	});

	it('Setup → never inactive: idle, stopped, or stopped by itself with its reason', () => {
		const crew = summary('setup', { kind: 'setup', isActive: false });

		expect(look(crew).state).toBe('Idle');
		expect(look({ ...crew, status: 'stopped' }).state).toBe('Stopped');
		expect(look({ ...crew, status: 'stopped', error: 'exit 1' }).state).toBe('Claude stopped');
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

describe('latestLine', () => {
	it('the last thing said, on one line; never a tool, a result or the words sent', () => {
		const said = session({
			stream: {
				items: [
					{ id: '1', at: 1, kind: 'text', text: 'Reading\n  cart.tsx' },
					{ id: '2', at: 2, kind: 'tool', name: 'Read', summary: 'Read cart.tsx' },
					{ id: '3', at: 3, kind: 'tool_result', ok: true, summary: 'x' },
					{ id: '4', at: 4, kind: 'text', text: '  ' },
					{ id: '5', at: 5, kind: 'user', text: 'add stripe' },
				],
				before: null,
			},
		});

		expect(latestLine(said)).toBe('Reading cart.tsx');
	});

	it('a reply still arriving → it; nothing said → null', () => {
		expect(latestLine(session({ draft: 'Adding the\nwebhook' }))).toBe('Adding the webhook');
		expect(latestLine(session({}))).toBeNull();
		expect(latestLine(null)).toBeNull();
	});
});

describe('subLineOf', () => {
	const said = { id: '1', at: 1, kind: 'text' as const, text: 'Done with the cart' };
	const denial = { id: 'd1', ref: 'a/main', toolName: 'Bash', summary: 'git  push', at: 2 };

	it('an ask, then a blocked call, then the latest narration', () => {
		const stream = { items: [said], before: null };

		expect(subLineOf(session({ stream, asks: [permission], denials: [denial] }))).toBe(
			'Run pnpm add @stripe/stripe-js?',
		);
		expect(subLineOf(session({ stream, denials: [denial] }))).toBe('A call was blocked: git push');
		expect(subLineOf(session({ stream }))).toBe('Done with the cart');
		expect(subLineOf(null)).toBeNull();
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

describe('describeKind', () => {
	it.each([
		['main', 'main session'],
		['chat', 'plain session'],
		['setup', 'always here · every machine'],
		['task', 'task'],
	] as const)('%s → %s', (kind, words) => expect(describeKind(kind)).toBe(words));
});
