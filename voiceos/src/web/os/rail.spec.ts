import { describe, expect, it } from 'bun:test';
import { hasSidebar, listRail, toChip } from './rail.js';
import { MACHINES, permission, summary, task } from './spec-fixtures.js';
import { overview } from './tools/tool-fixtures.js';

const FRONT = 'store-front/main';
const SESSIONS = [
	summary(FRONT, { color: '#a98bff' }),
	summary('crew/main', { isActive: false, status: 'stopped' }),
	summary('setup', { kind: 'setup', label: 'Setup' }),
	summary('chat/notes'),
	summary('vm1:signals/wrk1'),
];
const ACTIVE = ['chat/notes', FRONT, 'vm1:signals/wrk1'];
const world = (overrides: Parameters<typeof overview>[0] = {}) =>
	overview({
		sessions: SESSIONS,
		active: ACTIVE,
		tasks: [],
		asks: [],
		machines: MACHINES,
		...overrides,
	});

const rowOf = (from: ReturnType<typeof world>, openRef: string | null = null, ref = FRONT) => {
	const row = listRail(from, openRef).find((each) => each.ref === ref);

	if (!row) {
		throw new Error(`no row for ${ref}`);
	}

	return row;
};

describe('listRail', () => {
	it('Setup, then the active ones as activated, whichever is open or needs you', () => {
		const order = ['setup', ...ACTIVE];
		const refs = (openRef: string | null, from = world()) =>
			listRail(from, openRef).map((row) => row.ref);

		expect(refs(null)).toEqual(order);
		expect(refs('vm1:signals/wrk1')).toEqual(order);
		expect(refs(FRONT, world({ asks: [permission] }))).toEqual(order);
	});

	it('one is open → marked; an inactive one or a list open → none is', () => {
		const open = (openRef: string | null) =>
			listRail(world(), openRef)
				.filter((row) => row.isOpen)
				.map((row) => row.ref);

		expect(open(FRONT)).toEqual([FRONT]);
		expect(open('crew/main')).toEqual([]);
		expect(open(null)).toEqual([]);
	});

	it('the same name on two machines → the one away from this Mac says where it is', () => {
		const remote = `vm1:${FRONT}`;
		const from = world({
			sessions: [...SESSIONS, summary(remote, { label: FRONT })],
			active: [FRONT, remote, 'vm1:signals/wrk1'],
		});

		expect(listRail(from, null).map((row) => row.title)).toEqual([
			'Setup',
			FRONT,
			`${FRONT} · studio-mini`,
			'vm1:signals/wrk1',
		]);
	});

	it('its state → what needs you first, then which machine is away, and Skip said', () => {
		expect(rowOf(world({ asks: [permission] }))).toMatchObject({
			tone: 'needs',
			state: 'Needs you · permission',
		});
		expect(rowOf(world(), null, 'vm1:signals/wrk1').state).toBe('studio-mini is offline');
		expect(
			rowOf(world({ sessions: [summary(FRONT, { mode: 'skip' })], active: [FRONT] })).state,
		).toBe('Idle · skips permissions');
	});

	it('a running task → what its session waits on, and which machine is away, before its own state', () => {
		const at = `${FRONT}#1`;
		const working = task(1, { status: 'working', isRunning: true });

		const look = (
			session: Parameters<typeof summary>[1],
			from: Parameters<typeof world>[0] = {},
		) => {
			const row = rowOf(
				world({ tasks: [working], sessions: [...SESSIONS, summary(at, session)], ...from }),
			);

			return [row.tasks[0]?.tone, toChip(row).state];
		};

		expect(look({ status: 'running' })).toEqual(['running', 'Idle']);
		expect(look({ status: 'blocked' }, { asks: [{ ...permission, ref: at }] })).toEqual([
			'needs',
			'A task needs you',
		]);
		expect(
			look({}, { denials: [{ id: 'd1', ref: at, toolName: 'Bash', summary: 'git push', at: 2 }] }),
		).toEqual(['needs', 'A task needs you']);

		const away = 'vm1:signals/wrk1';
		const remote = rowOf(
			world({
				tasks: [{ ...working, ref: `${away}#1`, workstream: away }],
				sessions: [...SESSIONS, summary(`${away}#1`)],
			}),
			null,
			away,
		);

		expect(remote.tasks[0]?.state).toBe('studio-mini is offline');
	});

	it('a handed-over task left open → its own state, whatever its session waits on', () => {
		const at = `${FRONT}#1`;
		const row = rowOf(
			world({
				tasks: [task(1, { status: 'done', isHanded: true })],
				sessions: [...SESSIONS, summary(at)],
				asks: [{ ...permission, ref: at }],
			}),
			at,
		);

		expect(row.tasks[0]?.tone).toBe('off');
	});

	it('its tasks → by number; handed over and closed left out; those to start folded', () => {
		const tasks = [
			task(5, { status: 'working', isRunning: true }),
			task(4, { status: 'done', isHanded: true }),
			task(3),
			task(2, { status: 'needs_you' }),
			task(1, { status: 'done', isClosed: true }),
			task(6, { status: 'done' }),
		];

		expect(rowOf(world({ tasks })).tasks.map(({ ref, isFolded }) => [ref, isFolded])).toEqual([
			[`${FRONT}#2`, false],
			[`${FRONT}#3`, true],
			[`${FRONT}#5`, false],
			[`${FRONT}#6`, false],
		]);
	});

	it.each([
		['not started', {}],
		['closed', { status: 'done', isClosed: true }],
		['handed over', { status: 'done', isHanded: true }],
	] as const)('the open task, %s → listed and marked', (_name, overrides) => {
		const row = rowOf(world({ tasks: [task(1, overrides)] }), `${FRONT}#1`);

		expect(row.isOpen).toBe(false);
		expect(row.tasks).toMatchObject([{ isOpen: true, isFolded: false }]);
	});
});

describe('toChip', () => {
	it('stands for its tasks: lit for an open one, and says one needs you', () => {
		const tasks = [task(1, { status: 'needs_you' })];

		expect(toChip(rowOf(world({ tasks }), `${FRONT}#1`))).toMatchObject({
			isOpen: true,
			tone: 'needs',
			state: 'A task needs you',
			tasks: [],
		});
	});

	it('its own ask → said over a task that needs you', () => {
		const from = world({ tasks: [task(1, { status: 'needs_you' })], asks: [permission] });

		expect(toChip(rowOf(from)).state).toBe('Needs you · permission');
	});
});

describe('hasSidebar', () => {
	const DESKTOP = {
		isSettingUp: false,
		isSmall: false,
		isShort: false,
		isTight: false,
		main: 'other',
		hasSide: false,
	} as const;
	const TABLET = { ...DESKTOP, isTight: true };
	const PHONE = { ...TABLET, isSmall: true };

	it.each([
		['a desktop', DESKTOP, true],
		['a desktop on Home', { ...DESKTOP, main: 'home' }, true],
		['a desktop before its first card', { ...DESKTOP, main: null }, true],
		['a desktop with a side card', { ...DESKTOP, hasSide: true }, true],
		['a first project being set up', { ...DESKTOP, isSettingUp: true }, false],
		['a tablet', TABLET, true],
		['a tablet with a side card', { ...TABLET, hasSide: true }, false],
		['a phone', PHONE, true],
		['a phone with a side card over it', { ...PHONE, hasSide: true }, true],
		['a phone on Home', { ...PHONE, main: 'home' }, false],
		['a phone before its first card', { ...PHONE, main: null }, false],
		['a phone held sideways', { ...PHONE, isShort: true }, false],
	] as [string, Parameters<typeof hasSidebar>[0], boolean][])('%s', (_name, params, expected) => {
		expect(hasSidebar(params)).toBe(expected);
	});
});
