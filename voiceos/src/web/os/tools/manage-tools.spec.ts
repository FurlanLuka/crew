import { afterEach, beforeEach, describe, expect, it, jest } from 'bun:test';
import type { MaybeAction } from '../workspace/define-tool.js';
import { toGroupDetails, toManageAnswer, toSessionDetails, toStartOptions } from '../manage.js';
import type { OsClient } from '../client.js';
import { MACHINES, summary } from '../spec-fixtures.js';
import { isMakingPlain, onStart, releasePlain, type StartOutcome } from '../started.js';
import { activateAndOpen, removeSession, startPlain } from './manage-mutations.js';
import {
	groupDetailsActions,
	manageActions,
	sessionDetailsActions,
	startActions,
} from './manage-tools.js';
import { byId, click, fakeApi, ids, overview } from './tool-fixtures.js';

const signals = summary('vm1:signals/wrk1', { label: 'signals' });
const idle = summary('crew/main', { label: 'crew', isActive: false, status: 'stopped' });
const group = (members: string[]) => ({
	id: 'g1',
	name: 'work',
	color: 'blue' as const,
	members,
	size: members.length,
});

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

	it('inactive → activate, open to read it, and no group to move to', () =>
		expect(ids(detailsOf('crew/main'))).toEqual(['rename', 'activate', 'open']));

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
		expect(ids(actions)).toContain('take_out:chat/notes');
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

	it('a name said on the way in is kept; changed or cleared on the card, the card wins', async () => {
		const start = byId(
			startActions(toStartOptions(seeded(), { machine: 'vm1', name: 'research' })),
			'start_plain',
		);

		for (const [name, body] of [
			['billing', { machine: 'vm1', name: 'billing' }],
			['', { machine: 'vm1' }],
		] as const) {
			expect((await click(start, { given: { name } })).acts).toEqual([
				{ method: 'POST', path: '/sessions', body },
			]);
		}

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

		return { heard, stop: onStart((_id, outcome) => heard.push(outcome)) };
	};

	const fields = startPlain.fields.parse({ machine: 'local', machineName: 'This Mac' });
	let lastId = 0;
	let stopIds = () => {};

	beforeEach(() => {
		stopIds = onStart((id) => {
			lastId = id;
		});
	});
	afterEach(() => stopIds());

	it('made in time → said, and the tab is told what to open', async () => {
		const { heard, stop } = listen();
		const { api } = fakeApi({}, { ok: true, isQueued: false, ref: 'chat/abc' });

		expect(await startPlain.run({ fields, api } as never)).toMatchObject({ status: 'done' });
		expect(heard).toEqual([{ kind: 'starting' }, { kind: 'started', ref: 'chat/abc' }]);
		// Held until it opens: made is not yet on screen.
		expect(isMakingPlain()).toBe(true);
		releasePlain(lastId);
		expect(isMakingPlain()).toBe(false);
		stop();
	});

	it('crew slow → "still starting", then opened, or why not', async () => {
		jest.useFakeTimers();
		const { heard, stop } = listen();
		let answer: (result: unknown) => void = () => undefined;
		const api = { act: () => new Promise((resolve) => (answer = resolve)) } as unknown as OsClient;
		const running = startPlain.run({ fields, api } as never);

		jest.advanceTimersByTime(1_500);
		expect(await running).toMatchObject({
			status: 'done',
			speech: expect.stringContaining('Still starting') as string,
		});
		expect(heard).toEqual([{ kind: 'starting' }]);
		// Asked again meanwhile: refused, never a second session.
		expect(isMakingPlain()).toBe(true);
		expect((await startPlain.run({ fields, api } as never)).status).toBe('conflict');
		answer({ ok: false, code: 'CREW_FAILED', message: 'no folder there' });
		await Promise.resolve();
		await Promise.resolve();
		expect(heard.at(-1)).toMatchObject({ kind: 'failed', text: expect.any(String) as string });
		expect(isMakingPlain()).toBe(false);
		stop();
	});
});

describe('activateAndOpen', () => {
	it.each<[string, Parameters<typeof fakeApi>[1], StartOutcome]>([
		['taken → opened', { ok: true, isQueued: false }, { kind: 'started', ref: 'crew/main' }],
		[
			'refused → nothing opened, and said once: as the answer',
			{ ok: false, status: 503, code: 'UNAVAILABLE', message: 'out of reach' },
			{ kind: 'failed', text: null },
		],
	])('%s', async (_name, answer, last) => {
		const heard: StartOutcome[] = [];
		const stop = onStart((_id, outcome) => heard.push(outcome));
		const { api } = fakeApi({}, answer);

		await activateAndOpen.run({ fields: { ref: 'crew/main', label: 'crew' }, api } as never);
		expect(heard).toEqual([{ kind: 'starting' }, last]);
		stop();
	});
});

describe('removing a plain session', () => {
	const realFetch = globalThis.fetch;

	afterEach(() => {
		globalThis.fetch = realFetch;
	});

	// crew's side door (/api/crew), answering one reply; what it was asked is kept.
	const crewAnswers = (reply: { code: number; stdout: string; stderr: string }) => {
		const asked: unknown[] = [];

		globalThis.fetch = (async (_url: string, init: { body: string }) => {
			asked.push(JSON.parse(init.body));

			return Response.json(reply);
		}) as unknown as typeof fetch;

		return asked;
	};

	it('its yes says the folder stays, and it is marked as one to be careful with', () => {
		const remove = byId(detailsOf('chat/notes'), 'remove');

		expect(remove.confirm).toContain('Its folder stays');
		expect(remove.destructive).toBe(true);
	});

	it.each([
		['chat/notes', 'local'],
		['vm1:chat/notes', 'vm1'],
	])('%s → stopped, removed by crew on %s, its name freed', async (ref, machine) => {
		const asked = crewAnswers({ code: 0, stdout: '', stderr: '' });
		const { api, acts } = fakeApi({});
		const result = await removeSession.run({ fields: { ref, label: 'notes' }, api } as never);

		expect(result.status).toBe('done');
		expect(asked).toEqual([{ machine, command: { type: 'chat_rm', id: 'chat/notes' } }]);
		expect(acts).toEqual([
			{ method: 'POST', path: `/sessions/${encodeURIComponent(ref)}/deactivate` },
			{ method: 'POST', path: `/sessions/${encodeURIComponent(ref)}/name`, body: { name: '' } },
		]);
	});

	it('crew refuses → its line, that it is deactivated now, and its name kept', async () => {
		crewAnswers({ code: 1, stdout: '', stderr: 'Error: no chat notes' });
		const { api, acts } = fakeApi({});
		const result = await removeSession.run({
			fields: { ref: 'chat/notes', label: 'notes' },
			api,
		} as never);

		expect(result.status).toBe('conflict');
		expect(result.speech).toContain('no chat notes');
		expect(result.speech).toContain('It is deactivated.');
		expect(acts).toHaveLength(1);
	});
});

describe('a request by name', () => {
	const actionsFor = (request: Parameters<typeof toManageAnswer>[1], from = seeded()) =>
		manageActions({ request, answer: toManageAnswer(from, request) });

	it('one match → a yes and a no; the yes does it and shows its details', async () => {
		const actions = actionsFor({ verb: 'group', named: 'signals', to: 'work' });

		// The yes names its session: a card that changed under it has another.
		expect(ids(actions)).toEqual(['do_it:vm1:signals/wrk1', 'keep']);
		const { acts, result } = await click(byId(actions, 'do_it:vm1:signals/wrk1'));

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
