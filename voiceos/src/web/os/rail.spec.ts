import { describe, expect, it } from 'bun:test';
import { listRail, toChip } from './rail.js';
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
