import { afterEach, describe, expect, it, jest } from 'bun:test';
import type { MaybeAction } from '../workspace/define-tool.js';
import { toGroupDetails, toManageAnswer, toSessionDetails, toStartOptions } from '../manage.js';
import type { OsClient } from '../client.js';
import { MACHINES, summary } from '../spec-fixtures.js';
import { onStart, type StartOutcome } from '../started.js';
import { startPlain } from './manage-mutations.js';
import {
	groupDetailsActions,
	manageActions,
	sessionDetailsActions,
	startActions,
} from './manage-tools.js';
import { byId, click, fakeApi, ids, overview } from './tool-fixtures.js';

const signals = summary('vm1:signals/wrk1', { label: 'signals' });
const idle = summary('crew/main', { label: 'crew', isActive: false, status: 'stopped' });
const group = (members: string[]) => ({ id: 'g1', name: 'work', color: 'blue' as const, members });

const PAIR = ['store-front/main', 'chat/notes'];

const seeded = (members = PAIR) =>
	overview({
		sessions: [...overview().sessions, signals, idle],
		groups: [group(members)],
		machines: [{ ...MACHINES[0], status: 'connected', detail: null } as (typeof MACHINES)[number]],
	});

const detailsOf = (ref: string, from = seeded()): MaybeAction[] =>
	sessionDetailsActions({ details: toSessionDetails(from, ref) });

describe("a session's details", () => {
	it('active → rename, groups, deactivate; no restart, and only a plain one can be removed', () => {
		expect(ids(detailsOf('store-front/main'))).toEqual([
			'rename',
			'leave',
			'new_group',
			'deactivate',
		]);
		expect(ids(detailsOf('chat/notes'))).toContain('remove');
		expect(ids(detailsOf('vm1:signals/wrk1'))).toContain('join:g1');
	});

	it('inactive → activate, and no group to move to', () =>
		expect(ids(detailsOf('crew/main'))).toEqual(['rename', 'activate']));

	it('gone → nothing to do', () => expect(detailsOf('gone/main')).toEqual([]));

	it('deactivate asks first only while it works', () => {
		const busy = overview({ sessions: [summary('a/main', { status: 'running' })] });

		expect(byId(detailsOf('store-front/main'), 'deactivate').confirm).toBeUndefined();
		expect(byId(detailsOf('a/main', busy), 'deactivate').confirm).toContain('working');
	});

	it('leaving a group of two says the group ends; of three it does not ask', () => {
		const three = seeded([...PAIR, 'vm1:signals/wrk1']);

		expect(byId(detailsOf('chat/notes'), 'leave').confirm).toContain('work ends');
		expect(byId(detailsOf('chat/notes', three), 'leave').confirm).toBeUndefined();
	});

	it('its clicks → the API, a remote ref whole', async () => {
		const joined = await click(byId(detailsOf('vm1:signals/wrk1'), 'join:g1'));

		expect(joined.acts).toEqual([
			{ method: 'POST', path: '/groups/g1/members', body: { ref: 'vm1:signals/wrk1' } },
		]);

		const renamed = await click(byId(detailsOf('chat/notes'), 'rename'), {
			given: { name: ' x ' },
		});

		expect(renamed.acts).toEqual([
			{ method: 'POST', path: '/sessions/chat%2Fnotes/name', body: { name: 'x' } },
		]);
	});
});

describe("a group's details", () => {
	const actions = groupDetailsActions({ details: toGroupDetails(seeded(), 'g1') });

	it('deactivate all → asks, then each in turn; the sum is said', async () => {
		const all = byId(actions, 'deactivate_all');

		expect(all.confirm).toContain('2 sessions in work');
		const { acts, result } = await click(all);

		expect(acts.map((act) => act.path)).toEqual([
			'/sessions/store-front%2Fmain/deactivate',
			'/sessions/chat%2Fnotes/deactivate',
		]);
		expect(result).toMatchObject({ status: 'done' });
	});

	it('every one refused → a conflict that names them', async () => {
		const { result } = await click(byId(actions, 'deactivate_all'), {
			answer: { ok: false, status: 503, code: 'UNAVAILABLE', message: 'out of reach' },
		});

		expect(result.status).toBe('conflict');
		expect(result.speech).toContain('store-front: ');
	});
});

describe('starting one', () => {
	it('no machine yet → one pick each, never an offline one', () => {
		const offline = startActions(toStartOptions(overview(), {}));

		expect(ids(startActions(toStartOptions(seeded(), {})))).toEqual(['pick:local', 'pick:vm1']);
		expect(ids(offline)).toEqual(['pick:local']);
	});

	it('a machine picked → what is inactive there, a plain one, and the way back', () =>
		expect(ids(startActions(toStartOptions(seeded(), { machine: 'local' })))).toEqual([
			'machines',
			'activate:crew/main',
			'start_plain',
		]));

	it('a name said on the way in is kept, and not asked again', async () => {
		const start = byId(
			startActions(toStartOptions(seeded(), { machine: 'vm1', name: 'research' })),
			'start_plain',
		);

		expect(Object.keys(start.params)).toEqual(['dir']);
		expect((await click(start)).acts).toEqual([
			{ method: 'POST', path: '/sessions', body: { machine: 'vm1', name: 'research' } },
		]);
	});
});

describe('startPlain', () => {
	afterEach(() => {
		jest.useRealTimers();
	});

	const listen = () => {
		const heard: StartOutcome[] = [];

		return { heard, stop: onStart((outcome) => heard.push(outcome)) };
	};

	const fields = startPlain.fields.parse({ machine: 'local', machineName: 'This Mac' });

	it('made in time → said, and the tab is told what to open', async () => {
		const { heard, stop } = listen();
		const { api } = fakeApi({}, { ok: true, isQueued: false, ref: 'chat/abc' });

		expect(await startPlain.run({ fields, api } as never)).toMatchObject({ status: 'done' });
		expect(heard).toEqual([{ kind: 'started', ref: 'chat/abc' }]);
		stop();
	});

	it('crew slower than a tool may take → "still starting", then opened, or why not', async () => {
		jest.useFakeTimers();
		const { heard, stop } = listen();
		let answer: (result: unknown) => void = () => undefined;
		const api = { act: () => new Promise((resolve) => (answer = resolve)) } as unknown as OsClient;
		const running = startPlain.run({ fields, api } as never);

		jest.advanceTimersByTime(7_000);
		expect(await running).toMatchObject({
			status: 'done',
			speech: expect.stringContaining('Still starting') as string,
		});
		expect(heard).toEqual([]);
		answer({ ok: false, code: 'CREW_FAILED', message: 'no folder there' });
		await Promise.resolve();
		await Promise.resolve();
		expect(heard).toMatchObject([{ kind: 'failed' }]);
		stop();
	});
});

describe('a request by name', () => {
	const actionsFor = (request: Parameters<typeof toManageAnswer>[1], from = seeded()) =>
		manageActions({ request, answer: toManageAnswer(from, request) });

	it('one match → a yes and a no; the yes does it and shows its details', async () => {
		const actions = actionsFor({ verb: 'group', named: 'signals', to: 'work' });

		expect(ids(actions)).toEqual(['do_it', 'keep']);
		const { acts, result } = await click(byId(actions, 'do_it'));

		expect(acts).toEqual([
			{ method: 'POST', path: '/groups/g1/members', body: { ref: 'vm1:signals/wrk1' } },
		]);
		expect(result).toMatchObject({ open: { args: { ref: 'vm1:signals/wrk1' } } });
	});

	it('two matches → one pick each, carrying what was asked; never a yes', async () => {
		const twins = overview({
			sessions: [summary('api/main', { label: 'api' }), summary('vm1:api/main', { label: 'api' })],
		});
		const actions = actionsFor({ verb: 'rename', named: 'api', to: 'billing' }, twins);

		expect(ids(actions)).toEqual(['pick:api/main', 'pick:vm1:api/main', 'keep']);
		expect((await click(byId(actions, 'pick:vm1:api/main'))).acts).toEqual([
			{ method: 'POST', path: '/sessions/vm1%3Aapi%2Fmain/name', body: { name: 'billing' } },
		]);
	});

	it('nothing to do → only the way out', () =>
		expect(ids(actionsFor({ verb: 'deactivate', named: 'crew' }))).toEqual(['keep']));
});
