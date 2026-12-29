import { describe, expect, it } from 'bun:test';
import { COMMAND_TRAITS } from '../crew/commands.js';
import { configureLog } from '../log.js';
import type { Observation, WorktreeInfo } from '../shared/protocol.js';
import type { TaskInfo } from '../shared/tasks.js';
import { worktree } from '../../test/support/reduce.js';
import {
	RemoteHost,
	describeVersionRefusal,
	findSessionInfo,
	historySourcesOf,
	isAllowedCrewCall,
	planCrewCall,
	type HandsManager,
} from './host.js';
import type { HandsEffect } from './mapping.js';
import { encodeLine, parseRemoteLine, SILENCE_LIMIT_MS, type RemoteMessage } from './protocol.js';

configureLog({ quiet: true });

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);

// A host with a stand-in manager: records what it was asked, and reports through `emit`.
const createHost = ({
	listWorktrees = async () => [worktree('store/main')],
	onListed = () => undefined,
	onRan = () => undefined,
}: {
	listWorktrees?: () => Promise<WorktreeInfo[]>;
	onListed?: (worktrees: WorktreeInfo[]) => void;
	onRan?: (args: string[]) => void;
} = {}) => {
	const clock = { now: 1_000 };
	const restored: (string | undefined)[] = [];
	const handled: HandsEffect[] = [];
	const running = new Set<string>();
	let emit: (observation: Observation) => void = () => undefined;
	const manager: HandsManager = {
		handle: (effect) => {
			handled.push(effect);
		},
		listRunning: () => [...running],
	};
	const host = new RemoteHost({
		version: 'test',
		host: 'vm1',
		createManager: (port) => {
			emit = port.emit;

			return manager;
		},
		listWorktrees,
		onListed,
		onRan,
		// Echoes what it was asked: the argv, and what came on stdin after a '<'.
		runCrew: async (args, options) => ({
			code: 0,
			stdout: [args.join(' '), ...(options?.stdin ? [`< ${options.stdin}`] : [])].join(' '),
			stderr: '',
		}),
		readMedia: (name) => (name === 'shot.png' ? PNG : null),
		restoreHistory: async (dispatch, under) => {
			restored.push(under);

			if (under !== undefined) {
				dispatch({ type: 'history_restored', ref: under, items: [] });
			}
		},
		now: () => clock.now,
	});

	return {
		host,
		handled,
		running,
		clock,
		restored,
		emit: (observation: Observation) => emit(observation),
	};
};

const connect = (host: RemoteHost) => {
	const received: RemoteMessage[] = [];
	let isClosed = false;
	const link = host.connect({
		write: (text) => {
			for (const line of text.split('\n').filter(Boolean)) {
				const parsed = parseRemoteLine(line);

				if (parsed.ok) {
					received.push(parsed.message);
				}
			}
		},
		close: () => {
			isClosed = true;
		},
	});
	const say = (message: Parameters<typeof encodeLine>[0]) =>
		link.receive(encodeLine(message).trim());

	return { received, say, link, isClosed: () => isClosed };
};

const hello = (mainId = 'main-1', runId = 'run-1') => ({
	type: 'hello' as const,
	version: 'test',
	mainId,
	runId,
	pending: [],
});

const tick = () => new Promise((resolve) => setTimeout(resolve, 5));

describe('RemoteHost', () => {
	it('the same main again (its old link half open) → takes over; the old link is closed', () => {
		const { host } = createHost();
		const first = connect(host);
		const second = connect(host);

		first.say(hello('main-1', 'run-1'));
		second.say(hello('main-1', 'run-2'));

		expect(first.isClosed()).toBe(true);
		expect(second.received[0]?.type).toBe('hello');
	});

	it('a workstream renamed or removed while no main listens → the next hello brings it, once, and its conversation', async () => {
		const { host, emit, restored, clock } = createHost();
		const first = connect(host);
		const goneOf = ([message]: RemoteMessage[]) =>
			message?.type === 'hello' ? message.snapshot.gone : undefined;

		first.say(hello());
		first.link.closed();
		restored.length = 0;
		emit({ type: 'workstream_gone', ref: 'store/main', movedTo: 'store/cart' });
		emit({ type: 'workstream_gone', ref: 'admin/main', movedTo: null });
		host.restoreMoved('store/cart');
		await tick();
		expect(restored).toEqual([]);

		const again = connect(host);

		again.say(hello());
		await tick();
		expect(goneOf(again.received)).toEqual([
			{ id: expect.any(String), ref: 'store/main', movedTo: 'store/cart' },
			{ id: expect.any(String), ref: 'admin/main', movedTo: null },
		]);
		expect(restored).toEqual(['store/cart']);

		clock.now += 100;
		again.say({ type: 'ping' });
		again.link.closed();
		const last = connect(host);

		last.say(hello());
		await tick();
		expect(goneOf(last.received)).toBeUndefined();
	});

	it('told to a main that was already asleep → told again on its next hello', async () => {
		const { host, emit, clock } = createHost();
		const asleep = connect(host);

		asleep.say(hello());
		clock.now += 1_000;
		emit({ type: 'workstream_gone', ref: 'store/main', movedTo: null });
		await tick();
		clock.now += SILENCE_LIMIT_MS + 1;
		host.dropSilent();

		const awake = connect(host);

		awake.say(hello());
		expect(awake.received[0]).toMatchObject({
			type: 'hello',
			snapshot: { gone: [{ id: expect.any(String), ref: 'store/main', movedTo: null }] },
		});
	});

	it('renamed while a main listens → its conversation goes there at once', async () => {
		const { host, restored } = createHost();
		const { say, received } = connect(host);

		say(hello());
		restored.length = 0;
		host.restoreMoved('store/cart');
		expect(restored).toEqual(['store/cart']);
		expect(received.at(-1)).toMatchObject({ type: 'input', input: { ref: 'store/cart' } });
	});

	it('another main → refused as held; the first keeps the machine', () => {
		const { host } = createHost();
		const first = connect(host);
		const other = connect(host);

		first.say(hello('main-1'));
		other.say(hello('main-2'));

		expect(other.received).toEqual([
			{ type: 'refused', reason: 'held', detail: 'Another crew server drives this machine.' },
		]);
		expect(first.isClosed()).toBe(false);
	});

	it('another release → refused, saying what to do', () => {
		const { host } = createHost();
		const main = connect(host);

		main.say({ ...hello(), version: 'other' });

		expect(main.received[0]).toMatchObject({ type: 'refused', reason: 'version' });
		expect(main.isClosed()).toBe(true);
	});

	it('a main silent past the limit → dropped, so its reconnect is not refused', () => {
		const { host, clock } = createHost();
		const main = connect(host);

		main.say(hello());
		clock.now += SILENCE_LIMIT_MS + 1;
		host.dropSilent();

		expect(main.isClosed()).toBe(true);
	});

	it('a send to a session not running here → reported stopped, not lost silently', async () => {
		const { host, handled } = createHost();
		const main = connect(host);

		main.say(hello());
		main.say({
			type: 'effect',
			seq: 1,
			effect: { type: 'worker_send', ref: 'store/main', text: 'hi' },
		});
		await tick();

		expect(handled).toEqual([]);
		expect(main.received).toContainEqual({
			type: 'input',
			input: { type: 'worker_exited', ref: 'store/main', error: 'It was not running.' },
		});
	});

	it('the same effect twice (resent after a drop) → applied once, acknowledged', () => {
		const { host, handled } = createHost();
		const main = connect(host);
		const start = { type: 'worker_start' as const, ref: 'store/main', mode: 'auto' as const };

		main.say(hello());
		main.say({ type: 'effect', seq: 1, effect: start });
		main.say({ type: 'effect', seq: 1, effect: start });

		expect(handled).toEqual([start]);
		expect(main.received.filter((message) => message.type === 'ack')).toEqual([
			{ type: 'ack', upTo: 1 },
			{ type: 'ack', upTo: 1 },
		]);
	});

	it("an image → its bytes go first, once per link; a turn's end carries its id and commit", async () => {
		const { host, emit } = createHost();

		await host.refreshWorktrees();

		const main = connect(host);

		main.say(hello());
		emit({ type: 'image', ref: 'store/main', name: 'shot.png', alt: '' });
		emit({ type: 'image', ref: 'store/main', name: 'shot.png', alt: '' });
		emit({ type: 'turn_ended', ref: 'store/main', costUsd: 0, text: 'done' });
		await tick();

		const kinds = main.received.map((message) =>
			message.type === 'input' ? message.input.type : message.type,
		);

		expect(kinds.slice(1)).toEqual(['media', 'image', 'image', 'turn_ended']);
		expect(main.received.at(-1)).toMatchObject({
			type: 'input',
			input: { type: 'turn_ended', turnId: expect.stringMatching(/-1$/) },
		});
	});

	it('crew calls → dev commands answered; anything else refused', async () => {
		const ran: string[][] = [];
		const { host } = createHost({ onRan: (args) => ran.push(args) });
		const main = connect(host);

		main.say(hello());
		main.say({ type: 'call', id: 1, method: 'crew', args: ['dev', 'status', '--json'] });
		main.say({ type: 'call', id: 2, method: 'crew', args: ['rm', 'workspace', 'store'] });
		await tick();

		// What ran is told, for the changelog; what was refused did not
		expect(ran).toEqual([['dev', 'status', '--json']]);

		expect(main.received).toContainEqual({
			type: 'result',
			id: 1,
			ok: true,
			value: { code: 0, stdout: 'dev status --json', stderr: '' },
		});
		expect(main.received).toContainEqual({
			type: 'result',
			id: 2,
			ok: false,
			error: 'not allowed',
		});
	});
});

describe("the page's typed commands from the main", () => {
	const answerTo = async (call: Record<string, unknown>) => {
		const { host } = createHost();
		const main = connect(host);

		main.say(hello());
		main.say({ type: 'call', id: 1, method: 'crew', args: [], ...call } as never);
		await tick();

		return main.received.find((message) => message.type === 'result');
	};

	it('→ built into argv here and run, whatever args say: the command is the truth', async () => {
		expect(
			await answerTo({
				args: ['dev', 'status', '--json'],
				command: { type: 'rm_workstream', ref: 'store/wrk1', confirm: true },
			}),
		).toEqual({
			type: 'result',
			id: 1,
			ok: true,
			value: { code: 0, stdout: 'rm workstream store/wrk1', stderr: '' },
		});
	});

	it('a prompt → on stdin, not in argv', async () => {
		expect(
			await answerTo({ command: { type: 'tool_add', name: 'Review PR', prompt: 'Review it.' } }),
		).toMatchObject({ ok: true, value: { stdout: 'tool add Review PR --prompt=- < Review it.' } });
	});

	it('not a command crew/commands.ts knows → refused with the fields that failed', async () => {
		expect(await answerTo({ command: { type: 'rm_workstream', ref: 'store/wrk1' } })).toEqual({
			type: 'result',
			id: 1,
			ok: false,
			error: 'invalid command: confirm',
		});
	});

	it("local-only (it would stop, replace or re-key this machine's server) → refused", async () => {
		for (const command of [
			{ type: 'server_restart' },
			{ type: 'uninstall', mode: 'purge', confirm: true },
			{ type: 'keys_set', name: 'soniox', value: 'sk' },
		]) {
			expect(await answerTo({ command })).toMatchObject({ ok: false });
		}
	});
});

describe('a task or tool command from the main', () => {
	it('→ this machine lists its worktrees again at once, so the main sees the change before the next poll', async () => {
		let tasks: TaskInfo[] = [];
		const { host } = createHost({
			listWorktrees: async () => [{ ...worktree('store/main'), root: '/work/store', tasks }],
		});
		const main = connect(host);

		await host.refreshWorktrees();
		main.say(hello());
		await tick();

		const listings = () => main.received.filter((message) => message.type === 'worktrees');
		const before = listings().length;
		const added = { ...TASK, n: 4, title: 'Check the logs' };

		// crew adds it; a read that is not a task's changes nothing to send.
		tasks = [added];
		main.say({ type: 'call', id: 1, method: 'crew', args: [], command: { type: 'ls_projects' } });
		await tick();

		expect(listings()).toHaveLength(before);

		main.say({
			type: 'call',
			id: 2,
			method: 'crew',
			args: [],
			command: { type: 'task_add', ref: 'store/main', title: 'Check the logs' },
		});
		await tick();

		expect(listings()).toHaveLength(before + 1);
		expect(listings().at(-1)).toMatchObject({ worktrees: [{ tasks: [{ n: 4 }] }] });
	});
});

const TASK: TaskInfo = {
	n: 3,
	id: 'a1b2c3',
	title: 'Fix the cart total',
	status: 'working',
	budget: { spent: 0 },
	rounds: { count: 1 },
	created: '2026-10-02T09:30:00Z',
	updated: '2026-10-02T09:30:00Z',
};

describe('findSessionInfo', () => {
	const store = { ...worktree('store/main'), root: '/work/store', tasks: [TASK] };
	const listed = [worktree('admin/main'), store];

	it.each([
		['a listed worktree', 'admin/main', worktree('admin/main')],
		[
			'a task its workstream lists → in its folder, by its title',
			'store/main#3',
			{
				ref: 'store/main#3',
				label: '#3 Fix the cart total',
				branch: '',
				cwd: '/work/store',
				dirs: [],
				isPinned: false,
				root: '/work/store',
			},
		],
		[
			'a task not listed yet → still startable, titled Task',
			'store/main#9',
			{
				ref: 'store/main#9',
				label: '#9 Task',
				branch: '',
				cwd: '/work/store',
				dirs: [],
				isPinned: false,
				root: '/work/store',
			},
		],
		['a task of a workstream not here', 'notes/research#1', undefined],
		['a worktree not here', 'store/wrk7', undefined],
	])('%s', (_, ref, info) => {
		expect(findSessionInfo(listed, ref)).toEqual(info);
	});

	it("a restart → a task's history has a folder and an image source; a workstream gone has neither", () => {
		const { getCwd, getImageSource } = historySourcesOf(listed);

		expect(getCwd('store/main#3')).toBe('/work/store');
		expect(getImageSource('store/main#3')).toMatchObject({ ref: 'store/main#3' });
		expect(getCwd('store/wrk7')).toBeNull();
		expect(getImageSource('store/wrk7')).toBeUndefined();
	});
});

describe('planCrewCall', () => {
	it('no command → the dev-watch allow-list as before', () => {
		expect(planCrewCall({ args: ['dev', 'status', '--json'] })).toEqual({
			ok: true,
			args: ['dev', 'status', '--json'],
			label: 'dev status',
		});
		expect(planCrewCall({ args: ['rm', 'workspace', 'store'] })).toEqual({
			ok: false,
			reason: 'args',
			error: 'not allowed',
		});
	});

	it('a command → its argv and stdin, labelled by its type alone (never a value)', () => {
		expect(
			planCrewCall({
				args: [],
				command: { type: 'add_override', ref: 'a/b', var: 'TOKEN', value: 'secret' },
			}),
		).toEqual({
			ok: true,
			args: ['add', 'override', 'a/b', 'TOKEN=secret'],
			label: 'add_override',
			timeoutMs: 120_000,
		});
	});

	it("a command's timeout is its variant's, not the wire's capped one", () => {
		expect(
			planCrewCall({
				args: [],
				timeoutMs: 300_000,
				command: { type: 'add_workstream', ref: 'store/wrk2' },
			}),
		).toMatchObject({ ok: true, timeoutMs: 600_000 });
		expect(planCrewCall({ args: ['dev', 'check', 'a/b', '--json'], timeoutMs: 75_000 })).toEqual({
			ok: true,
			args: ['dev', 'check', 'a/b', '--json'],
			label: 'dev check',
			timeoutMs: 75_000,
		});
	});
});

describe('a line from the main that does not parse', () => {
	it('→ dropped; the main stays attached and its next call is answered', async () => {
		const { host } = createHost();
		const main = connect(host);

		main.say(hello());
		main.link.receive('not json at all');
		main.link.receive('{"type":"nonsense"}');
		main.say({ type: 'call', id: 1, method: 'crew', args: ['dev', 'status', '--json'] });
		await tick();

		expect(main.isClosed()).toBe(false);
		expect(main.received).toContainEqual({
			type: 'result',
			id: 1,
			ok: true,
			value: { code: 0, stdout: 'dev status --json', stderr: '' },
		});
	});
});

describe('isAllowedCrewCall', () => {
	it.each([
		[['dev', 'status', '--json'], true],
		[['dev', 'check', 'store/main', '--json', '--wait'], true],
		[['dev', 'start', 'store/main', '--json'], true],
		[['fix', 'store/main', '--print'], true],
		[['dev', 'rm', 'store', 'api'], false],
		[['dev', 'proxy', 'stop'], false],
		[['dev', 'start', 'a/b', 'c/d'], false],
		[['dev', 'start', 'a/b', '--apply'], false],
		[['fix', '--print', 'store/main'], false],
		[['fix', 'store/main', '--print', '--yes'], false],
		[['rm', 'workspace', 'store'], false],
	])('%p → %p', (args, isAllowed) => {
		expect(isAllowedCrewCall(args as string[])).toBe(isAllowed);
	});

	// What the link sends for a typed command whose argv is too long (link.ts, toOldArgs).
	it('a command type alone → never', () => {
		expect(Object.keys(COMMAND_TRAITS).filter((type) => isAllowedCrewCall([type]))).toEqual([]);
	});
});

describe('what a remote sends', () => {
	it("its own usage limits → kept here, never sent (the main's are its own login's)", async () => {
		const { host, emit } = createHost();
		const main = connect(host);

		main.say(hello());
		emit({ type: 'limits', limits: { fiveHour: 10, sevenDay: 20, resetsAt: null } });
		emit({ type: 'turn_started', ref: 'store/main' });
		await tick();

		expect(main.received.filter((message) => message.type === 'input')).toEqual([
			{ type: 'input', input: { type: 'turn_started', ref: 'store/main' } },
		]);
	});
});

describe('describeVersionRefusal', () => {
	it('two releases → crew update on the older one', () => {
		expect(describeVersionRefusal('5.7.1', '5.8.0')).toBe(
			'This machine runs crew 5.7.1 and the main 5.8.0: run crew update on the older one, then crew server remote there.',
		);
	});

	it('a dev build on this machine → the same hint', () => {
		expect(describeVersionRefusal('dev-abc1234', '5.8.0')).toContain('run crew server dev push');
	});

	it('a dev build on either side → a dev push, or crew update back to the release', () => {
		expect(describeVersionRefusal('5.7.1', 'dev-abc1234')).toBe(
			'This machine runs crew 5.7.1 and the main dev-abc1234: run crew server dev push from the checkout you want on every machine, or crew update on each to go back to the release.',
		);
	});
});

describe('what crew has here', () => {
	it('each listing it answered is passed on, a failed one never', async () => {
		const heard: string[][] = [];
		let isDown = false;
		const { host } = createHost({
			listWorktrees: async () => {
				if (isDown) {
					throw new Error('crew timed out');
				}

				return [worktree('store/main')];
			},
			onListed: (listed) => heard.push(listed.map((each) => each.ref)),
		});

		await host.refreshWorktrees();
		isDown = true;
		await host.refreshWorktrees();
		expect(heard).toEqual([['store/main']]);
	});
});
