// A session's lines from crew's store to the voice line, with only the providers and the browser stood in for.
import { describe, expect, it } from 'bun:test';
import type { PendingAsk, WorktreeInfo } from '../shared/protocol.js';
import { Store } from '../state/store.js';
import { startAnnounceFeed } from './announce-feed.js';
import { RETRY_MS } from './announcer.js';
import { createLiveSession } from './live-session.js';
import { SessionRegistry } from './registry.js';
import {
	action,
	fakeBrowser,
	fakeClock,
	fakeJev,
	fakeOmnio,
	fakeSocket,
	manifestOf,
	quietHaiku,
	tick,
	until,
	view,
} from './test-support.js';

const MAIN = 'store-front/main';
const TASK = `${MAIN}#2`;

const worktree: WorktreeInfo = {
	ref: MAIN,
	label: MAIN,
	branch: '',
	cwd: '/w',
	dirs: [],
	isPinned: false,
	tasks: [],
};

const talkingWith = async (ref: string) => {
	const clock = fakeClock();
	const omnio = fakeOmnio();
	const store = new Store(clock.now);
	const worded: string[] = [];
	const registry = new SessionRegistry({
		maxSessions: 3,
		clock,
		create: (id) =>
			createLiveSession(id, {
				jev: fakeJev('none'),
				haiku: quietHaiku,
				readSonioxKey: () => 'key',
				canTalk: () => true,
				transport: omnio.transport,
				clock,
			}),
	});
	const id = registry.open({ phoneId: null, origin: 'http://localhost:4000' }) ?? '';
	const socket = fakeSocket();
	registry.connect(id, socket);
	const live = registry.current(id, socket);

	if (!live) {
		throw new Error('no session opened');
	}

	const browser = fakeBrowser(live.session, { session: () => view(), task: () => view() });
	await live.session.perform({
		type: 'hello',
		manifest: manifestOf({ session: 'view', task: 'view' }),
	});
	await live.session.perform({
		type: 'execute',
		action: action({ id: 'open', tool: ref.includes('#') ? 'task' : 'session', args: { ref } }),
		paneId: null,
		resultId: null,
		args: { ref },
		turnId: 't1',
		source: 'click',
	});
	const started = live.relay.start();
	await until(() => omnio.sockets.length > 0);
	omnio.latest().open();
	await started;

	store.dispatch({ type: 'worktrees', worktrees: [worktree] });
	startAnnounceFeed({
		subscribe: (listener) => store.subscribe(listener),
		initialState: store.state,
		announce: async ({ text }) => {
			worded.push(text);

			return null;
		},
		tab: {
			canAnnounce: () => registry.canAnnounce,
			announce: (news) => registry.announce(news),
			sayLine: (news) => registry.sayLine(news),
		},
		boot: 'b1',
	});

	return {
		store,
		worded,
		toasts: () => browser.sent.filter((m) => m.type === 'announce').length,
		// Omnio says what it was given, and the browser finishes playing it
		settle: async () => {
			await tick();
			clock.advance(20_000);
			await tick();
			clock.advance(RETRY_MS);
			await tick();
		},
		heard: () =>
			omnio.sent
				.filter((m) => m.type === 'event')
				.map((m) => String(m.content))
				.filter((content) => content.startsWith('The session says:')),
	};
};

describe('spoken replies', () => {
	it('two messages written word by word → each line said once, as written, and nothing worded', async () => {
		const { store, settle, heard, worded, toasts } = await talkingWith(MAIN);

		const write = (chunks: string[]) => {
			for (const text of chunks) {
				store.dispatch({ type: 'text_delta', ref: MAIN, text });
			}

			store.dispatch({ type: 'assistant_text', ref: MAIN, text: chunks.join('') });
		};

		write(['<spoken>Checking', ' the logs.</spoken>', '\n\nOne moment.']);
		await settle();
		write(['<spo', 'ken>Fixed the totals.</spoken>']);
		await settle();
		store.dispatch({
			type: 'turn_ended',
			ref: MAIN,
			costUsd: 0,
			text: '<spoken>Fixed the totals.</spoken>',
		});
		await settle();

		expect(heard()).toEqual([
			'The session says: Checking the logs.',
			'The session says: Fixed the totals.',
		]);
		expect(worded).toEqual([]);
		expect(toasts()).toBe(0);
	});

	it("a task's session → said the same way", async () => {
		const { store, settle, heard } = await talkingWith(TASK);

		store.dispatch({ type: 'assistant_text', ref: TASK, text: '<spoken>Tests pass.</spoken>' });
		await settle();

		expect(heard()).toEqual(['The session says: Tests pass.']);
	});

	const permission = (ref: string, id: string): PendingAsk => ({
		id,
		ref,
		at: 0,
		kind: 'permission',
		toolName: 'Bash',
		summary: 'run bun test',
		input: {},
		suggestions: [],
	});

	it('it waits on a permission → asked aloud; one from another session is not', async () => {
		const { store, settle, heard } = await talkingWith(MAIN);

		store.dispatch({
			type: 'worktrees',
			worktrees: [worktree, { ...worktree, ref: 'signals/main', label: 'signals/main' }],
		});

		store.dispatch({ type: 'ask_opened', ask: permission('signals/main', 'a1') });
		store.dispatch({ type: 'ask_opened', ask: permission(MAIN, 'a2') });
		await settle();

		expect(heard()).toEqual(['The session says: May I run a command? The details are on screen.']);
	});
});
