// The real page behind the real gateway, with a store the caller drives and the fake crew behind
// /api/crew: what the UI tests and the docs screenshots open. Nothing touches ~/.crew.
import index from '../../src/web/index.html';
import { listAllowedOrigins } from '../../src/gateway/auth.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { attachFileTo } from '../../src/gateway/attach.js';
import { startGateway, type Gateway } from '../../src/gateway/server.js';
import { parseChats, toChatInfo } from '../../src/crew/adapter.js';
import { createFirstRun } from '../../src/memory/first-run.js';
import type { Os } from '../../src/os/os.js';
import { fakeClock, tick } from '../../src/os/test-support.js';
import { createPush } from '../../src/push/push-service.js';
import { fakePushService } from '../../src/push/test-support.js';
import { storeAttachment } from '../../src/sessions/attachments.js';
import type { ApiClaudeStatus } from '../../src/api/schema.js';
import type { WorktreeInfo } from '../../src/shared/protocol.js';
import { Store } from '../../src/state/store.js';
import { createScriptedOs, NO_KEYS } from '../support/scripted-os.js';
import { createFakeCrew, type FakeCrew, type FakeCrewOptions } from '../support/fake-crew.js';

export const PAGE_TOKEN = 'b'.repeat(64);
// The key of the one phone that is signed in here: /phone/<key>.
export const PAGE_PHONE_KEY = 'page-phone-key-0123456789abcdef';

export const createWorktree = (ref: string, isPinned = false): WorktreeInfo => ({
	ref,
	label: isPinned ? 'Setup' : ref,
	branch: isPinned ? '' : `crew/${ref}`,
	cwd: isPinned ? '/Users/dev' : `/w/${ref}`,
	dirs: [],
	isPinned,
});

export interface PageServer {
	gateway: Gateway;
	store: Store;
	crew: FakeCrew;
	effects: string[];
	// How long the cockpit's crew ls worktrees read takes: live it is a process, slower than the
	// page's next message, so a test that depends on that order sets it.
	latency: { worktreesMs: number };
	// What the first run is told of Claude Code; null: it cannot be asked.
	claude: { status: ApiClaudeStatus | null };
	// Where the phone's notifications go instead of Apple's or Google's.
	pushService: ReturnType<typeof fakePushService>;
	// The notifications' own clock, moved a second at a time.
	passForPush: (seconds: number) => Promise<void>;
	// crew read again, as its own watch would: what was made since shows.
	refreshWorktrees: () => Promise<void>;
	url: (path?: string) => string;
	loginUrl: (path?: string) => string;
	stop: () => void;
}

interface StartPageServerOptions extends FakeCrewOptions {
	store?: Store;
	port?: number;
	// Chat's server side; left out, one with none of its keys.
	os?: Os;
}

export const startPageServer = ({
	store = new Store(),
	port = 0,
	os = createScriptedOs({ keys: NO_KEYS }).os,
	...crewOptions
}: StartPageServerOptions = {}): PageServer => {
	const crew = createFakeCrew(crewOptions);
	const firstRun = createFirstRun(store);
	const effects: string[] = [];
	const latency = { worktreesMs: 0 };
	const claude: PageServer['claude'] = { status: { isInstalled: true, isSignedIn: true } };

	// The plain sessions it starts with are listed only by a store that has them.
	const readChats = async () => {
		const reply = await crew.runCrew('local', { type: 'ls_chats' });

		return reply.kind === 'ran' ? parseChats(reply.result.stdout) : [];
	};

	const seededChats = readChats().then((chats) => new Set(chats.map((chat) => chat.id)));
	// Made here and listed once: gone from crew, it is gone from the list too.
	const madeChats = new Set<string>();
	const filesRoot = mkdtempSync(join(tmpdir(), 'voiceos-page-files-'));

	// Stands in for the cockpit's crew ls worktrees read: what the store lists, plus the worktrees
	// the fake crew has made since.
	const refreshWorktrees = async (): Promise<void> => {
		if (latency.worktreesMs > 0) {
			await Bun.sleep(latency.worktreesMs);
		}

		const reply = await crew.runCrew('local', { type: 'ls_worktrees' });
		const rows: { ref?: unknown }[] =
			reply.kind === 'ran' ? (JSON.parse(reply.result.stdout || '[]') as { ref?: unknown }[]) : [];
		const kept = (await readChats()).map(toChatInfo);
		const { sessions, order } = store.state;
		const listed = order.flatMap((ref) => {
			const session = sessions[ref];
			const isRemoved = madeChats.has(ref) && !kept.some((chat) => chat.ref === ref);

			return session && !isRemoved
				? [
						{
							ref,
							label: session.label,
							branch: session.branch,
							cwd: session.cwd,
							dirs: session.dirs,
							isPinned: session.isPinned,
							...(session.isChat ? { isChat: true as const } : {}),
							...(session.chatName ? { chatName: session.chatName } : {}),
						},
					]
				: [];
		});
		const made = rows
			.map((row) => String(row.ref ?? ''))
			.filter((ref) => ref && !ref.startsWith('check/') && !sessions[ref])
			.map((ref) => createWorktree(ref));

		const seeded = await seededChats;
		const chats = (await readChats())
			.filter((chat) => !seeded.has(chat.id))
			.map(toChatInfo)
			.filter((chat) => !sessions[chat.ref]);

		for (const chat of chats) {
			madeChats.add(chat.ref);
		}

		const worktrees = [...listed, ...made, ...chats];

		store.dispatch({ type: 'worktrees', worktrees });
		firstRun.noteListed(worktrees.filter((each) => !each.isPinned));
	};

	store.onEffect((effect) => {
		effects.push(effect.type);

		if (effect.type === 'refresh_worktrees') {
			queueMicrotask(() => void refreshWorktrees());
		}

		// Stand in for a worker so an activated session reaches idle.
		if (effect.type === 'worker_start') {
			queueMicrotask(() => store.dispatch({ type: 'session_started', ref: effect.ref }));
		}
	});

	// crew has answered: what the store says of the first run then stands.
	firstRun.noteListed([]);

	const pushService = fakePushService();
	const pushClock = fakeClock();
	const push = createPush({
		file: join(filesRoot, 'push.json'),
		subscribe: (listener) => store.subscribe(listener),
		readState: () => store.state,
		// The pages say it on the real clock.
		lastLook: (phoneId) => (os.lastOnScreen(phoneId) === null ? null : pushClock.now()),
		hasPhone: (id) => id === 'p1',
		isRevoked: () => false,
		fetch: pushService.fetch,
		clock: pushClock,
	});

	const gateway = startGateway({
		store,
		token: PAGE_TOKEN,
		port,
		index,
		listAllowedOrigins: (serverPort) =>
			listAllowedOrigins({ port: serverPort, proxyHost: null, proxyPort: null }),
		readHealth: () => ({}),
		runCrew: crew.runCrew,
		firstRun,
		readClaude: () =>
			claude.status
				? Promise.resolve(claude.status)
				: Promise.reject(new Error('claude cannot be asked')),
		findPhone: (key) =>
			key === PAGE_PHONE_KEY
				? { id: 'p1', name: 'Phone', keySha256: '', created: '2026-10-26T09:00:00Z' }
				: null,
		hasPhone: (id) => id === 'p1',
		os,
		push,
		attachFile: attachFileTo({
			readState: () => store.state,
			dispatch: (observation) => store.dispatch(observation),
			store: (file) =>
				storeAttachment({
					...file,
					dir: join(filesRoot, 'attachments'),
					mediaDir: join(filesRoot, 'media'),
				}),
		}),
		// No hot reload: its socket would push every file another process saves into pages the test already closed.
		development: false,
	});
	const base = `http://localhost:${gateway.port}`;

	return {
		gateway,
		store,
		crew,
		effects,
		latency,
		claude,
		pushService,
		passForPush: async (seconds) => {
			for (let second = 0; second < seconds; second += 1) {
				pushClock.advance(1000);
				await tick();
			}
		},
		refreshWorktrees,
		url: (path = '/') => `${base}${path}`,
		// The login redirects to /; the page then goes where it is sent.
		loginUrl: () => `${base}/login?token=${PAGE_TOKEN}`,
		stop: () => {
			push.stop();
			gateway.stop();
			rmSync(filesRoot, { recursive: true, force: true });
		},
	};
};
