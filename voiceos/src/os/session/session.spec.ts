import { describe, expect, it } from 'bun:test';
import {
	type ActionSpec,
	type Args,
	type Manifest,
	MAX_DICTATION_CHARS,
	type PaneResult,
} from '../../shared/os-protocol.js';
import { centreOf } from '../rules/workspace-rules.js';
import { BrowserLink } from './browser-link.js';
import { SPOKEN } from './outcome.js';
import { TURN_DEADLINE_MS } from './pane-loader.js';
import { type Clock, SYSTEM_CLOCK } from '../clock.js';
import { WorkspaceSession } from './session.js';
import {
	action,
	deferred,
	type FakeTool,
	fakeBrowser,
	fakeClock,
	manifestOf,
	mutation,
	paneResult,
	until,
	view,
} from '../test-support.js';

const disable: ActionSpec = action({
	id: 'disable',
	label: 'Disable Kofi',
	tool: 'update-user',
	placement: 'replace',
	args: { id: 'u_3', status: 'disabled' },
	confirm: 'Disable Kofi? They will be signed out.',
	destructive: true,
});
const disableNow = { ...disable, confirm: undefined } as ActionSpec;
const reset: ActionSpec = action({
	id: 'reset',
	label: 'Send a password reset',
	tool: 'reset-password',
	placement: 'replace',
	args: { id: 'u_3' },
});
const openKofi: ActionSpec = action({
	id: 'open',
	label: 'Open Kofi',
	tool: 'user-profile',
	placement: 'beside',
	args: { id: 'u_3' },
});
const admins: ActionSpec = action({
	id: 'admins',
	label: 'Show me the admins',
	tool: 'users-table',
	args: { role: 'admin' },
});
const overview: ActionSpec = action({
	id: 'overview',
	label: 'Give me an overview',
	tool: 'overview',
});

const MANIFEST = manifestOf(
	{
		'users-table': 'view',
		'user-profile': 'view',
		overview: 'view',
		'update-user': 'mutation',
		'reset-password': 'mutation',
	},
	[admins, overview],
	{ 'user-profile': 'user' },
);

const baseTools = (log: string[] = []): Record<string, FakeTool> => ({
	'users-table': () =>
		view({ title: 'Admins', spokenTitle: 'the admins', actions: [openKofi, reset] }),
	'user-profile': () =>
		view({ title: 'Kofi Mensah', spokenTitle: 'Kofi', size: 'narrow', actions: [disable, reset] }),
	overview: () => view({ title: 'Overview', spokenTitle: 'the overview' }),
	'update-user': (args) => {
		log.push(`update-user ${JSON.stringify(args)}`);

		return mutation({
			status: 'done',
			speech: 'Kofi is disabled.',
			toast: 'Kofi disabled',
			undo: { tool: 'update-user', args: { id: 'u_3', status: 'active', version: 2 } },
		});
	},
	'reset-password': () => mutation({ status: 'done', speech: 'Reset sent.', toast: 'Reset sent' }),
});

const hello = (session: WorkspaceSession, manifest: Manifest = MANIFEST) =>
	session.perform({ type: 'hello', manifest });

interface SetupOptions {
	/** How long a tool run may take, in real time */
	timeoutMs?: number;
	/** The clock the session and its link read; real time when left out */
	clock?: Clock;
}

const setup = async (tools: Record<string, FakeTool> = baseTools(), options: SetupOptions = {}) => {
	const clock = options.clock ?? SYSTEM_CLOCK;
	const session = new WorkspaceSession({
		id: 's1',
		clock,
		link: new BrowserLink({
			clock,
			...(options.timeoutMs ? { timeoutMs: options.timeoutMs } : {}),
		}),
	});
	const browser = fakeBrowser(session, tools);
	await hello(session);

	return { session, browser };
};

const run = (session: WorkspaceSession, spec: ActionSpec, paneId: string | null = null) => {
	const pane = paneId ? centreOf(session.state).find((p) => p.id === paneId) : undefined;

	return session.perform({
		type: 'execute',
		action: spec,
		paneId,
		resultId: pane?.resultId ?? null,
		args: spec.args,
		turnId: 't',
		source: 'typed',
	});
};

const click = (session: WorkspaceSession, paneId: string, actionId: string, args?: Args) =>
	session.perform({
		type: 'click',
		paneId,
		resultId: centreOf(session.state).find((p) => p.id === paneId)?.resultId ?? '',
		actionId,
		...(args ? { args } : {}),
		turnId: 't',
	});

const answer = (
	session: WorkspaceSession,
	reply: 'yes' | 'no' = 'yes',
	pendingId = session.state.pending?.id ?? '',
) => session.perform({ type: 'confirm', answer: reply, pendingId, turnId: 't', source: 'typed' });

const undo = (session: WorkspaceSession, historyDepth?: number) =>
	session.perform({ type: 'undo', turnId: 't', historyDepth });

/** Admins in the centre with Kofi open beside it. */
const withKofi = async (tools?: Record<string, FakeTool>, options?: SetupOptions) => {
	const ctx = await setup(tools, options);
	await run(ctx.session, admins);
	const table = centreOf(ctx.session.state)[0]?.id ?? '';
	await run(ctx.session, openKofi, table);
	const kofi = centreOf(ctx.session.state)[1]?.id ?? '';

	return { ...ctx, table, kofi };
};

describe('WorkspaceSession: views', () => {
	it('a root tool → a new centre group, pushed with the result ids to retain', async () => {
		const { session, browser } = await setup();

		const outcome = await run(session, admins);

		expect(outcome).toEqual({ status: 'done', speech: 'Here.' });
		expect(browser.lastView()?.groups[0]?.panes[0]).toMatchObject({
			tool: 'users-table',
			title: 'Admins',
		});
		expect(browser.states().at(-1)?.retain).toEqual(centreOf(session.state).map((p) => p.resultId));
	});

	it('the same root asked for again from orbit → focused and refreshed, not opened twice', async () => {
		const { session } = await setup();
		await run(session, admins);
		await run(session, overview);

		await run(session, admins);

		expect(session.state.groups.map((g) => g.panes[0]?.result.title)).toEqual([
			'Admins',
			'Overview',
		]);
	});

	it('a mutation that opens a view already in orbit → that card comes forward, not a second one', async () => {
		const leave = action({
			id: 'leave',
			label: 'Close it',
			tool: 'reset-password',
			placement: 'replace',
		});
		const { session } = await setup({
			...baseTools(),
			overview: () => view({ title: 'Overview', actions: [leave] }),
			'reset-password': () =>
				mutation({
					status: 'done',
					speech: 'Closed.',
					open: { tool: 'users-table', args: { role: 'admin' } },
				}),
		});

		await run(session, admins);
		await run(session, overview);
		await click(session, centreOf(session.state)[0]?.id ?? '', 'leave');

		expect(session.state.groups.map((g) => g.panes.map((p) => p.tool))).toEqual([['users-table']]);
		expect(session.state.active).toBe(centreOf(session.state)[0]?.id ?? '');
	});

	it('a search that redirects → the redirect target opens in its place', async () => {
		const tools = {
			...baseTools(),
			'users-table': () => view({ redirect: { tool: 'user-profile', args: { id: 'u_3' } } }),
		};
		const { session } = await setup(tools);

		await run(session, admins);

		expect(centreOf(session.state)[0]).toMatchObject({ tool: 'user-profile', args: { id: 'u_3' } });
	});

	it('a view that fails to load → state unchanged, no history entry', async () => {
		const { session } = await setup({ ...baseTools(), overview: () => ({ error: 'LOAD_FAILED' }) });
		await run(session, admins);
		const before = session.state;
		const historyBefore = session.history.length;

		const outcome = await run(session, overview);

		expect(outcome).toMatchObject({ code: 'LOAD_FAILED' });
		expect(session.state).toEqual(before);
		expect(session.history).toHaveLength(historyBefore);
	});
});

describe('WorkspaceSession: confirmation', () => {
	it('a click on a confirm action → parked as pending, nothing runs', async () => {
		const { session, browser, kofi } = await withKofi();

		const outcome = await click(session, kofi, 'disable');

		expect(outcome).toMatchObject({ status: 'needs_confirmation' });
		expect(browser.calls.some((c) => c.tool === 'update-user')).toBe(false);
		expect(browser.lastView()?.groups[0]?.panes[1]?.confirm).toBe(
			'Disable Kofi? They will be signed out.',
		);
	});

	it('parking a confirmation → its pane becomes active, so its Yes/Cancel bar is on screen', async () => {
		const { session, table, kofi } = await withKofi();
		await run(session, reset, table);
		const before = session.state.active;

		await run(session, disable, kofi);

		expect(before).toBe(table);
		expect(session.state.active).toBe(kofi);
	});

	it('yes → the parked action runs once; the toast offers undo', async () => {
		const log: string[] = [];
		const { session, browser, kofi } = await withKofi(baseTools(log));
		await run(session, disable, kofi);

		const outcome = await answer(session);

		expect(outcome).toMatchObject({ status: 'done', speech: 'Kofi is disabled.' });
		expect(log).toEqual(['update-user {"id":"u_3","status":"disabled"}']);
		expect(browser.toasts().at(-1)).toMatchObject({ text: 'Kofi disabled', undoable: true });
	});

	it('another action while a confirmation waits → the pending one is dropped and said so; a later yes finds nothing', async () => {
		const log: string[] = [];
		const { session, kofi } = await withKofi(baseTools(log));
		await run(session, disable, kofi);

		const outcome = await run(session, overview);
		const yes = await answer(session);

		expect(outcome.speech).toStartWith("Okay, I won't disable Kofi.");
		expect(yes).toMatchObject({ code: 'NOTHING_PENDING' });
		expect(log).toEqual([]);
	});

	it('a yes for a confirmation that was replaced → STALE_CONFIRM; neither action runs', async () => {
		const log: string[] = [];
		const { session, kofi } = await withKofi(baseTools(log));
		await run(session, disable, kofi);
		const first = session.state.pending?.id ?? '';
		await run(session, { ...reset, confirm: 'Send a reset?' } as ActionSpec, kofi);

		const outcome = await answer(session, 'yes', first);

		expect(outcome).toMatchObject({ code: 'STALE_CONFIRM' });
		expect(log).toEqual([]);
		expect(session.state.pending?.action.id).toBe('reset');
	});
});

describe('WorkspaceSession: clicks', () => {
	it('a click on a stale result → STALE_ACTION, nothing runs', async () => {
		const { session, kofi } = await withKofi();

		const outcome = await session.perform({
			type: 'click',
			paneId: kofi,
			resultId: 'r-old',
			actionId: 'disable',
			turnId: 't',
		});

		expect(outcome).toMatchObject({ code: 'STALE_ACTION' });
		expect(session.state.pending).toBeNull();
	});

	it('a click on any card, its own replaced or reloaded since → runs on the one there; the same on its own card does not', async () => {
		const openAny = action({
			id: 'open_any',
			label: 'Open a user',
			tool: 'user-profile',
			placement: 'new',
			params: { id: { type: 'text' } },
		});
		const list = view({ title: 'Admins', spokenTitle: 'the admins', actions: [openAny, reset] });
		const { session, kofi } = await withKofi({
			...baseTools(),
			'users-table': () => list,
			'user-profile': (args) =>
				view({ title: `User ${args.id}`, spokenTitle: 'a user', actions: [openAny] }),
		});
		const main = centreOf(session.state)[0]!;
		const from = { paneId: main.id, resultId: main.resultId, turnId: 't', isOnAnyCard: true };
		const open = (id: string, resultId = from.resultId) =>
			session.perform({ ...from, type: 'click', actionId: 'open_any', args: { id }, resultId });

		expect(kofi).toBeDefined();
		// Two rows clicked one right after the other, both from the card on screen then.
		await Promise.all([open('u_4'), open('u_5')]);
		expect(centreOf(session.state)[0]?.args).toEqual({ id: 'u_5' });
		expect(await open('u_6', 'r-old')).toMatchObject({ status: 'done' });
		expect(centreOf(session.state)[0]?.args).toEqual({ id: 'u_6' });

		// One the card there now lacks, and one clicked on a card that is gone.
		expect(await session.perform({ ...from, type: 'click', actionId: 'reset' })).toMatchObject({
			code: 'STALE_ACTION',
		});
		expect(
			await session.perform({
				...from,
				isOnAnyCard: false,
				type: 'click',
				actionId: 'open_any',
				args: { id: 'u_7' },
			}),
		).toMatchObject({ code: 'STALE_ACTION' });
		expect(centreOf(session.state)[0]?.args).toEqual({ id: 'u_6' });
	});

	it('a change that keeps the screen → no card is read again: a click made before it landed still runs', async () => {
		const tools = baseTools();
		const { session, kofi } = await withKofi({
			...tools,
			'reset-password': () =>
				mutation({ status: 'done', speech: 'Reset sent.', keepsScreen: true }),
		});
		const resultOf = () => centreOf(session.state).find((p) => p.id === kofi)?.resultId ?? '';
		const from = { type: 'click', paneId: kofi, resultId: resultOf(), turnId: 't' } as const;

		await session.perform({ ...from, actionId: 'reset' });
		expect(resultOf()).toBe(from.resultId);
		expect(await session.perform({ ...from, actionId: 'reset' })).toMatchObject({ status: 'done' });
	});

	it('a click with args the action does not declare, or values that do not fit → dropped', async () => {
		const log: string[] = [];
		const role = action({
			id: 'role',
			label: 'Change role',
			tool: 'update-user',
			placement: 'replace',
			args: { id: 'u_3' },
			params: { role: { type: 'enum', options: ['admin', 'viewer'] } },
		});
		const tools = {
			...baseTools(log),
			'user-profile': () => view({ title: 'Kofi Mensah', actions: [role] }),
		};
		const { session, kofi } = await withKofi(tools);

		await click(session, kofi, 'role', { role: 'owner', constructor: 'x', status: 'disabled' });

		expect(log).toEqual(['update-user {"id":"u_3"}']);
	});
});

describe('WorkspaceSession: mutations', () => {
	it('a mutation with no undo → irreversible: undo refuses and does not step past it', async () => {
		const { session, kofi } = await withKofi();
		await run(session, reset, kofi);

		const outcome = await undo(session);

		expect(outcome).toMatchObject({ status: 'refused', code: 'IRREVERSIBLE' });
		expect(centreOf(session.state)).toHaveLength(2);
	});

	it('a mutation times out → UNKNOWN_RESULT, the source pane refreshes, no undo entry', async () => {
		const tools = { ...baseTools(), 'update-user': () => 'hang' as const };
		const { session, browser, kofi } = await withKofi(tools, { timeoutMs: 30 });
		const historyLength = session.history.length;
		const kofiLoads = browser.calls.filter((c) => c.tool === 'user-profile').length;

		const outcome = await run(session, disableNow, kofi);

		expect(outcome).toMatchObject({ code: 'UNKNOWN_RESULT' });
		expect(session.history).toHaveLength(historyLength);
		expect(browser.calls.filter((c) => c.tool === 'user-profile').length).toBe(kofiLoads + 1);
	});

	it('the browser disconnects mid-mutation → UNKNOWN_RESULT, no history entry', async () => {
		const tools = { ...baseTools(), 'update-user': () => 'hang' as const };
		const { session, browser, kofi } = await withKofi(tools);
		const historyLength = session.history.length;

		const pending = run(session, disableNow, kofi);
		await until(() => browser.calls.some((c) => c.tool === 'update-user'));
		session.link.disconnect();
		const outcome = await pending;

		expect(outcome).toMatchObject({ code: 'UNKNOWN_RESULT' });
		expect(session.history).toHaveLength(historyLength);
	});

	it('the mutation lands but a refresh fails → still done and recorded; the failed pane is marked stale', async () => {
		let profileLoads = 0;
		const tools = {
			...baseTools(),
			'user-profile': () =>
				++profileLoads > 1
					? { error: 'LOAD_FAILED' as const }
					: view({ title: 'Kofi Mensah', actions: [disable] }),
		};
		const { session, kofi } = await withKofi(tools);

		const outcome = await run(session, disableNow, kofi);

		expect(outcome.status).toBe('done');
		expect(outcome.speech).toContain("couldn't refresh");
		expect(centreOf(session.state)[1]?.stale).toBe(true);
		expect(session.history.at(-1)?.undo).not.toBeNull();
	});

	it('a mutation from a pane → that pane becomes active', async () => {
		const { session, table, kofi } = await withKofi();
		await run(session, reset, table);
		const before = session.state.active;

		await run(session, disableNow, kofi);

		expect(before).toBe(table);
		expect(session.state.active).toBe(kofi);
	});
});

describe('WorkspaceSession: undo', () => {
	it('undo after a mutation → the declared undo runs first, then the layout restores and every pane re-runs', async () => {
		const log: string[] = [];
		const { session, browser, kofi } = await withKofi(baseTools(log));
		await run(session, disable, kofi);
		await answer(session);
		const callsBefore = browser.calls.length;

		const outcome = await undo(session);
		const after = browser.calls.slice(callsBefore).map((c) => c.tool);

		expect(outcome).toEqual({ status: 'done', speech: 'Undone.' });
		expect(after[0]).toBe('update-user');
		expect(log.at(-1)).toBe('update-user {"id":"u_3","status":"active","version":2}');
		expect(after.slice(1).sort()).toEqual(['user-profile', 'users-table']);
	});

	it('a page opened in a new tab since → nothing of its own to undo: the step before is undone', async () => {
		const log: string[] = [];
		const { session, kofi } = await withKofi({
			...baseTools(log),
			'reset-password': () =>
				mutation({ status: 'done', isStepless: true, speech: 'Opened web in a new tab.' }),
		});
		await run(session, disableNow, kofi);
		await run(session, reset, kofi);

		expect(await undo(session)).toEqual({ status: 'done', speech: 'Undone.' });
		expect(log.at(-1)).toBe('update-user {"id":"u_3","status":"active","version":2}');
	});

	it('the undo mutation is refused → UNDO_FAILED, layout kept, and the step is no longer offered: no endless retry', async () => {
		let calls = 0;
		const tools = {
			...baseTools(),
			'update-user': () =>
				++calls === 1
					? (baseTools()['update-user']?.({}) ?? { error: 'LOAD_FAILED' as const })
					: mutation({ status: 'conflict', speech: 'Changed since.' }),
		};
		const { session, kofi } = await withKofi(tools as Record<string, FakeTool>);
		await run(session, disable, kofi);
		await answer(session);
		const layout = centreOf(session.state).map((p) => p.id);
		const historyLength = session.history.length;

		const outcome = await undo(session);
		const again = await undo(session);

		expect(outcome).toMatchObject({ code: 'UNDO_FAILED' });
		expect(centreOf(session.state).map((p) => p.id)).toEqual(layout);
		expect(session.history).toHaveLength(historyLength);
		expect(again).toMatchObject({ code: 'IRREVERSIBLE' });
		expect(calls).toBe(2);
	});

	it('the undo mutation times out → UNKNOWN_RESULT, panes refreshed, and a second undo does not send it again', async () => {
		let calls = 0;
		const tools = {
			...baseTools(),
			'update-user': () =>
				++calls === 1 ? (baseTools()['update-user']?.({}) ?? ('hang' as const)) : ('hang' as const),
		};
		const { session, kofi } = await withKofi(tools as Record<string, FakeTool>, { timeoutMs: 30 });
		await run(session, disableNow, kofi);

		const first = await undo(session);
		const second = await undo(session);

		expect(first).toMatchObject({ code: 'UNKNOWN_RESULT' });
		expect(second).toMatchObject({ code: 'IRREVERSIBLE' });
		expect(calls).toBe(2);
	});

	it('the undo tool errors (a 5xx) → UNDO_FAILED, but the step stays undoable for a retry', async () => {
		let calls = 0;
		const tools = {
			...baseTools(),
			'update-user': () =>
				++calls === 1
					? (baseTools()['update-user']?.({}) ?? ('hang' as const))
					: calls === 2
						? { error: 'LOAD_FAILED' as const }
						: mutation({ status: 'done', speech: 'Back.' }),
		};
		const { session, kofi } = await withKofi(tools as Record<string, FakeTool>);
		await run(session, disableNow, kofi);

		const first = await undo(session);
		const retry = await undo(session);

		expect(first).toMatchObject({ code: 'UNDO_FAILED' });
		expect(retry).toMatchObject({ status: 'done', speech: 'Undone.' });
	});

	it('the undo tool is unknown to the browser → irreversible, not offered again', async () => {
		const tools = {
			...baseTools(),
			'update-user': (args: Record<string, unknown>) =>
				args.status === 'active'
					? { error: 'UNKNOWN_TOOL' as const }
					: (baseTools()['update-user']?.({}) ?? ('hang' as const)),
		};
		const { session, kofi } = await withKofi(tools as Record<string, FakeTool>);
		await run(session, disableNow, kofi);

		const first = await undo(session);
		const again = await undo(session);

		expect(first).toMatchObject({ code: 'UNDO_FAILED' });
		expect(again).toMatchObject({ code: 'IRREVERSIBLE' });
	});

	it("a toast's undo after a newer step → STALE_UNDO, the newer step stays", async () => {
		const { session, kofi } = await withKofi();
		await run(session, disableNow, kofi);
		const toastDepth = session.view().historyDepth;
		await run(session, overview);

		const outcome = await undo(session, toastDepth);

		expect(outcome).toMatchObject({ code: 'STALE_UNDO' });
		expect(session.state.groups[0]?.panes[0]?.tool).toBe('overview');
	});
});

describe('WorkspaceSession: connection', () => {
	it('a manifest without a tool → its panes and the pending confirmation on them are dropped; the rest stays active', async () => {
		const { session, table, kofi } = await withKofi();
		await run(session, disable, kofi);

		await hello(session, manifestOf({ 'users-table': 'view' }, [admins]));

		expect(centreOf(session.state).map((p) => p.tool)).toEqual(['users-table']);
		expect(session.state.pending).toBeNull();
		expect(session.state.active).toBe(table);
	});

	it('a new manifest without an undo tool → that step becomes irreversible; undo refuses rather than skip it', async () => {
		const { session, kofi } = await withKofi();
		await run(session, disableNow, kofi);

		await hello(session, manifestOf({ 'users-table': 'view', 'user-profile': 'view' }, [admins]));
		const outcome = await undo(session);

		expect(outcome).toMatchObject({ code: 'IRREVERSIBLE' });
	});
});

describe('WorkspaceSession: back and close everything', () => {
	it('go back with a group in orbit → that group; again → the other one, like switching back', async () => {
		const { session } = await withKofi();
		await run(session, overview);

		const first = await session.perform({ type: 'back', turnId: 't' });
		const second = await session.perform({ type: 'back', turnId: 't' });

		expect(first.speech).toBe('Back to the admins.');
		expect(second.speech).toBe('Back to the overview.');
	});

	it('go back with no orbit → closes the side pane, back to the main pane; with nothing else → said plainly', async () => {
		const { session } = await withKofi();

		const toMain = await session.perform({ type: 'back', turnId: 't' });
		const nowhere = await session.perform({ type: 'back', turnId: 't' });

		expect(toMain).toMatchObject({ status: 'done', isShown: true });
		expect(centreOf(session.state).map((p) => p.tool)).toEqual(['users-table']);
		expect(nowhere).toMatchObject({ code: 'NOTHING_TO_GO_BACK' });
	});

	it('close everything → an empty workspace; undo → every group back', async () => {
		const { session } = await withKofi();
		await run(session, overview);
		const before = session.state.groups.map((g) => g.id);

		await session.perform({ type: 'close_all', turnId: 't' });
		const emptied = session.state.groups.length;
		await undo(session);

		expect(emptied).toBe(0);
		expect(session.state.groups.map((g) => g.id)).toEqual(before);
	});
});

describe('WorkspaceSession: a dropped confirmation is said out loud', () => {
	it('focusing another group while a confirmation waits → dropped, and said so', async () => {
		const { session, kofi } = await withKofi();
		await run(session, overview);
		const adminsGroup = session.state.groups[1]?.id ?? '';
		await session.perform({ type: 'focus', groupId: adminsGroup, turnId: 't' });
		await run(session, disable, centreOf(session.state)[1]?.id ?? kofi);

		const outcome = await session.perform({
			type: 'focus',
			groupId: session.state.groups[1]?.id ?? '',
			turnId: 't',
		});

		expect(outcome).toEqual({
			status: 'done',
			speech: "Okay, I won't disable Kofi. Back to the overview.",
		});
		expect(session.state.pending).toBeNull();
	});

	it('going back from the side pane that asks → dropped, and said so', async () => {
		const { session, kofi } = await withKofi();
		await run(session, disable, kofi);

		const outcome = await session.perform({ type: 'back', turnId: 't' });

		expect(outcome).toEqual({
			status: 'done',
			speech: "Okay, I won't disable Kofi. Back to the admins.",
		});
	});

	it('closing the pane that asks → dropped, and said so', async () => {
		const { session, kofi } = await withKofi();
		await run(session, disable, kofi);

		const outcome = await session.perform({ type: 'close', paneId: kofi, turnId: 't' });

		expect(outcome.speech).toBe("Okay, I won't disable Kofi. Back to the admins.");
		expect(session.state.pending).toBeNull();
	});

	it("closing the group's main pane while its side pane asks → dropped with it, and said so", async () => {
		const { session, table, kofi } = await withKofi();
		await run(session, disable, kofi);

		const outcome = await session.perform({ type: 'close', paneId: table, turnId: 't' });

		expect(outcome.speech).toStartWith("Okay, I won't disable Kofi.");
		expect(session.state.pending).toBeNull();
	});

	it('closing another pane while a root action asks → the question stays', async () => {
		const { session, kofi } = await withKofi();
		await run(session, { ...overview, confirm: 'Open the overview?' } as ActionSpec);

		const outcome = await session.perform({ type: 'close', paneId: kofi, turnId: 't' });

		expect(outcome.speech).toBe('Back to the admins.');
		expect(session.state.pending?.action.id).toBe('overview');
	});

	it('undo while a confirmation waits → dropped, and said so', async () => {
		const { session, kofi } = await withKofi();
		await run(session, disable, kofi);

		const outcome = await undo(session);

		expect(outcome).toEqual({ status: 'done', speech: "Okay, I won't disable Kofi. Undone." });
	});
});

describe('WorkspaceSession: confirmation answers', () => {
	it('no → "Okay, nothing changed.", nothing runs, nothing pending', async () => {
		const log: string[] = [];
		const { session, kofi } = await withKofi(baseTools(log));
		await run(session, disable, kofi);

		const outcome = await answer(session, 'no');

		expect(outcome).toEqual({ status: 'done', speech: 'Okay, nothing changed.' });
		expect(log).toEqual([]);
		expect(session.state.pending).toBeNull();
	});

	it('the asking pane reloaded since (a reconnect) → the yes finds nothing pending; nothing runs', async () => {
		const log: string[] = [];
		const { session, kofi } = await withKofi(baseTools(log));
		await run(session, disable, kofi);
		const pendingId = session.state.pending?.id ?? '';

		await hello(session);
		const outcome = await answer(session, 'yes', pendingId);

		expect(outcome).toMatchObject({ status: 'refused', code: 'NOTHING_PENDING' });
		expect(log).toEqual([]);
	});
});

describe('WorkspaceSession: writes the voice model asked for', () => {
	const modelRequest = (session: WorkspaceSession, spec: ActionSpec, paneId: string) =>
		session.perform({
			type: 'execute',
			action: spec,
			paneId,
			resultId: centreOf(session.state).find((p) => p.id === paneId)?.resultId ?? null,
			args: spec.args,
			turnId: 't',
			source: 'model_request',
		});

	it('a mutation with no confirm of its own → asks first, nothing runs', async () => {
		const log: string[] = [];
		const { session, kofi } = await withKofi(baseTools(log));

		const outcome = await modelRequest(session, disableNow, kofi);

		expect(outcome).toEqual({
			status: 'needs_confirmation',
			ask: 'Disable Kofi?',
			speech: 'Disable Kofi?',
		});
		expect(log).toEqual([]);
	});

	it('then a yes → it runs once', async () => {
		const log: string[] = [];
		const { session, kofi } = await withKofi(baseTools(log));
		await modelRequest(session, disableNow, kofi);

		const outcome = await answer(session);

		expect(outcome.status).toBe('done');
		expect(log).toEqual(['update-user {"id":"u_3","status":"disabled"}']);
	});

	it('a view → opens without asking', async () => {
		const { session, table } = await withKofi();

		const outcome = await modelRequest(session, openKofi, table);

		expect(outcome.status).toBe('done');
	});
});

describe('WorkspaceSession: a save the API refused as invalid', () => {
	const save = action({ id: 'save', label: 'Save', tool: 'update-user', args: { id: 'u_3' } });
	const profile = () =>
		view({ title: 'Kofi Mensah', spokenTitle: 'Kofi', size: 'narrow', actions: [save] });

	it('invalid → the form pane shows each field problem; the next good save clears them', async () => {
		let invalid = true;
		const { session, browser, kofi } = await withKofi({
			...baseTools(),
			'user-profile': profile,
			'update-user': () =>
				invalid
					? mutation({ status: 'invalid', speech: 'Email is taken.', errors: { email: 'Taken' } })
					: mutation({ status: 'done', speech: 'Saved.' }),
		});

		const refusedSave = await click(session, kofi, 'save');
		const shown = browser.lastView()?.groups[0]?.panes.find((p) => p.id === kofi)?.errors;
		invalid = false;
		await click(session, kofi, 'save');
		const after = browser.lastView()?.groups[0]?.panes.find((p) => p.id === kofi)?.errors;

		expect(refusedSave).toMatchObject({ status: 'refused', code: 'INVALID' });
		expect(shown).toEqual({ email: 'Taken' });
		expect(after).toBeUndefined();
	});

	it('invalid, then the pane reloads → the errors are gone with the old result', async () => {
		const { session, browser, kofi } = await withKofi({
			...baseTools(),
			'user-profile': profile,
			'update-user': () =>
				mutation({ status: 'invalid', speech: 'Email is taken.', errors: { email: 'Taken' } }),
			'reset-password': () => mutation({ status: 'done', speech: 'Reset sent.' }),
		});
		await click(session, kofi, 'save');

		// Any other write refreshes every centre pane, the form included
		await run(session, { ...reset, confirm: undefined } as ActionSpec);

		expect(browser.lastView()?.groups[0]?.panes.find((p) => p.id === kofi)?.errors).toBeUndefined();
	});
});

describe('WorkspaceSession: a tool of the wrong kind', () => {
	it('a mutation whose tool answers with a view → WRONG_KIND, and the screen is pushed like any refusal', async () => {
		const tools = { ...baseTools(), 'update-user': () => view({ title: 'Not a write' }) };
		const { session, browser, kofi } = await withKofi(tools);
		const pushes = browser.states().length;

		const outcome = await run(session, disableNow, kofi);

		expect(outcome).toMatchObject({ status: 'refused', code: 'WRONG_KIND' });
		expect(browser.states().length).toBe(pushes + 1);
	});
});

describe('WorkspaceSession: turn deadlines on one clock', () => {
	it('a write that timed out after the turn ran out of time → its recovery refresh still runs, on a budget of its own', async () => {
		const clock = fakeClock();
		const tools = {
			...baseTools(),
			'update-user': () => {
				clock.advance(TURN_DEADLINE_MS + 1);

				return 'hang' as const;
			},
		};
		const { session, browser, kofi } = await withKofi(tools, { clock, timeoutMs: 30 });
		const kofiLoads = browser.calls.filter((c) => c.tool === 'user-profile').length;

		const outcome = await run(session, disableNow, kofi);

		expect(outcome).toMatchObject({ code: 'UNKNOWN_RESULT' });
		expect(browser.calls.filter((c) => c.tool === 'user-profile').length).toBe(kofiLoads + 1);
		expect(centreOf(session.state)[1]?.stale).toBe(false);
	});

	it('an undo after its turn ran out of time → DEADLINE_PASSED, nothing sent, and the step stays for a retry', async () => {
		const clock = fakeClock();
		const log: string[] = [];
		const { session, kofi } = await withKofi(baseTools(log), { clock });
		await run(session, disableNow, kofi);
		clock.advance(TURN_DEADLINE_MS + 1);

		const late = await undo(session);
		const retry = await session.perform({ type: 'undo', turnId: 't2' });

		expect(late).toMatchObject({ code: 'UNDO_FAILED' });
		expect(retry).toMatchObject({ status: 'done', speech: 'Undone.' });
		expect(log).toEqual([
			'update-user {"id":"u_3","status":"disabled"}',
			'update-user {"id":"u_3","status":"active","version":2}',
		]);
	});
});

describe("WorkspaceSession: a click on an action that takes the person's own words", () => {
	const note = action({
		id: 'note',
		label: 'Add a note',
		tool: 'reset-password',
		placement: 'replace',
		args: { id: 'u_3' },
		params: { text: { type: 'text', verbatim: true } },
	});
	const withNote = (log: string[]) =>
		withKofi({
			...baseTools(log),
			'user-profile': () => view({ title: 'Kofi Mensah', actions: [note] }),
			'reset-password': (args) => {
				log.push(JSON.stringify(args));

				return mutation({ status: 'done', speech: 'Noted.' });
			},
		});

	it('no words passed → asks for them, nothing runs', async () => {
		const log: string[] = [];
		const { session, kofi } = await withNote(log);

		const outcome = await click(session, kofi, 'note');

		expect(outcome).toMatchObject({ status: 'ask', speech: 'What should it say?' });
		expect(log).toEqual([]);
	});

	it('the pane passes the words (its own text box) → runs with exactly those', async () => {
		const log: string[] = [];
		const { session, kofi } = await withNote(log);

		const outcome = await click(session, kofi, 'note', { text: 'Call back on monday' });

		expect(outcome.status).toBe('done');
		expect(log).toEqual(['{"id":"u_3","text":"Call back on monday"}']);
	});
});

describe('WorkspaceSession: dictation', () => {
	const message = action({
		id: 'message',
		label: 'Write Kofi a message',
		tool: 'reset-password',
		placement: 'replace',
		args: { id: 'u_3' },
		params: { text: { type: 'text', verbatim: true, dictate: true } },
	});
	const withMessage = (log: string[] = [], invalid = false) =>
		withKofi({
			...baseTools(log),
			'user-profile': () => view({ title: 'Kofi Mensah', actions: [message] }),
			'reset-password': (args) => {
				log.push(JSON.stringify(args));

				return mutation(
					invalid
						? { status: 'invalid', speech: 'Too long.', errors: {} }
						: { status: 'done', speech: 'Sent.' },
				);
			},
		});
	const say = (session: WorkspaceSession, text: string) =>
		session.perform({ type: 'dictate', text, turnId: 't', source: 'transcript' });

	const dictating = async (log: string[] = [], invalid = false) => {
		const ctx = await withMessage(log, invalid);
		await click(ctx.session, ctx.kofi, 'message');

		return ctx;
	};

	it('a click on a dictated action → its field opens, nothing runs, nobody is asked', async () => {
		const log: string[] = [];
		const { session, browser, kofi } = await withMessage(log);

		const outcome = await click(session, kofi, 'message');

		expect(outcome).toEqual({ status: 'done', speech: '' });
		expect(log).toEqual([]);
		expect(session.isDictating).toBe(true);
		expect(browser.lastView()?.capture).toEqual({
			paneId: kofi,
			actionId: 'message',
			field: 'text',
			label: 'Write Kofi a message',
			text: '',
			words: { start: 'input', send: 'send', cancel: 'cancel' },
		});
		expect(browser.lastView()?.active).toBe(kofi);
	});

	it('picked by a request that carried words → starts with them and says to go on', async () => {
		const { session, browser, kofi } = await withMessage();
		const pane = centreOf(session.state).find((p) => p.id === kofi);

		const outcome = await session.perform({
			type: 'execute',
			action: message,
			paneId: kofi,
			resultId: pane?.resultId ?? null,
			args: message.args,
			turnId: 't',
			source: 'transcript',
			dictated: 'the build is green',
		});

		expect(outcome).toEqual({ status: 'done', speech: 'Go ahead.' });
		expect(browser.lastView()?.capture?.text).toBe('the build is green');
	});

	it('every utterance is a piece of the text, and nothing is said back', async () => {
		const log: string[] = [];
		const { session, browser } = await dictating(log);

		const first = await say(session, 'The build is green.');
		const second = await say(session, 'Send me the logs when you can.');

		expect([first, second]).toEqual([
			{ status: 'captured', speech: '' },
			{ status: 'captured', speech: '' },
		]);
		expect(browser.lastView()?.capture?.text).toBe(
			'The build is green. Send me the logs when you can.',
		);
		expect(log).toEqual([]);
	});

	it('"send" alone → the action runs with the whole text, and the dictation is over', async () => {
		const log: string[] = [];
		const { session, browser } = await dictating(log);
		await say(session, 'The build is green.');
		await say(session, 'Ship it.');

		const outcome = await say(session, 'Send.');

		expect(outcome).toMatchObject({ status: 'done', speech: 'Sent.' });
		expect(log).toEqual(['{"id":"u_3","text":"The build is green. Ship it."}']);
		expect(session.isDictating).toBe(false);
		expect(browser.lastView()?.capture).toBeNull();
	});

	it('"undo that" → takes back the last utterance only', async () => {
		const { session, browser } = await dictating();
		await say(session, 'The build is green.');
		await say(session, 'No wait, it is red.');

		await say(session, 'undo that');

		expect(browser.lastView()?.capture?.text).toBe('The build is green.');
	});

	it('words past what a dictation holds → left out, and the page says so', async () => {
		const { session, browser } = await dictating();
		await say(session, 'x'.repeat(MAX_DICTATION_CHARS));

		await say(session, 'and more');

		expect(session.view().capture?.text).toHaveLength(MAX_DICTATION_CHARS);
		expect(JSON.stringify(browser.sent)).toContain(SPOKEN.dictationFull);
	});

	it('"cancel" → the text is dropped and nothing runs', async () => {
		const log: string[] = [];
		const { session, browser } = await dictating(log);
		await say(session, 'The build is green.');

		const outcome = await say(session, 'Cancel');

		expect(outcome).toEqual({ status: 'done', speech: 'Cancelled.' });
		expect(log).toEqual([]);
		expect(browser.lastView()?.capture).toBeNull();
	});

	it('"send" with nothing dictated → says so and keeps listening', async () => {
		const log: string[] = [];
		const { session } = await dictating(log);

		const outcome = await say(session, 'send');

		expect(outcome).toEqual({ status: 'done', speech: 'There is nothing to send yet.' });
		expect(log).toEqual([]);
		expect(session.isDictating).toBe(true);
	});

	it('a send the action refuses → the text stays in the field for another try', async () => {
		const { session, browser } = await dictating([], true);
		await say(session, 'The build is green.');

		const outcome = await say(session, 'send');

		expect(outcome.status).toBe('refused');
		expect(browser.lastView()?.capture?.text).toBe('The build is green.');
	});

	it('the text box edited by hand → replaces the text; speech continues after it', async () => {
		const log: string[] = [];
		const { session } = await dictating(log);
		await say(session, 'The bild is green.');

		await session.perform({
			type: 'dictation',
			op: 'set',
			text: 'The build is green.',
			turnId: null,
		});
		await say(session, 'Ship it.');
		await session.perform({ type: 'dictation', op: 'send', turnId: 't' });

		expect(log).toEqual(['{"id":"u_3","text":"The build is green. Ship it."}']);
	});

	it('another pane becomes the active one → the dictation ends and a toast says the text is gone', async () => {
		const { session, browser, table } = await dictating();
		await say(session, 'The build is green.');

		await run(session, reset, table);

		expect(session.isDictating).toBe(false);
		expect(browser.lastView()?.capture).toBeNull();
		expect(browser.toasts().at(-1)).toMatchObject({
			text: 'Dictation ended: the pane it was for changed.',
		});
	});

	it('its pane is closed → the dictation ends; words said after go nowhere', async () => {
		const log: string[] = [];
		const { session, kofi } = await dictating(log);

		await session.perform({ type: 'close', paneId: kofi, turnId: 't' });
		const outcome = await say(session, 'The build is green.');

		expect(session.isDictating).toBe(false);
		expect(outcome).toEqual({ status: 'captured', speech: '' });
		expect(log).toEqual([]);
	});
});

describe('WorkspaceSession: a pane reports its own fresh data', () => {
	const report = (
		session: WorkspaceSession,
		paneId: string,
		result: PaneResult,
		resultId?: string,
	) =>
		session.perform({
			type: 'report',
			panes: [
				{
					paneId,
					resultId:
						resultId ?? centreOf(session.state).find((p) => p.id === paneId)?.resultId ?? '',
					result,
				},
			],
		});
	const fresher = paneResult({
		title: 'Kofi Mensah',
		spokenTitle: 'Kofi',
		subtitle: 'Disabled a moment ago',
		size: 'narrow',
		actions: [reset],
	});

	it('a report → that pane reads the new description, same result id, no tool run, nothing to undo', async () => {
		const { session, browser, kofi } = await withKofi();
		const before = centreOf(session.state)[1];
		const calls = browser.calls.length;
		const steps = session.history.length;

		const outcome = await report(session, kofi, fresher);

		const after = centreOf(session.state)[1];
		expect(outcome).toMatchObject({ status: 'done', speech: '' });
		expect(after?.result).toEqual(fresher);
		expect(after?.resultId).toBe(before?.resultId ?? '');
		expect(browser.lastView()?.groups[0]?.panes[1]?.subtitle).toBe('Disabled a moment ago');
		expect(browser.calls).toHaveLength(calls);
		expect(session.history).toHaveLength(steps);
	});

	it('a report → the chips follow its actions; a click on one it removed is refused', async () => {
		const { session, browser, kofi } = await withKofi();

		await report(session, kofi, fresher);
		const outcome = await click(session, kofi, 'disable');

		const chips = browser.lastView()?.suggestions.map((s) => s.key) ?? [];
		expect(chips).toContain(`${kofi}.reset`);
		expect(chips).not.toContain(`${kofi}.disable`);
		expect(outcome).toMatchObject({ code: 'STALE_ACTION' });
	});

	it('one report carrying two panes → both described again, one push', async () => {
		const { session, browser, table, kofi } = await withKofi();
		const states = browser.states().length;
		const idOf = (paneId: string) =>
			centreOf(session.state).find((p) => p.id === paneId)?.resultId ?? '';

		await session.perform({
			type: 'report',
			panes: [
				{ paneId: table, resultId: idOf(table), result: paneResult({ subtitle: '5 admins' }) },
				{ paneId: kofi, resultId: idOf(kofi), result: fresher },
			],
		});

		expect(centreOf(session.state).map((p) => p.result.subtitle)).toEqual([
			'5 admins',
			'Disabled a moment ago',
		]);
		expect(browser.states()).toHaveLength(states + 1);
	});

	it('a report for a result that was replaced, or a pane that is gone → dropped, nothing pushed', async () => {
		const { session, browser, kofi } = await withKofi();
		const states = browser.states().length;

		await report(session, kofi, fresher, 'r-old');
		await report(session, 'p-gone', fresher, 'r-old');

		expect(centreOf(session.state)[1]?.result.subtitle).not.toBe('Disabled a moment ago');
		expect(browser.states()).toHaveLength(states);
	});

	it('a report sent while that pane reloads → the reload wins', async () => {
		const gate = deferred<void>();
		let profileLoads = 0;
		const tools = {
			...baseTools(),
			'user-profile': async () => {
				if (++profileLoads > 1) {
					await gate.promise;
				}

				return view({ title: 'Kofi Mensah', subtitle: `load ${profileLoads}`, actions: [disable] });
			},
		};
		const { session, kofi } = await withKofi(tools);
		const old = centreOf(session.state)[1]?.resultId ?? '';

		const saving = run(session, disableNow, kofi);
		await until(() => profileLoads === 2);
		const reported = report(session, kofi, fresher, old);
		gate.resolve();
		await Promise.all([saving, reported]);

		expect(centreOf(session.state)[1]?.resultId).not.toBe(old);
		expect(centreOf(session.state)[1]?.result.subtitle).toBe('load 2');
	});

	it('a report that still offers what is waiting for a yes → the yes runs it', async () => {
		const log: string[] = [];
		const { session, kofi } = await withKofi(baseTools(log));
		await run(session, disable, kofi);

		await report(session, kofi, { ...fresher, actions: [disable, reset] });
		const outcome = await answer(session);

		expect(outcome.status).toBe('done');
		expect(log).toEqual(['update-user {"id":"u_3","status":"disabled"}']);
	});

	it('a report that no longer offers what is waiting for a yes → the confirmation goes; a yes runs nothing', async () => {
		const log: string[] = [];
		const { session, browser, kofi } = await withKofi(baseTools(log));
		await run(session, disable, kofi);
		const asked = session.state.pending?.id ?? '';

		await report(session, kofi, fresher);
		const outcome = await answer(session, 'yes', asked);

		expect(browser.lastView()?.pendingId).toBeNull();
		expect(outcome).toMatchObject({ code: 'NOTHING_PENDING' });
		expect(log).toEqual([]);
	});

	it('an action voice picked before a report removed it → STALE_ACTION, nothing runs', async () => {
		const log: string[] = [];
		const { session, kofi } = await withKofi(baseTools(log));
		const picked = centreOf(session.state)[1]?.resultId ?? null;

		await report(session, kofi, fresher);
		const outcome = await session.perform({
			type: 'execute',
			action: disableNow,
			paneId: kofi,
			resultId: picked,
			args: disableNow.args,
			turnId: 't',
			source: 'transcript',
		});

		expect(outcome).toMatchObject({ code: 'STALE_ACTION' });
		expect(log).toEqual([]);
	});

	it('a report on a pane that could not refresh → no longer marked stale', async () => {
		let profileLoads = 0;
		const tools = {
			...baseTools(),
			'user-profile': () =>
				++profileLoads > 1
					? { error: 'LOAD_FAILED' as const }
					: view({ title: 'Kofi Mensah', actions: [disable] }),
		};
		const { session, kofi } = await withKofi(tools);
		await run(session, disableNow, kofi);

		await report(session, kofi, fresher);

		expect(centreOf(session.state)[1]?.stale).toBe(false);
	});
});

describe('WorkspaceSession: a dictation whose send asks first', () => {
	const message = action({
		id: 'message',
		label: 'Write Kofi a message',
		tool: 'reset-password',
		placement: 'replace',
		args: { id: 'u_3' },
		params: { text: { type: 'text', verbatim: true, dictate: true } },
	});
	const asking = { ...message, confirm: 'Send the message to Kofi?' };
	const say = (session: WorkspaceSession, text: string) =>
		session.perform({ type: 'dictate', text, turnId: 't', source: 'transcript' });
	const answerWith = (session: WorkspaceSession, answer: 'yes' | 'no') =>
		session.perform({
			type: 'confirm',
			answer,
			pendingId: session.state.pending?.id ?? '',
			turnId: 't',
			source: 'transcript',
		});

	/** One sentence dictated and sent, on a profile offering `actions`: it waits for a yes. */
	const sentAsking = async (actions: ActionSpec[] = [asking]) => {
		const log: string[] = [];
		const answers = { isDown: false };
		const ctx = await withKofi({
			...baseTools(log),
			'user-profile': () => view({ title: 'Kofi Mensah', spokenTitle: 'Kofi', actions }),
			'reset-password': (args) => {
				if (answers.isDown) {
					return { error: 'LOAD_FAILED' };
				}

				log.push(JSON.stringify(args));

				return mutation({ status: 'done', speech: 'Sent.' });
			},
		});

		await click(ctx.session, ctx.kofi, 'message');
		await say(ctx.session, 'The build is green.');
		const outcome = await say(ctx.session, 'send');

		expect(outcome.status).toBe('needs_confirmation');
		expect(ctx.session.isDictating).toBe(false);

		return { ...ctx, log, answers, capture: () => ctx.browser.lastView()?.capture };
	};

	it('a no → the words are back in the field', async () => {
		const { session, log, capture } = await sentAsking();

		const outcome = await answerWith(session, 'no');

		expect(outcome).toEqual({ status: 'done', speech: 'Okay, nothing changed.' });
		expect(capture()?.text).toBe('The build is green.');
		expect(log).toEqual([]);
	});

	it('a yes → sent, and it does not come back', async () => {
		const { session, log, capture } = await sentAsking();

		const outcome = await answerWith(session, 'yes');

		expect(outcome).toMatchObject({ status: 'done', speech: 'Sent.' });
		expect(log).toEqual(['{"id":"u_3","text":"The build is green."}']);
		expect(capture()).toBeNull();
	});

	it('a yes whose run is refused → the words are back', async () => {
		const { session, answers, capture } = await sentAsking();
		answers.isDown = true;

		const outcome = await answerWith(session, 'yes');

		expect(outcome.status).toBe('refused');
		expect(capture()?.text).toBe('The build is green.');
	});

	it('another action drops the question → the words are back, and only that action ran', async () => {
		const { session, kofi, log, capture } = await sentAsking([asking, reset]);

		await run(session, reset, kofi);

		expect(session.state.pending).toBeNull();
		expect(capture()?.text).toBe('The build is green.');
		expect(log).toEqual(['{"id":"u_3"}']);
	});

	it('another question replaces it → the words stay away until that one is answered', async () => {
		const { session, browser, kofi, capture } = await sentAsking([asking, disable]);

		await run(session, disable, kofi);
		const whileAsking = capture();
		await answerWith(session, 'no');

		expect(whileAsking).toBeNull();
		expect(capture()?.text).toBe('The build is green.');
		expect(session.state.active).toBe(kofi);
		expect(browser.toasts()).toEqual([]);
	});
});

describe('WorkspaceSession: a dictation opened over a question', () => {
	it('a click on the dictated action → the question is dropped, and said so', async () => {
		const message = action({
			id: 'message',
			label: 'Write Kofi a message',
			tool: 'reset-password',
			placement: 'replace',
			params: { text: { type: 'text', verbatim: true, dictate: true } },
		});
		const { session, kofi } = await withKofi({
			...baseTools(),
			'user-profile': () => view({ title: 'Kofi Mensah', actions: [message, disable] }),
		});
		await run(session, disable, kofi);

		const outcome = await click(session, kofi, 'message');

		expect(outcome).toEqual({ status: 'done', speech: "Okay, I won't disable Kofi." });
		expect(session.isDictating).toBe(true);
	});
});

describe('WorkspaceSession.foldEarlyStep', () => {
	const undo = (session: WorkspaceSession) => session.perform({ type: 'undo', turnId: 't' });

	it('a guess replaced by the full request → one undo goes back past both', async () => {
		const { session } = await setup();
		const before = session.steps;

		await run(session, admins);
		const after = session.steps;
		await run(session, overview);
		session.foldEarlyStep({ before, after });
		await undo(session);

		expect(centreOf(session.state)).toEqual([]);
		expect(session.hasHistory).toBe(false);
	});

	it('the guess took no step, or the full request took more than one → nothing folds', async () => {
		const { session } = await setup();
		const before = session.steps;

		await run(session, admins);
		session.foldEarlyStep({ before: session.steps, after: session.steps });
		await run(session, overview);
		session.foldEarlyStep({ before, after: before });
		await undo(session);

		expect(centreOf(session.state)).toHaveLength(1);
	});
});

describe('a pane that stands alone', () => {
	it('words from anywhere mean no root while it is the big card; clicks still run them', async () => {
		const { session } = await setup({
			...baseTools(),
			overview: () => view({ title: 'Overview', isAlone: true }),
		});

		await run(session, overview);
		expect(session.spokenRoots()).toEqual([]);
		expect(session.roots()).toEqual([admins, overview]);

		await run(session, admins);
		expect(session.spokenRoots()).toEqual([admins, overview]);
	});

	it('it reports that it no longer does → every root is back, on the same card', async () => {
		const { session } = await setup({
			...baseTools(),
			overview: () => view({ title: 'Overview', isAlone: true }),
		});

		await run(session, overview);
		const [pane] = centreOf(session.state);

		if (!pane) {
			throw new Error('no pane');
		}

		await session.perform({
			type: 'report',
			panes: [
				{ paneId: pane.id, resultId: pane.resultId, result: paneResult({ title: 'Overview' }) },
			],
		});
		expect(session.spokenRoots()).toEqual([admins, overview]);
	});
});
