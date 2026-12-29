import { ChangelogRecorder } from '../changelog/recorder.js';
import { describe, expect, it } from 'bun:test';
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	renameSync,
	writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { configureLog } from '../log.js';
import { Store } from '../state/store.js';
import {
	SessionManager,
	type SessionManagerOptions,
	connectStore,
	describeMissingFolder,
} from './manager.js';
import { SETUP_ORIENTATION, createSetupWorktree } from './setup-session.js';
import { loadRegistry, recordSession } from './registry.js';
import { writeSecretFile } from './secrets.js';
import { appendVoiceContext, chatContextFor, versionOf } from './voice-context.js';
import { describeAttached, resolveAttachment, storeAttachment } from './attachments.js';
import { PEER_ALLOWED_TOOLS } from './session-ask-tools.js';
import { BUDGET_STOP_SUMMARY, FORK_UNAVAILABLE_NOTICE, buildForkCompact } from './task-run.js';
import { IN_TASK_REFUSAL, MAIN_CHECKOUT_REFUSAL } from './task-shell.js';
import { describeEditRefusal } from './task-edits.js';
import type { CrewRunner } from '../crew/adapter.js';
import type {
	HookCallback,
	HookCallbackMatcher,
	McpSdkServerConfigWithInstance,
	Options,
} from '@anthropic-ai/claude-agent-sdk';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { worktree } from '../../test/support/reduce.js';
import { createFakeQuery, type FakeQueryParams } from '../../test/support/fake-query.js';
import { createFakeCrew, type FakeMachine } from '../../test/support/fake-crew.js';
import { createTaskEffects } from '../crew/task-effects.js';
import { LOCAL_MACHINE, SETUP_REF } from '../shared/machine-ref.js';
import type { TaskInfo } from '../shared/tasks.js';

const BRIEFING_VERSION = versionOf(chatContextFor('store-front/main'));

configureLog({ quiet: true });

const createHarness = () => {
	const store = new Store();

	store.dispatch({
		type: 'worktrees',
		worktrees: [
			{
				ref: 'store-front/main',
				label: 'store-front/main',
				branch: '',
				cwd: '/w/main',
				dirs: [],
				isPinned: false,
			},
		],
	});

	const orientation = Promise.withResolvers<string>();
	const fake = createFakeQuery();
	const manager = new SessionManager({
		...connectStore(store),
		registryFile: join(mkdtempSync(join(tmpdir(), 'voiceos-mgr-')), 'sessions.json'),
		home: '/h',
		hasFolder: () => true,
		fetchOrientation: () => orientation.promise,
		runQuery: fake.runQuery,
	});

	store.onEffect(manager.handle);

	return {
		store,
		manager,
		orientation,
		started: fake.started,
		prompts: fake.prompts,
		modes: fake.modes,
	};
};

const waitTick = () => new Promise((resolve) => setTimeout(resolve, 5));

// For what takes several ticks: a busy machine needs longer than one wait gives
const waitUntil = async (isDone: () => boolean): Promise<void> => {
	for (let tries = 0; tries < 100 && !isDone(); tries++) {
		await waitTick();
	}
};

describe('SessionManager', () => {
	it("every session is told it is driven by crew's server, after crew's orientation", async () => {
		const harness = createHarness();
		harness.store.dispatch({ type: 'activate', ref: 'store-front/main' });
		harness.orientation.resolve('## crew\nuse crew dev start');
		await waitTick();
		const prompt = harness.prompts[0] ?? '';
		expect(prompt.startsWith('## crew')).toBe(true);
		expect(prompt).toContain('## Chat');
		expect(prompt).toContain('AskUserQuestion');
		harness.manager.stopAll();
	});

	it("crew's orientation unavailable → the session still gets the server context", async () => {
		const store = new Store();
		store.dispatch({
			type: 'worktrees',
			worktrees: [
				{
					ref: 'store-front/main',
					label: 'store-front/main',
					branch: '',
					cwd: '/w/main',
					dirs: [],
					isPinned: false,
				},
			],
		});
		const fake = createFakeQuery();
		const manager = new SessionManager({
			...connectStore(store),
			registryFile: join(mkdtempSync(join(tmpdir(), 'voiceos-mgr-')), 'sessions.json'),
			home: '/h',
			hasFolder: () => true,
			fetchOrientation: () => Promise.reject(new Error('crew start failed')),
			runQuery: fake.runQuery,
		});
		store.onEffect(manager.handle);
		store.dispatch({ type: 'activate', ref: 'store-front/main' });
		await waitTick();
		expect(fake.prompts[0]?.startsWith('## Chat')).toBe(true);
		manager.stopAll();
	});

	it('start → one worker once the orientation arrives; session goes idle', async () => {
		const harness = createHarness();
		harness.store.dispatch({ type: 'activate', ref: 'store-front/main' });
		harness.orientation.resolve('orientation');
		await waitTick();

		expect(harness.started).toEqual(['/w/main']);
		expect(harness.manager.listRunning()).toEqual(['store-front/main']);
		expect(harness.store.state.sessions['store-front/main']?.status).toBe('idle');
		harness.manager.stopAll();
	});

	it('all stopped → what still comes in starts nothing', async () => {
		const harness = createHarness();

		harness.manager.stopAll();
		harness.store.dispatch({ type: 'activate', ref: 'store-front/main' });
		harness.orientation.resolve('orientation');
		await waitTick();

		expect(harness.started).toEqual([]);
	});

	it('its checkout folder is gone → nothing starts; the session says so and how to fix it', async () => {
		const store = new Store();
		const missing = join(mkdtempSync(join(tmpdir(), 'voiceos-mgr-')), 'store-front');
		store.dispatch({
			type: 'worktrees',
			worktrees: [
				{
					ref: 'store-front/main',
					label: 'store-front/main',
					branch: '',
					cwd: missing,
					dirs: [],
					isPinned: false,
				},
			],
		});
		const fake = createFakeQuery();
		const manager = new SessionManager({
			...connectStore(store),
			registryFile: join(mkdtempSync(join(tmpdir(), 'voiceos-mgr-')), 'sessions.json'),
			home: '/h',
			fetchOrientation: async () => '',
			runQuery: fake.runQuery,
		});
		store.onEffect(manager.handle);
		store.dispatch({ type: 'activate', ref: 'store-front/main' });
		await waitTick();

		const text = `Its checkout is missing (${missing}). Run crew setup store-front/main or verify it on its page (Workstreams).`;
		const session = store.state.sessions['store-front/main'];

		expect(fake.started).toEqual([]);
		expect(manager.listRunning()).toEqual([]);
		expect(session?.status).toBe('stopped');
		expect(session?.error).toBe(text);
		expect(session?.stream).toContainEqual(expect.objectContaining({ kind: 'notice', text }));
	});

	it('a folder workstream whose folder is gone → its folder named, no crew setup', () => {
		expect(describeMissingFolder({ ref: 'chat/3fa9c1', cwd: '/gone', isRepoless: true })).toBe(
			'Its folder is missing (/gone).',
		);
	});

	it('stop while the orientation loads → no worker spawns, session stays stopped', async () => {
		const harness = createHarness();
		harness.store.dispatch({ type: 'activate', ref: 'store-front/main' });
		harness.store.dispatch({ type: 'deactivate', ref: 'store-front/main' });
		harness.orientation.resolve('orientation');
		await waitTick();

		expect(harness.started).toEqual([]);
		expect(harness.manager.listRunning()).toEqual([]);
		expect(harness.store.state.sessions['store-front/main']?.status).toBe('stopped');
	});

	it('start, stop, start quickly → exactly one worker, none orphaned', async () => {
		const harness = createHarness();
		harness.store.dispatch({ type: 'activate', ref: 'store-front/main' });
		harness.store.dispatch({ type: 'deactivate', ref: 'store-front/main' });
		harness.store.dispatch({ type: 'activate', ref: 'store-front/main' });
		harness.orientation.resolve('orientation');
		await waitTick();

		expect(harness.started).toHaveLength(1);
		expect(harness.manager.listRunning()).toEqual(['store-front/main']);
		harness.store.dispatch({ type: 'deactivate', ref: 'store-front/main' });
		await waitTick();
		expect(harness.manager.listRunning()).toEqual([]);
	});

	it('a session starts in its mode; a switch while it prepares is the one it starts in', async () => {
		const harness = createHarness();

		harness.store.dispatch({
			type: 'modes_loaded',
			modes: { 'store-front/main': { mode: 'plan' } },
		});
		harness.store.dispatch({ type: 'activate', ref: 'store-front/main' });
		// Still waiting on its orientation: no worker yet to switch.
		harness.store.dispatch({ type: 'set_mode', ref: 'store-front/main', mode: 'ask', by: 'page' });
		harness.orientation.resolve('orientation');
		await waitTick();
		harness.store.dispatch({ type: 'set_mode', ref: 'store-front/main', mode: 'skip', by: 'page' });
		await waitTick();

		expect(harness.modes).toEqual(['open default', 'set bypassPermissions']);
		harness.manager.stopAll();
	});

	it("a turn through the manager → the session's context reading in state", async () => {
		const harness = createHarness();

		harness.store.dispatch({ type: 'activate', ref: 'store-front/main' });
		harness.orientation.resolve('orientation');
		await waitTick();
		harness.store.dispatch({ type: 'send', ref: 'store-front/main', text: 'run the tests' });
		await waitTick();
		await waitTick();

		expect(harness.store.state.sessions['store-front/main']?.context).toEqual({
			used: 1000,
			max: 200_000,
		});
		harness.manager.stopAll();
	});

	it('a second start while one is preparing → ignored', async () => {
		const harness = createHarness();
		harness.store.dispatch({ type: 'activate', ref: 'store-front/main' });
		harness.manager.handle({ type: 'worker_start', ref: 'store-front/main', mode: 'auto' });
		harness.orientation.resolve('orientation');
		await waitTick();

		expect(harness.started).toHaveLength(1);
		harness.manager.stopAll();
	});

	it('stop → the pending permission ask is denied through the reducer, not left hanging', async () => {
		const harness = createHarness();
		harness.store.dispatch({ type: 'activate', ref: 'store-front/main' });
		harness.orientation.resolve('orientation');
		await waitTick();
		const answer = harness.manager.permissions.canUseTool('store-front/main')(
			'Bash',
			{ command: 'ls' },
			{},
		);
		harness.store.dispatch({ type: 'deactivate', ref: 'store-front/main' });

		expect(await answer).toEqual({ behavior: 'deny', message: 'The session was stopped.' });
	});

	it("the question's X → Claude's AskUserQuestion is denied with why, and the ask closes", async () => {
		const harness = createHarness();
		harness.store.dispatch({ type: 'activate', ref: 'store-front/main' });
		harness.orientation.resolve('orientation');
		await waitTick();
		const answer = harness.manager.permissions.canUseTool('store-front/main')(
			'AskUserQuestion',
			{ questions: [{ question: 'Which table?', options: [{ label: 'New' }] }] },
			{},
		);
		const askId = harness.store.state.asks[0]?.id ?? '';
		harness.store.dispatch({ type: 'decline_question', askId });

		expect(await answer).toEqual({
			behavior: 'deny',
			message: 'The developer declined to answer this question.',
		});
		expect(harness.store.state.asks).toEqual([]);
		expect(harness.manager.permissions.countPending()).toBe(0);
		harness.manager.stopAll();
	});

	describe('briefing a resumed session', () => {
		const createResumedHarness = (
			briefing?: string,
			{ failResume = false, resumeError }: { failResume?: boolean; resumeError?: string } = {},
		) => {
			const store = new Store();
			store.dispatch({
				type: 'worktrees',
				worktrees: [
					{
						ref: 'store-front/main',
						label: 'store-front/main',
						branch: '',
						cwd: '/w/main',
						dirs: [],
						isPinned: false,
					},
				],
			});
			const registryFile = join(mkdtempSync(join(tmpdir(), 'voiceos-mgr-')), 'sessions.json');
			// Same id the fake reports, as a real resume keeps its id.
			recordSession({ file: registryFile, ref: 'store-front/main', sessionId: 's-1', briefing });
			const fake = createFakeQuery({ failResume, ...(resumeError ? { resumeError } : {}) });
			const manager = new SessionManager({
				...connectStore(store),
				registryFile,
				home: '/h',
				hasFolder: () => true,
				fetchOrientation: async () => '',
				runQuery: fake.runQuery,
			});
			store.onEffect(manager.handle);

			return { store, manager, fake, registryFile };
		};

		it('created before the current context → the context goes in front of the next message, once; then recorded', async () => {
			const harness = createResumedHarness('older');
			harness.store.dispatch({ type: 'activate', ref: 'store-front/main' });
			await waitTick();
			harness.store.dispatch({ type: 'send', ref: 'store-front/main', text: 'run the tests' });
			await waitTick();
			harness.store.dispatch({ type: 'send', ref: 'store-front/main', text: 'and push' });
			await waitTick();
			expect(harness.fake.sent[0]).toContain('## Chat');
			expect(harness.fake.sent[0]?.endsWith('run the tests')).toBe(true);
			expect(harness.fake.sent[1]).toBe('and push');
			expect(loadRegistry(harness.registryFile)['store-front/main']?.briefing).toBe(
				BRIEFING_VERSION,
			);
			harness.manager.stopAll();
		});

		it('already has the current context → messages go as said', async () => {
			const harness = createResumedHarness(BRIEFING_VERSION);
			harness.store.dispatch({ type: 'activate', ref: 'store-front/main' });
			await waitTick();
			harness.store.dispatch({ type: 'send', ref: 'store-front/main', text: 'run the tests' });
			await waitTick();
			expect(harness.fake.sent).toEqual(['run the tests']);
			harness.manager.stopAll();
		});

		it('the stream shows what the developer said, not the briefing', async () => {
			const harness = createResumedHarness('older');
			harness.store.dispatch({ type: 'activate', ref: 'store-front/main' });
			await waitTick();
			harness.store.dispatch({ type: 'send', ref: 'store-front/main', text: 'run the tests' });
			await waitTick();
			expect(harness.store.state.sessions['store-front/main']?.stream.at(-1)).toMatchObject({
				kind: 'user',
				text: 'run the tests',
			});
			harness.manager.stopAll();
		});

		it('started but nothing sent yet → not recorded as briefed', async () => {
			const harness = createResumedHarness('older');
			harness.store.dispatch({ type: 'activate', ref: 'store-front/main' });
			await waitTick();
			expect(loadRegistry(harness.registryFile)['store-front/main']?.briefing).toBe('older');
			harness.manager.stopAll();
		});

		it('a crew server note → Claude reads briefing, then the note, then the words; the stream shows only the words', async () => {
			const harness = createResumedHarness('older');
			harness.store.dispatch({ type: 'activate', ref: 'store-front/main' });
			await waitTick();
			harness.store.dispatch({
				type: 'send',
				ref: 'store-front/main',
				text: 'Check the dev server logs.',
				note: '(crew: api died.)',
			});
			await waitTick();
			await waitTick();
			const sent = harness.fake.sent[0] ?? '';
			expect(sent.indexOf('## Chat')).toBeLessThan(sent.indexOf('(crew: api died.)'));
			expect(sent.endsWith('(crew: api died.)\n\nCheck the dev server logs.')).toBe(true);
			const session = harness.store.state.sessions['store-front/main'];
			expect(session?.stream.filter((item) => item.kind === 'user')).toEqual([
				expect.objectContaining({ text: 'Check the dev server logs.' }),
			]);
			harness.manager.stopAll();
		});

		it('killed while it reopens → the conversation is kept: no fresh session, the next start resumes it', async () => {
			const harness = createResumedHarness(BRIEFING_VERSION, {
				failResume: true,
				resumeError: 'Claude Code process terminated by signal SIGKILL',
			});
			harness.store.dispatch({ type: 'activate', ref: 'store-front/main' });
			await waitTick();

			// A failed resume never counts as started: nothing fresh took its place.
			expect(harness.fake.started).toHaveLength(0);
			expect(loadRegistry(harness.registryFile)['store-front/main']?.sessionId).toBe('s-1');
			expect(harness.store.state.sessions['store-front/main']?.status).toBe('stopped');
			harness.manager.stopAll();
		});

		it('Claude says the conversation is gone → a fresh one takes its place', async () => {
			const harness = createResumedHarness(BRIEFING_VERSION, { failResume: true });
			harness.store.dispatch({ type: 'activate', ref: 'store-front/main' });
			await waitTick();

			expect(harness.fake.started).toHaveLength(1);
			expect(harness.store.state.sessions['store-front/main']?.status).toBe('idle');
			harness.manager.stopAll();
		});

		it('resume fails → the fresh session has the context in its prompt, so its first message goes as said', async () => {
			const harness = createResumedHarness('older', { failResume: true });
			harness.store.dispatch({ type: 'activate', ref: 'store-front/main' });
			await waitTick();
			harness.store.dispatch({ type: 'send', ref: 'store-front/main', text: 'run the tests' });
			await waitTick();
			expect(harness.fake.prompts[0]).toContain('## Chat');
			expect(harness.fake.sent).toEqual(['run the tests']);
			harness.manager.stopAll();
		});
	});

	describe('side answers', () => {
		const createAsideHarness = (sideReply: FakeQueryParams['sideReply']) => {
			const store = new Store();

			store.dispatch({
				type: 'worktrees',
				worktrees: [
					{
						ref: 'store-front/main',
						label: 'store-front/main',
						branch: '',
						cwd: '/w/main',
						dirs: [],
						isPinned: false,
					},
				],
			});

			const fake = createFakeQuery({ holdTurns: true, sideReply });
			const manager = new SessionManager({
				...connectStore(store),
				registryFile: join(mkdtempSync(join(tmpdir(), 'voiceos-mgr-')), 'sessions.json'),
				home: '/h',
				hasFolder: () => true,
				fetchOrientation: () => Promise.resolve('## crew'),
				runQuery: fake.runQuery,
			});

			store.onEffect(manager.handle);

			return { store, manager, fake };
		};

		const asideOf = (store: Store) =>
			store.state.sessions['store-front/main']?.stream.find((item) => item.kind === 'aside');

		const askWhileWorking = async ({ store }: { store: Store }) => {
			store.dispatch({ type: 'activate', ref: 'store-front/main' });
			await waitTick();
			store.dispatch({ type: 'send', ref: 'store-front/main', text: 'refactor the router' });
			await waitTick();
			store.dispatch({ type: 'send', ref: 'store-front/main', text: 'which file?', aside: true });
			await waitTick();
		};

		it('answered → a fork of the running conversation answers, and the item holds it', async () => {
			const harness = createAsideHarness([
				{ type: 'assistant', message: { content: [{ type: 'text', text: 'The router.' }] } },
				{ type: 'result', subtype: 'success' },
			]);

			await askWhileWorking(harness);

			expect(harness.fake.forks).toEqual([
				expect.objectContaining({ resume: 's-1', forkSession: true, cwd: '/w/main' }),
			]);
			expect(asideOf(harness.store)).toMatchObject({ status: 'answered', answer: 'The router.' });
			expect(harness.store.state.sessions['store-front/main']?.queue).toEqual([]);
			harness.manager.stopAll();
		});

		it('the fork throws → failed, and the question waits in the queue', async () => {
			const harness = createAsideHarness(new Error('resume refused'));

			await askWhileWorking(harness);

			expect(asideOf(harness.store)).toMatchObject({ status: 'failed' });
			expect(harness.store.state.sessions['store-front/main']?.queue.map((m) => m.text)).toEqual([
				'which file?',
			]);
			harness.manager.stopAll();
		});

		it('a note with the question → the fork reads it first; failed, it waits beside the bare question', async () => {
			const harness = createAsideHarness(new Error('resume refused'));
			const { store } = harness;

			store.dispatch({ type: 'activate', ref: 'store-front/main' });
			await waitTick();
			store.dispatch({ type: 'send', ref: 'store-front/main', text: 'refactor the router' });
			await waitTick();
			store.dispatch({
				type: 'send',
				ref: 'store-front/main',
				text: 'which of my notes first?',
				aside: true,
				note: 'notes path',
			});
			await waitTick();

			expect(harness.fake.forkPrompts).toEqual([
				expect.stringMatching(/\n\nnotes path\n\nwhich of my notes first\?$/),
			]);
			expect(store.state.sessions['store-front/main']?.queue).toEqual([
				expect.objectContaining({ text: 'which of my notes first?', note: 'notes path' }),
			]);
			harness.manager.stopAll();
		});

		it('no running session → queued without forking', async () => {
			const harness = createAsideHarness([]);

			harness.manager.handle({
				type: 'side_answer',
				ref: 'store-front/main',
				itemId: 'x',
				question: 'which file?',
			});
			await waitTick();

			expect(harness.fake.forks).toEqual([]);
			expect(harness.store.state.sessions['store-front/main']?.queue.map((m) => m.text)).toEqual([
				'which file?',
			]);
		});
	});
});

describe('a workstream that is gone from crew', () => {
	const REF = 'store-front/main';

	const createRunning = async () => {
		const dir = mkdtempSync(join(tmpdir(), 'voiceos-gone-'));
		const cwd = join(dir, 'checkout');
		const registryFile = join(dir, 'sessions.json');
		const store = new Store();
		const fake = createFakeQuery();

		mkdirSync(cwd);
		store.dispatch({ type: 'worktrees', worktrees: [{ ...worktree(REF), cwd }] });
		recordSession({ file: registryFile, ref: 'signals/main', sessionId: 'other' });
		recordSession({ file: registryFile, ref: `${REF}#1`, sessionId: 'task' });
		recordSession({ file: registryFile, ref: 'setup', sessionId: 'crew' });
		const manager = new SessionManager({
			...connectStore(store),
			registryFile,
			home: '/h',
			fetchOrientation: async () => '',
			runQuery: fake.runQuery,
		});

		store.onEffect(manager.handle);
		store.dispatch({ type: 'activate', ref: REF });
		await waitTick();
		store.dispatch({ type: 'send', ref: REF, text: 'hello' });
		await waitTick();

		return { store, manager, registryFile, cwd, started: fake.started };
	};

	it('what is kept here is named once each, tasks by their workstream, never Crew', async () => {
		const { manager } = await createRunning();

		expect(manager.listHeld().toSorted()).toEqual(['signals/main', REF]);
		manager.stopAll();
	});

	it('removed → its Claude stops, its records go, and the next listing drops it', async () => {
		const { store, manager, registryFile } = await createRunning();

		expect(manager.listRunning()).toEqual([REF]);
		store.dispatch({ type: 'worktrees', worktrees: [] });
		expect(store.state.sessions[REF]).toBeDefined();

		manager.endGone(REF, { movedTo: null });
		expect(manager.listRunning()).toEqual([]);
		expect(Object.keys(loadRegistry(registryFile)).toSorted()).toEqual(['setup', 'signals/main']);
		expect(store.state.sessions[REF]?.status).toBe('stopped');

		store.dispatch({ type: 'worktrees', worktrees: [] });
		expect(store.state.sessions[REF]).toBeUndefined();
	});

	it('renamed → its Claude stops, and every conversation of it is kept under the new name', async () => {
		const { store, manager, registryFile } = await createRunning();
		const idOf = (ref: string) => loadRegistry(registryFile)[ref]?.sessionId;
		const own = idOf(REF);

		manager.endGone(REF, { movedTo: 'store-front/cart' });
		expect(manager.listRunning()).toEqual([]);
		expect(own).toBeString();
		expect(idOf('store-front/cart')).toBe(own);
		expect(idOf('store-front/cart#1')).toBe('task');
		expect(Object.keys(loadRegistry(registryFile)).toSorted()).toEqual([
			'setup',
			'signals/main',
			'store-front/cart',
			'store-front/cart#1',
		]);

		store.dispatch({ type: 'worktrees', worktrees: [] });
		expect(store.state.sessions[REF]).toBeUndefined();
	});

	it('renamed to a name with a conversation of its own → that one gives way, and stops', async () => {
		const { store, manager, registryFile } = await createRunning();
		const NEW = 'store-front/cart';
		const own = loadRegistry(registryFile)[REF]?.sessionId;
		const { cwd = '' } = store.state.sessions[REF] ?? {};

		recordSession({ file: registryFile, ref: NEW, sessionId: 'earlier' });
		recordSession({ file: registryFile, ref: `${NEW}#7`, sessionId: 'earlier-task' });
		store.dispatch({ type: 'worktrees', worktrees: [{ ...worktree(NEW), cwd }] });
		store.dispatch({ type: 'activate', ref: NEW });
		await waitTick();
		expect(manager.listRunning().toSorted()).toEqual([NEW, REF]);

		manager.endGone(REF, { movedTo: NEW });
		expect(loadRegistry(registryFile)[NEW]?.sessionId).toBe(own);
		expect(loadRegistry(registryFile)[`${NEW}#7`]).toBeUndefined();
		await waitTick();
		// Started again, in the conversation that moved there.
		expect(manager.listRunning()).toEqual([NEW]);
		manager.stopAll();
	});

	it('its folder made again under it → stopped, its conversation kept for the new one', async () => {
		const { store, manager, registryFile, cwd } = await createRunning();

		manager.stopMisplaced();
		expect(manager.listRunning()).toEqual([REF]);

		// Kept beside, so the new folder cannot be given the old one's place on disk.
		renameSync(cwd, `${cwd}-trash`);
		manager.stopMisplaced();
		expect(manager.listRunning()).toEqual([REF]);

		mkdirSync(cwd);
		manager.stopMisplaced();
		expect(manager.listRunning()).toEqual([]);
		expect(store.state.sessions[REF]?.error).toContain('made again');
		expect(loadRegistry(registryFile)[REF]).toBeDefined();
	});
});

describe('its Claude still starting', () => {
	const REF = 'store-front/main';

	const createStarting = async () => {
		const store = new Store();

		store.dispatch({
			type: 'worktrees',
			worktrees: [{ ref: REF, label: REF, branch: '', cwd: '/w/main', dirs: [], isPinned: false }],
		});

		let answer = (_: string): void => undefined;
		const fake = createFakeQuery();
		const manager = new SessionManager({
			...connectStore(store),
			registryFile: join(mkdtempSync(join(tmpdir(), 'voiceos-mgr-gone-')), 'sessions.json'),
			home: '/h',
			hasFolder: () => true,
			fetchOrientation: () =>
				new Promise((resolve) => {
					answer = resolve;
				}),
			runQuery: fake.runQuery,
		});

		store.onEffect(manager.handle);
		store.dispatch({ type: 'activate', ref: REF });
		await waitTick();

		return {
			manager,
			fake,
			orient: async () => {
				answer('');
				await waitTick();
			},
		};
	};

	it('left alone → it starts', async () => {
		const { manager, fake, orient } = await createStarting();

		await orient();
		expect(fake.started).toHaveLength(1);
		manager.stopAll();
	});

	it('removed → none starts', async () => {
		const { manager, fake, orient } = await createStarting();

		manager.endGone(REF, { movedTo: null });
		await orient();
		expect(fake.started).toEqual([]);
		expect(manager.listRunning()).toEqual([]);
	});
});

describe('attached files', () => {
	const REF = 'store-front/main';

	const createAttachHarness = (options: FakeQueryParams = {}) => {
		const root = mkdtempSync(join(tmpdir(), 'voiceos-mgr-att-'));
		const attachmentsDir = join(root, 'attachments');
		const store = new Store();
		store.dispatch({
			type: 'worktrees',
			worktrees: [{ ref: REF, label: REF, branch: '', cwd: '/w/main', dirs: [], isPinned: false }],
		});
		const fake = createFakeQuery(options);
		const manager = new SessionManager({
			...connectStore(store),
			registryFile: join(root, 'sessions.json'),
			home: '/h',
			hasFolder: () => true,
			fetchOrientation: async () => '',
			runQuery: fake.runQuery,
			attachmentsDir,
		});
		store.onEffect(manager.handle);

		return { store, manager, fake, attachmentsDir, mediaDir: join(root, 'media') };
	};

	it('Claude reads where each file is, one a line, ahead of the words; a file not here is left out', async () => {
		const harness = createAttachHarness();
		const stored = storeAttachment({
			bytes: Buffer.from('trace'),
			name: 'trace, full.log',
			mediaType: 'text/plain',
			dir: harness.attachmentsDir,
			mediaDir: harness.mediaDir,
		});

		if (!stored.ok) {
			throw new Error('not stored');
		}

		const missing = { ...stored.attachment, id: '0123456789abcdef/gone.txt', name: 'gone.txt' };
		harness.store.dispatch({ type: 'activate', ref: REF });
		await waitTick();
		harness.store.dispatch({ type: 'attachment_added', ref: REF, attachment: stored.attachment });
		harness.store.dispatch({ type: 'attachment_added', ref: REF, attachment: missing });
		harness.store.dispatch({ type: 'send', ref: REF, text: 'why does it fail?' });
		await waitTick();

		const path = join(harness.attachmentsDir, ...stored.attachment.id.split('/'));
		expect(harness.fake.sent.at(-1)).toBe(`${describeAttached([path])}\n\nwhy does it fail?`);
		harness.manager.stopAll();
	});

	it('words with a note of their own → the note, then the files, then the words; none here → the note alone', async () => {
		const harness = createAttachHarness();
		const stored = storeAttachment({
			bytes: Buffer.from('a'),
			name: 'a.txt',
			mediaType: 'text/plain',
			dir: harness.attachmentsDir,
			mediaDir: harness.mediaDir,
		});

		if (!stored.ok) {
			throw new Error('not stored');
		}

		const path = join(harness.attachmentsDir, ...stored.attachment.id.split('/'));
		harness.store.dispatch({ type: 'activate', ref: REF });
		await waitTick();
		harness.store.dispatch({ type: 'attachment_added', ref: REF, attachment: stored.attachment });
		harness.store.dispatch({ type: 'send', ref: REF, text: 'one', note: '(N)' });
		await waitTick();
		harness.store.dispatch({ type: 'turn_ended', ref: REF, costUsd: 0, text: '' });
		harness.store.dispatch({
			type: 'attachment_added',
			ref: REF,
			attachment: { ...stored.attachment, id: '0123456789abcdef/gone.txt' },
		});
		harness.store.dispatch({ type: 'send', ref: REF, text: 'two', note: '(N)' });
		await waitTick();

		expect(harness.fake.sent.slice(-2)).toEqual([
			`(N)\n\n${describeAttached([path])}\n\none`,
			'(N)\n\ntwo',
		]);
		harness.manager.stopAll();
	});

	it('pieces from the main are put together into a file its worker then finds', async () => {
		const harness = createAttachHarness();
		const id = '0123456789abcdef/shot.png';

		await harness.manager.handle({
			type: 'attachment_chunk',
			ref: REF,
			id,
			index: 0,
			total: 1,
			base64: Buffer.from('png').toString('base64'),
		});

		expect(resolveAttachment(harness.attachmentsDir, id)).not.toBeNull();
	});
});

describe('slash commands', () => {
	const REF = 'store-front/main';
	const REVIEW = { name: 'review', description: 'Review a change', argumentHint: '<pr>' };
	const SHIP = { name: 'ship', description: 'Ship it', argumentHint: '' };

	const createCommandHarness = (options: FakeQueryParams = {}) => {
		const store = new Store();
		store.dispatch({
			type: 'worktrees',
			worktrees: [{ ref: REF, label: REF, branch: '', cwd: '/w/main', dirs: [], isPinned: false }],
		});
		const fake = createFakeQuery({ commands: [REVIEW], ...options });
		const manager = new SessionManager({
			...connectStore(store),
			registryFile: join(mkdtempSync(join(tmpdir(), 'voiceos-mgr-cmd-')), 'sessions.json'),
			home: '/h',
			hasFolder: () => true,
			fetchOrientation: async () => '',
			runQuery: fake.runQuery,
		});
		store.onEffect(manager.handle);
		store.dispatch({ type: 'activate', ref: REF });

		return { store, manager, fake };
	};

	const noticesOf = (store: Store) =>
		store.state.sessions[REF]?.stream.flatMap((item) =>
			item.kind === 'notice' ? [item.text] : [],
		);

	it('listed as soon as it starts, before any words (the CLI says init only with them)', async () => {
		const harness = createCommandHarness({ isInitLate: true });
		await waitTick();

		expect(harness.fake.sent).toEqual([]);
		expect(harness.store.state.sessions[REF]?.commands).toEqual([REVIEW]);
		harness.manager.stopAll();
	});

	it('listed once it starts, and replaced when Claude Code pushes a new list', async () => {
		const harness = createCommandHarness();
		await waitTick();

		expect(harness.store.state.sessions[REF]?.commands).toEqual([REVIEW]);

		harness.fake.pushCommands([REVIEW, SHIP]);
		await waitTick();

		expect(harness.store.state.sessions[REF]?.commands).toEqual([REVIEW, SHIP]);
		harness.manager.stopAll();
	});

	it('/reload-plugins → reloaded, held on cache impact unless forced, and said in the stream', async () => {
		const harness = createCommandHarness({ holdReload: true });
		await waitTick();

		harness.store.dispatch({ type: 'reload_session', ref: REF, kind: 'plugins' });
		await waitTick();
		harness.store.dispatch({ type: 'reload_session', ref: REF, kind: 'plugins', force: true });
		await waitTick();

		expect(harness.fake.reloads).toEqual(['plugins:hold', 'plugins']);
		expect(noticesOf(harness.store)).toEqual([
			"Plugins not reloaded: it would change the session's tools and drop its cached context. Send /reload-plugins force to reload anyway.",
			'Plugins reloaded: 1 plugin, 1 command, 0 agents.',
		]);
		harness.manager.stopAll();
	});

	it('/reload-skills and /model → done live, said in the stream', async () => {
		const harness = createCommandHarness();
		await waitTick();

		harness.store.dispatch({ type: 'reload_session', ref: REF, kind: 'skills' });
		harness.store.dispatch({ type: 'set_model', ref: REF, model: 'opus' });
		await waitTick();

		expect(harness.fake.reloads).toEqual(['skills']);
		expect(harness.fake.models).toEqual(['opus']);
		expect(noticesOf(harness.store)).toEqual(['Skills reloaded: 1 skill.', 'Model: opus.']);
		// The chip follows the switch the session took.
		expect(harness.store.state.sessions[REF]?.model).toBe('opus');
		harness.manager.stopAll();
	});

	it("the models its Claude Code offers → on the session for the chip's menu, before any words", async () => {
		const harness = createCommandHarness({
			supportedModels: [
				{
					value: 'opus',
					resolvedModel: 'claude-opus-5-5',
					displayName: 'Opus 5.5',
					description: 'For complex work',
				},
				{ value: 'claude-fable-5-1', displayName: 'Fable 5.1', description: 'Toughest challenges' },
			],
		});
		await waitTick();

		expect(harness.store.state.sessions[REF]?.models).toEqual([
			{
				id: 'opus',
				resolved: 'claude-opus-5-5',
				name: 'Opus 5.5',
				description: 'For complex work',
			},
			{ id: 'claude-fable-5-1', name: 'Fable 5.1', description: 'Toughest challenges' },
		]);
		harness.manager.stopAll();
	});

	it('a long list or an oversized row → capped to what a remote snapshot accepts', async () => {
		const long = 'x'.repeat(300);
		const harness = createCommandHarness({
			supportedModels: [
				{ value: long, displayName: 'Too long an id', description: '' },
				{ value: 'odd', resolvedModel: long, displayName: 'Too long a model', description: '' },
				...Array.from({ length: 60 }, (_, index) => ({
					value: `model-${index}`,
					displayName: long,
					description: long,
				})),
			],
		});
		await waitTick();

		const models = harness.store.state.sessions[REF]?.models ?? [];

		expect(models).toHaveLength(50);
		expect(models[0]?.id).toBe('model-0');
		expect(models.every((row) => row.name.length <= 200 && row.description.length <= 200)).toBe(
			true,
		);
		harness.manager.stopAll();
	});

	it('listing the models fails → the session still runs, with no list', async () => {
		const harness = createCommandHarness({ modelsError: new Error('unsupported') });
		await waitTick();

		harness.store.dispatch({ type: 'send', ref: REF, text: 'hello' });
		await waitTick();
		await waitTick();

		// The turn ran and ended: the context meter read it.
		expect(harness.store.state.sessions[REF]?.context?.used).toBe(1000);
		expect(harness.store.state.sessions[REF]?.status).toBe('idle');
		expect(harness.store.state.sessions[REF]?.models).toBeUndefined();
		harness.manager.stopAll();
	});

	it('the "default" row → the SDK\'s own default (no id), said as default', async () => {
		const harness = createCommandHarness();
		await waitTick();

		harness.store.dispatch({ type: 'set_model', ref: REF, model: 'default' });
		await waitTick();

		expect(harness.fake.models).toEqual(['(default)']);
		expect(harness.store.state.sessions[REF]?.model).toBe('default');
		harness.manager.stopAll();
	});

	it('a reload that applies, and a skills reload, refresh the menu', async () => {
		const harness = createCommandHarness({ reloadedCommands: [REVIEW, SHIP] });
		await waitTick();

		harness.store.dispatch({ type: 'reload_session', ref: REF, kind: 'plugins', force: true });
		await waitTick();

		expect(harness.store.state.sessions[REF]?.commands).toEqual([REVIEW, SHIP]);

		const skills = createCommandHarness({ reloadedCommands: [SHIP] });
		await waitTick();
		skills.store.dispatch({ type: 'reload_session', ref: REF, kind: 'skills' });
		await waitTick();

		expect(skills.store.state.sessions[REF]?.commands).toEqual([SHIP]);
		harness.manager.stopAll();
		skills.manager.stopAll();
	});

	it('a reload or a model that fails → said in the stream, never thrown', async () => {
		const harness = createCommandHarness({ controlError: new Error('boom') });
		await waitTick();

		const before = harness.store.state.sessions[REF]?.model;

		harness.store.dispatch({ type: 'reload_session', ref: REF, kind: 'plugins', force: true });
		harness.store.dispatch({ type: 'set_model', ref: REF, model: 'opus' });
		await waitTick();

		expect(noticesOf(harness.store)).toEqual([
			'Could not reload plugins: Error: boom',
			'Could not switch to opus: Error: boom',
		]);
		// A refused switch never moves the chip.
		expect(harness.store.state.sessions[REF]?.model).toBe(before);
		harness.manager.stopAll();
	});

	it("rows sharing a name → Claude Code's own kept; long lists and texts cut", async () => {
		const mine = { name: 'review', description: 'Mine', argumentHint: '' };
		const builtin = { name: 'review', description: 'Built in', argumentHint: '', builtin: true };
		const many = Array.from({ length: 320 }, (_, index) => ({
			name: `c${index}`,
			description: 'd'.repeat(250),
			argumentHint: 'h'.repeat(100),
		}));
		const harness = createCommandHarness({ commands: [mine, builtin, ...many] });
		await waitTick();

		const listed = harness.store.state.sessions[REF]?.commands ?? [];

		expect(listed.filter((command) => command.name === 'review')).toEqual([
			{ name: 'review', description: 'Built in', argumentHint: '' },
		]);
		expect(listed).toHaveLength(300);
		expect(listed[1]?.description).toHaveLength(200);
		expect(listed[1]?.argumentHint).toHaveLength(80);
		harness.manager.stopAll();
	});
});

describe('sessions asking sessions', () => {
	const STORE = 'store-front/main';
	const CHECKOUT = 'checkout-api/main';

	const createPeerHarness = (
		sideReply: unknown[] = [],
		dirs: Partial<Record<'root', string>> = {},
	) => {
		const store = new Store();
		const root = dirs.root;
		const fake = createFakeQuery({ sideReply, holdTurns: true });
		const options: Record<string, unknown>[] = [];
		const runQuery = ((call: { options: Record<string, unknown> }) => {
			options.push(call.options);

			return (fake.runQuery as unknown as (call: unknown) => unknown)(call);
		}) as typeof fake.runQuery;
		const worktree = (ref: string) => ({
			ref,
			label: ref,
			branch: '',
			cwd: root ? join(root, ref.replace(/\//g, '_')) : `/w/${ref}`,
			dirs: [],
			isPinned: false,
		});

		store.dispatch({ type: 'worktrees', worktrees: [worktree(STORE), worktree(CHECKOUT)] });

		const manager = new SessionManager({
			...connectStore(store),
			registryFile: join(mkdtempSync(join(tmpdir(), 'voiceos-mgr-')), 'sessions.json'),
			home: '/h',
			hasFolder: () => true,
			fetchOrientation: () => Promise.resolve('## crew'),
			runQuery,
			...(root
				? {
						attachmentsDir: join(root, 'attachments'),
						mediaDir: join(root, 'media'),
						secretsDir: join(root, 'secrets'),
					}
				: {}),
		});

		store.onEffect(manager.handle);

		return { store, manager, fake, options };
	};

	it('every session gets the tools, allowed without asking; its forks declare the same tools', async () => {
		const harness = createPeerHarness([
			{ type: 'assistant', message: { content: [{ type: 'text', text: 'Five.' }] } },
			{ type: 'result', subtype: 'success' },
		]);

		harness.store.dispatch({ type: 'activate', ref: CHECKOUT });
		await waitTick();
		harness.store.dispatch({ type: 'send', ref: CHECKOUT, text: 'work' });
		await waitTick();
		harness.manager.handle({
			type: 'session_fork',
			ref: CHECKOUT,
			id: 'r1',
			fromLabel: STORE,
			question: 'q',
		});
		await waitTick();

		const [session, fork] = harness.options;

		expect(Object.keys((session?.mcpServers as object) ?? {})).toEqual(['voiceos']);
		expect(session?.allowedTools).toEqual(PEER_ALLOWED_TOOLS);
		expect(Object.keys((fork?.mcpServers as object) ?? {})).toEqual(['voiceos']);
		expect(fork?.allowedTools).toBeUndefined();
		harness.manager.stopAll();
	});

	it("a copy answers another session's ask and the main hears it settled", async () => {
		const harness = createPeerHarness([
			{ type: 'assistant', message: { content: [{ type: 'text', text: 'Five tries.' }] } },
			{ type: 'result', subtype: 'success' },
		]);
		const settled: unknown[] = [];

		harness.store.subscribe((stamped) => {
			if (stamped.input.type === 'session_fork_settled') {
				settled.push(stamped.input);
			}
		});
		harness.store.dispatch({ type: 'activate', ref: CHECKOUT });
		await waitTick();
		harness.store.dispatch({ type: 'send', ref: CHECKOUT, text: 'work' });
		await waitTick();
		harness.manager.handle({
			type: 'session_fork',
			ref: CHECKOUT,
			id: 'r1',
			fromLabel: STORE,
			question: 'q',
		});
		await waitTick();

		expect(settled).toEqual([
			{
				type: 'session_fork_settled',
				ref: CHECKOUT,
				id: 'r1',
				status: 'answered',
				answer: 'Five tries.',
				files: [],
				read: [],
			},
		]);
		harness.manager.stopAll();
	});

	it("the copy's steps reach the main as they happen, for the asked session and the request, before it settles", async () => {
		const harness = createPeerHarness([
			{
				type: 'assistant',
				message: {
					content: [
						{ type: 'text', text: 'Looking.' },
						{ type: 'tool_use', id: 't1', name: 'Grep', input: { pattern: 'MAX' } },
					],
				},
			},
			{ type: 'assistant', message: { content: [{ type: 'text', text: 'Five tries.' }] } },
			{ type: 'result', subtype: 'success' },
		]);
		const seen: { type: string; ref?: string; id?: string }[] = [];

		harness.store.subscribe((stamped) => {
			if (
				stamped.input.type === 'session_fork_item' ||
				stamped.input.type === 'session_fork_settled'
			) {
				seen.push(stamped.input);
			}
		});
		harness.store.dispatch({ type: 'activate', ref: CHECKOUT });
		await waitTick();
		harness.store.dispatch({ type: 'send', ref: CHECKOUT, text: 'work' });
		await waitTick();
		harness.manager.handle({
			type: 'session_fork',
			ref: CHECKOUT,
			id: 'r1',
			fromLabel: STORE,
			question: 'q',
		});
		await waitTick();

		expect(seen.map((input) => [input.type, input.ref, input.id])).toEqual([
			['session_fork_item', CHECKOUT, 'r1'],
			['session_fork_item', CHECKOUT, 'r1'],
			['session_fork_settled', CHECKOUT, 'r1'],
		]);
		harness.manager.stopAll();
	});

	it('a target that is not running → failed at once, no copy', async () => {
		const harness = createPeerHarness();
		const settled: unknown[] = [];

		harness.store.subscribe((stamped) => {
			if (stamped.input.type === 'session_fork_settled') {
				settled.push(stamped.input);
			}
		});
		harness.manager.handle({
			type: 'session_fork',
			ref: CHECKOUT,
			id: 'r1',
			fromLabel: STORE,
			question: 'q',
		});
		await waitTick();

		expect(settled).toMatchObject([{ status: 'failed', answer: 'it is not running' }]);
		expect(harness.fake.forks).toEqual([]);
	});
});

describe('sessions asking sessions: files and secrets on this machine', () => {
	const STORE = 'store-front/main';
	const CHECKOUT = 'checkout-api/main';

	const setup = (sideReply: unknown[] = []) => {
		const root = mkdtempSync(join(tmpdir(), 'voiceos-peer-files-'));
		const checkoutDir = join(root, 'checkout-api_main');
		const store = new Store();
		const fake = createFakeQuery({ sideReply, holdTurns: true });
		const settled: unknown[] = [];

		mkdirSync(checkoutDir, { recursive: true });
		mkdirSync(join(root, 'store-front_main'), { recursive: true });
		writeFileSync(join(checkoutDir, 'schema.sql'), 'create table orders();');
		writeFileSync(join(checkoutDir, '.env'), 'STRIPE_KEY=x');
		store.dispatch({
			type: 'worktrees',
			worktrees: [STORE, CHECKOUT].map((ref) => ({
				ref,
				label: ref,
				branch: '',
				cwd: join(root, ref.replace(/\//g, '_')),
				dirs: [],
				isPinned: false,
			})),
		});
		store.subscribe((stamped) => {
			if (
				stamped.input.type === 'session_fork_settled' ||
				stamped.input.type === 'secret_transferred'
			) {
				settled.push(stamped.input);
			}
		});

		const manager = new SessionManager({
			...connectStore(store),
			registryFile: join(root, 'sessions.json'),
			home: '/h',
			hasFolder: () => true,
			fetchOrientation: () => Promise.resolve(''),
			runQuery: fake.runQuery,
			attachmentsDir: join(root, 'attachments'),
			mediaDir: join(root, 'media'),
			secretsDir: join(root, 'secrets'),
		});

		store.onEffect(manager.handle);

		return { root, store, manager, settled };
	};

	it('the copy hands over a file and a secret → the file goes, the secret is refused and said so', async () => {
		const harness = setup([
			{
				type: 'assistant',
				message: { content: [{ type: 'text', text: 'Here it is.\nFILES:\n- schema.sql\n- .env' }] },
			},
			{ type: 'result', subtype: 'success' },
		]);

		harness.store.dispatch({ type: 'activate', ref: CHECKOUT });
		await waitTick();
		harness.store.dispatch({ type: 'send', ref: CHECKOUT, text: 'work' });
		await waitTick();
		harness.manager.handle({
			type: 'session_fork',
			ref: CHECKOUT,
			id: 'r1',
			fromLabel: STORE,
			question: 'q',
		});
		await waitTick();

		expect(harness.settled).toMatchObject([
			{
				status: 'answered',
				answer: 'Here it is.\n\n(Not handed over: .env looks like a secret; use request_secret.)',
				files: [{ name: 'schema.sql' }],
			},
		]);
		harness.manager.stopAll();
	});

	it('a secret it cannot read, or with no way to send it → not copied, and why', () => {
		const harness = setup();

		harness.manager.handle({
			type: 'secret_transfer',
			ref: CHECKOUT,
			id: 's1',
			what: 'NOPE',
			toRef: STORE,
		});

		expect(harness.settled).toEqual([
			{
				type: 'secret_transferred',
				ref: CHECKOUT,
				id: 's1',
				path: null,
				reason: "NOPE is not in the session's .env files",
			},
		]);
	});

	it('a session that stops takes its secret copies with it', async () => {
		const harness = setup();
		const copy = writeSecretFile({
			dir: join(harness.root, 'secrets'),
			ref: STORE,
			id: 'r1',
			name: 'STRIPE_KEY.env',
			bytes: Buffer.from('x'),
		});

		harness.store.dispatch({ type: 'activate', ref: STORE });
		await waitTick();
		harness.manager.handle({ type: 'worker_stop', ref: STORE });
		await waitTick();

		expect(existsSync(copy)).toBe(false);
	});
});

describe('a task session', () => {
	const STORE = 'store-front/main';
	const TASK = `${STORE}#3`;
	const SCRATCH = '/h/.crew/tasks/scratch/a1b2c3';
	const HOOK = JSON.parse(
		readFileSync(
			join(import.meta.dir, '..', '..', 'test', 'fixtures', 'shared', 'task-hook.json'),
			'utf8',
		),
	) as { env: string; commands: Record<string, string[]>; create_input: Record<string, unknown> };
	const claimed = {
		ref: TASK,
		id: 'a1b2c3',
		n: 3,
		title: 'Fix the cart total',
		status: 'working',
		budget: { limit: 5, spent: 1.25 },
		rounds: { count: 1 },
		created: '2026-10-02T09:30:00Z',
		updated: '2026-10-02T09:30:00Z',
	};

	const RUN = { id: 'r1', owner: 4242, started: '2026-10-02T09:30:00Z' };

	type CrewAnswer = { code: number; stdout: string; stderr: string };

	interface TaskHarnessParams extends FakeQueryParams {
		refuse?: boolean;
		budget?: { limit?: number; spent: number };
		// Answers crew instead of the default when it returns one (a held or refused call).
		answer?: (args: string[]) => Promise<CrewAnswer> | CrewAnswer | undefined;
		workdir?: CrewAnswer;
		registry?: Record<string, unknown>;
		// The task asks to start from its main session's conversation (crew's fork_main).
		forkMain?: boolean;
		// The main session's conversation, as this machine's registry has it.
		mainSession?: string;
		changelog?: ChangelogRecorder;
	}

	const createTaskHarness = ({
		refuse = false,
		budget = claimed.budget,
		answer,
		workdir = { code: 0, stdout: `${SCRATCH}\n`, stderr: '' },
		registry,
		forkMain = false,
		mainSession,
		costUsd = 0.4,
		changelog,
		...query
	}: TaskHarnessParams = {}) => {
		const listed = { ...claimed, ...(forkMain ? { fork_main: true } : {}) };
		const root = join(mkdtempSync(join(tmpdir(), 'voiceos-task-')), 'store-front', 'main');
		const store = new Store();
		const crewCalls: string[][] = [];
		const hookCalls: { args: string[]; stdin: string; env: Record<string, string | undefined> }[] =
			[];

		// Each claim crew gives is a new run: r1, r2, …
		let runs = 0;

		const runCrew: CrewRunner = async (args) => {
			crewCalls.push(args);

			const answered = await answer?.(args);

			if (answered) {
				return answered;
			}

			if (args[1] === 'start' && refuse) {
				return {
					code: 1,
					stdout: '',
					stderr: 'Error: task 3 not started: its budget is spent ($5.00 of $5.00)\n',
				};
			}

			if (args[1] === 'start') {
				runs++;

				return {
					code: 0,
					stdout: JSON.stringify({ ...listed, budget, run: { ...RUN, id: `r${runs}` } }),
					stderr: '',
				};
			}

			return {
				code: 0,
				stdout: args[1] === 'show' ? JSON.stringify({ ...listed, budget }) : '',
				stderr: '',
			};
		};

		const fake = createFakeQuery({ costUsd, ...query });
		const options: Record<string, unknown>[] = [];
		const runQuery = ((call: { options: Record<string, unknown> }) => {
			options.push(call.options);

			return (fake.runQuery as unknown as (call: unknown) => unknown)(call);
		}) as typeof fake.runQuery;
		const registryFile = join(mkdtempSync(join(tmpdir(), 'voiceos-mgr-')), 'sessions.json');

		if (registry || mainSession) {
			writeFileSync(
				registryFile,
				JSON.stringify({
					...(registry ? { [TASK]: registry } : {}),
					...(mainSession ? { [STORE]: { sessionId: mainSession, updatedAt: '' } } : {}),
				}),
			);
		}

		store.dispatch({
			type: 'worktrees',
			worktrees: [
				{
					ref: STORE,
					label: STORE,
					branch: '',
					cwd: '/w/store-front',
					dirs: [],
					isPinned: false,
					root,
					tasks: [{ ...claimed, status: 'not_started', rounds: { count: 0 } }] as never,
				},
			],
		});

		const released: string[] = [];

		store.subscribe((stamped) => {
			if (stamped.input.type === 'task_released') {
				released.push(stamped.input.ref);
			}
		});

		const manager = new SessionManager({
			...connectStore(store),
			registryFile,
			home: '/h',
			hasFolder: () => true,
			fetchOrientation: () => Promise.resolve('## crew'),
			runQuery,
			runCrew,
			ownerPid: 4242,
			releaseRetryMs: [0, 0],
			...(changelog ? { changelog } : {}),
			spawnHook: async (args, { stdin, env }) => {
				hookCalls.push({ args, stdin, env });

				return workdir;
			},
		});

		store.onEffect(manager.handle);

		return { store, manager, fake, options, crewCalls, hookCalls, root, registryFile, released };
	};

	const spends = (calls: string[][]) =>
		calls.filter((args) => args[1] === 'set' && args[3]?.startsWith('--spent-run='));
	const isStop = (args: string[]) => args[1] === 'stop';
	const ATTACHED = ['task', 'set', TASK, '--attached=4242'];
	const DETACHED = ['task', 'set', TASK, '--detached'];

	it('started → claimed for this process, then crew makes its copy and its Claude starts there, never in the real checkouts', async () => {
		const harness = createTaskHarness();

		harness.store.dispatch({ type: 'task_start', ref: TASK });
		await waitTick();

		expect(harness.crewCalls[0]).toEqual(['task', 'start', TASK, '--owner=4242', '--json']);
		// The WorktreeCreate hook's own command, asked before Claude runs.
		expect(harness.hookCalls[0]?.args).toEqual(HOOK.commands.WorktreeCreate);
		expect(harness.hookCalls[0]?.stdin).toBe('{}');
		expect(harness.hookCalls[0]?.env[HOOK.env]).toBe(TASK);
		expect(harness.fake.started).toEqual([SCRATCH]);

		const [opened] = harness.options;
		const env = (opened?.env ?? {}) as Record<string, string>;

		expect(env.CREW_TASK).toBe(TASK);
		expect(env.CREW_REF).toBe(STORE);
		expect(opened?.maxBudgetUsd).toBe(3.75);
		expect(Object.keys((opened?.hooks as object) ?? {}).sort()).toEqual([
			'PreToolUse',
			'WorktreeCreate',
			'WorktreeRemove',
		]);
		expect(harness.fake.prompts[0]).not.toContain('EnterWorktree');
		expect(harness.fake.prompts[0]).toContain('the folder you start in');
		expect(harness.fake.sent[0]).toBe('Task #3: Fix the cart total');
		harness.manager.stopAll();
	});

	it('a repo-less workstream → crew answers its own folder, made when it is new, and it starts there', async () => {
		const folder = join(mkdtempSync(join(tmpdir(), 'voiceos-task-')), 'notes');
		const harness = createTaskHarness({ workdir: { code: 0, stdout: `${folder}\n`, stderr: '' } });

		harness.store.dispatch({ type: 'task_start', ref: TASK });
		await waitTick();

		expect(harness.fake.started).toEqual([folder]);
		expect(existsSync(folder)).toBe(true);
		harness.manager.stopAll();
	});

	it('crew cannot make its copy → no Claude runs, the session says why, and the claim is released', async () => {
		const harness = createTaskHarness({
			workdir: { code: 1, stdout: '', stderr: 'Error: store-api: checkout missing\n' },
		});

		harness.store.dispatch({ type: 'task_start', ref: TASK });
		await waitTick();

		expect(harness.fake.started).toEqual([]);
		expect(harness.store.state.sessions[TASK]?.status).toBe('stopped');
		expect(harness.store.state.sessions[TASK]?.stream.at(-1)).toMatchObject({
			kind: 'notice',
			text: 'Not started: crew could not make its copy: store-api: checkout missing',
		});
		// Its own claim, by the run crew gave it: never another's.
		expect(harness.crewCalls.at(-1)).toEqual(['task', 'stop', TASK, '--run=r1']);
		expect(harness.released).toEqual([TASK]);
	});

	it("each turn's total → crew task set --spent-run from the running total, released between turns and claimed again (--resume, no round) by the next words; stopped, its session marked closed and nothing left to release", async () => {
		// Totals 0.4, 0.8: the SDK's running total for the query.
		const harness = createTaskHarness({ costUsd: 0.4 });

		harness.store.dispatch({ type: 'task_start', ref: TASK });
		await waitTick();
		harness.store.dispatch({ type: 'send', ref: TASK, text: 'and the tests' });
		await waitTick();
		harness.store.dispatch({ type: 'task_stop', ref: TASK });
		await waitTick();

		expect(harness.crewCalls.slice(1)).toEqual([
			ATTACHED,
			['task', 'set', TASK, '--spent-run=0.4'],
			['task', 'stop', TASK, '--idle', '--run=r1'],
			['task', 'start', TASK, '--owner=4242', '--resume', '--json'],
			['task', 'set', TASK, '--spent-run=0.4'],
			['task', 'stop', TASK, '--idle', '--run=r2'],
			DETACHED,
		]);
		expect(harness.store.state.sessions[TASK]?.status).toBe('stopped');
		// Only the release after its worker stopped is the one a close waits for.
		expect(harness.released).toEqual([TASK]);
	});

	it('a resumed conversation → its total goes on from the last run, and only what this run adds is its spend', async () => {
		const harness = createTaskHarness({
			costUsd: 0.4,
			resumedTotal: 2,
			registry: { sessionId: 's-old', updatedAt: '', costTotal: 2 },
		});

		harness.store.dispatch({ type: 'task_start', ref: TASK });
		await waitTick();
		harness.store.dispatch({ type: 'send', ref: TASK, text: 'and the tests' });
		await waitTick();

		// Each run counts from the total its claim started at: 2 → 2.4, then 2.4 → 2.8.
		expect(spends(harness.crewCalls)).toEqual([
			['task', 'set', TASK, '--spent-run=0.4'],
			['task', 'set', TASK, '--spent-run=0.4'],
		]);
		expect(loadRegistry(harness.registryFile)[TASK]?.costTotal).toBeCloseTo(2.8);
		harness.manager.stopAll();
	});

	it("a task's crew calls run in order: a slow spend holds the release, the next words' claim and the stop behind it; the words wait for their claim", async () => {
		const gate = Promise.withResolvers<CrewAnswer>();
		let isFirstSet = true;
		const harness = createTaskHarness({
			answer: (args) => {
				if (args[3]?.startsWith('--spent-run=') && isFirstSet) {
					isFirstSet = false;

					return gate.promise;
				}

				return undefined;
			},
		});

		harness.store.dispatch({ type: 'task_start', ref: TASK });
		await waitTick();
		harness.store.dispatch({ type: 'send', ref: TASK, text: 'and the tests' });
		await waitTick();
		harness.store.dispatch({ type: 'task_stop', ref: TASK });
		await waitTick();

		expect(harness.crewCalls.slice(1)).toEqual([
			ATTACHED,
			['task', 'set', TASK, '--spent-run=0.4'],
		]);

		// No claim yet: the words never reached Claude.
		expect(harness.fake.sent).not.toContain('and the tests');

		gate.resolve({ code: 0, stdout: '', stderr: '' });
		await waitTick();

		// Stopped before its claim was answered: the words never ran, and that claim is released.
		expect(harness.crewCalls.slice(1)).toEqual([
			ATTACHED,
			['task', 'set', TASK, '--spent-run=0.4'],
			['task', 'stop', TASK, '--idle', '--run=r1'],
			['task', 'start', TASK, '--owner=4242', '--resume', '--json'],
			DETACHED,
			['task', 'stop', TASK, '--run=r2'],
		]);
		expect(harness.fake.sent).not.toContain('and the tests');
	});

	it("a start stopped while crew claims, then started again → the stale claim's answer never releases the newer run", async () => {
		const gate = Promise.withResolvers<CrewAnswer>();
		let isFirstStart = true;
		const harness = createTaskHarness({
			answer: (args) => {
				if (args[1] === 'start' && isFirstStart) {
					isFirstStart = false;

					return gate.promise;
				}

				return undefined;
			},
		});

		harness.store.dispatch({ type: 'task_start', ref: TASK });
		await waitTick();
		harness.store.dispatch({ type: 'task_stop', ref: TASK });
		harness.store.dispatch({ type: 'task_start', ref: TASK });
		await waitTick();
		gate.resolve({ code: 0, stdout: JSON.stringify(claimed), stderr: '' });
		await waitTick();

		// Only the newer run's own release once its turn ended idle: never the stale start's.
		expect(harness.crewCalls.filter(isStop)).toEqual([
			['task', 'stop', TASK, '--idle', '--run=r1'],
		]);
		expect(harness.manager.listRunning()).toEqual([TASK]);
		// The newer run keeps its record: its turns' spend still goes to crew.
		expect(spends(harness.crewCalls)).toEqual([['task', 'set', TASK, '--spent-run=0.4']]);
		harness.manager.stopAll();
	});

	it('crew refuses the release → tried again; still refused, the next start releases first', async () => {
		let refusals = 5;
		const harness = createTaskHarness({
			holdTurns: true,
			answer: (args) =>
				isStop(args) && refusals-- > 0
					? { code: 1, stdout: '', stderr: 'Error: task file locked\n' }
					: undefined,
		});

		harness.store.dispatch({ type: 'task_start', ref: TASK });
		await waitUntil(() => harness.fake.started.length > 0);
		harness.store.dispatch({ type: 'task_stop', ref: TASK });
		await waitUntil(() => harness.released.length > 0);

		// Three tries (two retries), all refused: the claim is left, and said released anyway.
		expect(harness.crewCalls.filter(isStop)).toHaveLength(3);
		expect(harness.released).toEqual([TASK]);

		harness.crewCalls.length = 0;
		refusals = 0;
		// Words start it again, with a claim.
		harness.store.dispatch({ type: 'send', ref: TASK, text: 'go on' });
		await waitUntil(() => harness.crewCalls.length >= 2);

		// The claim it left, by its run; then a fresh run (a new start counts a round).
		expect(harness.crewCalls.slice(0, 2)).toEqual([
			['task', 'stop', TASK, '--run=r1'],
			['task', 'start', TASK, '--owner=4242', '--json'],
		]);
		harness.manager.stopAll();
	});

	it('crew refuses the release once → the retry releases it', async () => {
		let refusals = 1;
		const harness = createTaskHarness({
			holdTurns: true,
			answer: (args) =>
				isStop(args) && refusals-- > 0
					? { code: 1, stdout: '', stderr: 'Error: task file locked\n' }
					: undefined,
		});

		harness.store.dispatch({ type: 'task_start', ref: TASK });
		await waitUntil(() => harness.fake.started.length > 0);
		harness.store.dispatch({ type: 'task_stop', ref: TASK });
		await waitUntil(() => harness.released.length > 0);
		harness.crewCalls.length = 0;
		harness.store.dispatch({ type: 'send', ref: TASK, text: 'go on' });
		await waitUntil(() => harness.crewCalls.length > 0);

		// Released on the retry: the next start claims at once.
		expect(harness.crewCalls[0]).toEqual(['task', 'start', TASK, '--owner=4242', '--json']);
		harness.manager.stopAll();
	});

	it('crew refuses the start (a limit) → no Claude runs, and the task session says why', async () => {
		const harness = createTaskHarness({ refuse: true });

		harness.store.dispatch({ type: 'task_start', ref: TASK });
		await waitTick();

		expect(harness.fake.started).toEqual([]);
		expect(harness.store.state.sessions[TASK]?.status).toBe('stopped');
		expect(harness.store.state.sessions[TASK]?.stream.at(-1)).toMatchObject({
			kind: 'notice',
			text: 'Not started: task 3 not started: its budget is spent ($5.00 of $5.00)',
		});
	});

	it('a budget with nothing left → never started uncapped: no Claude runs, the session says why, the claim released', async () => {
		const harness = createTaskHarness({ budget: { limit: 5, spent: 5 } });

		harness.store.dispatch({ type: 'task_start', ref: TASK });
		await waitTick();

		expect(harness.fake.started).toEqual([]);
		expect(harness.store.state.sessions[TASK]?.stream.at(-1)).toMatchObject({
			kind: 'notice',
			text: 'Not started: its budget is spent — raise it with crew task set --budget',
		});
		expect(harness.crewCalls.at(-1)).toEqual(['task', 'stop', TASK, '--run=r1']);
	});

	it('Claude Code stops a run at its budget → the task Needs you, saying why, after its spend; then stopped and released', async () => {
		const harness = createTaskHarness({ budgetStopOn: 'Fix the cart' });

		harness.store.dispatch({ type: 'task_start', ref: TASK });
		await waitTick();

		expect(harness.crewCalls.slice(1)).toEqual([
			ATTACHED,
			['task', 'set', TASK, '--spent-run=0.4'],
			['task', 'set', TASK, '--status=needs_you', `--summary=${BUDGET_STOP_SUMMARY}`],
			DETACHED,
			['task', 'stop', TASK, '--run=r1'],
		]);
		expect(harness.manager.listRunning()).toEqual([]);
		expect(harness.store.state.sessions[TASK]?.status).toBe('stopped');
	});

	it('closed while it runs → stopped, then crew closes it once its claim is released', async () => {
		const harness = createTaskHarness({ holdTurns: true });
		const closes: unknown[] = [];

		harness.store.onEffect((effect) => {
			if (effect.type === 'crew_task' && effect.command.type === 'task_close') {
				closes.push({ calls: harness.crewCalls.filter(isStop).length });
			}
		});
		harness.store.dispatch({ type: 'task_start', ref: TASK });
		await waitTick();
		harness.store.dispatch({ type: 'task_close', ref: TASK });

		expect(closes).toEqual([]);

		await waitTick();

		expect(harness.manager.listRunning()).toEqual([]);
		expect(closes).toEqual([{ calls: 1 }]);
	});

	// A task session over the fake crew: crew's own refusal of a close while the session is open,
	// the page's own close. answer: a call held or refused before the fake runs it.
	const createClosingHarness = ({
		answer,
		...params
	}: Omit<TaskHarnessParams, 'answer'> & {
		answer?: (args: string[]) => Promise<CrewAnswer | undefined> | CrewAnswer | undefined;
	} = {}) => {
		const crew = createFakeCrew({ seed: 'empty' });
		const local = crew.machines[LOCAL_MACHINE] as FakeMachine;

		local.tasks[STORE] = [
			{ ...(claimed as TaskInfo), status: 'not_started', rounds: { count: 0 } },
		];

		const harness = createTaskHarness({
			...params,
			answer: async (args) => (await answer?.(args)) ?? crew.runTaskArgv(args),
		});

		harness.store.onEffect(
			createTaskEffects({
				runSetupCommand: crew.runCrew,
				dispatch: (input) => harness.store.dispatch(input),
				listTools: async () => [],
			}),
		);

		const settle = async () => {
			for (let tick = 0; tick < 4; tick++) {
				await waitTick();
			}
		};

		return { harness, crew, task: () => local.tasks[STORE]?.[0], settle };
	};

	it("closed from the page while it runs → stopped and marked closed first, so crew's refusal of a close under an open session never meets it", async () => {
		const { harness, crew, task, settle } = createClosingHarness({ holdTurns: true });

		harness.store.dispatch({ type: 'task_start', ref: TASK });
		await waitTick();

		// Open in the server: crew itself would refuse a close now.
		expect(task()?.attached).toBe(4242);
		expect(await crew.runTaskArgv(['task', 'close', TASK])).toMatchObject({ code: 1 });

		harness.store.dispatch({ type: 'task_close', ref: TASK });
		await settle();

		expect(task()).toMatchObject({ closed: expect.any(String) });
		expect(task()?.attached).toBeUndefined();
		expect(task()?.run).toBeUndefined();
	});

	it('closed while its idle release is still on its way → the close waits for the release after its worker stopped, never the idle one', async () => {
		const gate = Promise.withResolvers<void>();
		const { harness, task, settle } = createClosingHarness({
			answer: async (args) => {
				if (args.includes('--idle')) {
					await gate.promise;
				}

				return undefined;
			},
		});

		harness.store.dispatch({ type: 'task_start', ref: TASK });
		await waitTick();
		harness.store.dispatch({ type: 'task_close', ref: TASK });
		await waitTick();
		gate.resolve();
		await settle();

		expect(task()).toMatchObject({ closed: expect.any(String) });
		expect(
			harness.store.state.sessions[TASK]?.stream.some(
				(item) => item.kind === 'notice' && item.text.includes('session open'),
			),
		).toBe(false);
	});

	it('crew refuses --detached once → tried again, and the close goes through', async () => {
		let refusals = 1;
		const { harness, task, settle } = createClosingHarness({
			holdTurns: true,
			answer: (args) =>
				args.includes('--detached') && refusals-- > 0
					? { code: 1, stdout: '', stderr: 'Error: task file locked\n' }
					: undefined,
		});

		harness.store.dispatch({ type: 'task_start', ref: TASK });
		await waitTick();
		harness.store.dispatch({ type: 'task_close', ref: TASK });
		await settle();

		expect(task()).toMatchObject({ closed: expect.any(String) });
	});

	it('crew keeps refusing --detached → the next start of that task clears the stale mark before marking it open again', async () => {
		let refusals = 3;
		const { harness, settle } = createClosingHarness({
			holdTurns: true,
			answer: (args) =>
				args.includes('--detached') && refusals-- > 0
					? { code: 1, stdout: '', stderr: 'Error: task file locked\n' }
					: undefined,
		});

		harness.store.dispatch({ type: 'task_start', ref: TASK });
		await waitTick();
		harness.store.dispatch({ type: 'task_stop', ref: TASK });
		await settle();
		harness.crewCalls.length = 0;
		harness.store.dispatch({ type: 'task_start', ref: TASK });
		await settle();

		const marks = harness.crewCalls.filter(
			(args) => args[3] === DETACHED[3] || args[3] === ATTACHED[3],
		);

		expect(marks.slice(0, 2)).toEqual([DETACHED, ATTACHED]);
		harness.manager.stopAll();
	});

	it('--detached still refused at the next start → tried once there, so its first words never wait out the retries', async () => {
		const { harness, settle } = createClosingHarness({
			holdTurns: true,
			answer: (args) =>
				args.includes('--detached')
					? { code: 1, stdout: '', stderr: 'Error: task file locked\n' }
					: undefined,
		});

		harness.store.dispatch({ type: 'task_start', ref: TASK });
		await waitTick();
		harness.store.dispatch({ type: 'task_stop', ref: TASK });
		await settle();
		harness.crewCalls.length = 0;
		harness.store.dispatch({ type: 'task_start', ref: TASK });
		await settle();

		const marks = harness.crewCalls.filter(
			(args) => args[3] === DETACHED[3] || args[3] === ATTACHED[3],
		);

		expect(marks.slice(0, 2)).toEqual([DETACHED, ATTACHED]);
		harness.manager.stopAll();
	});

	it("a send pushed but not read when a turn ends (Claude Code's queue says 0) → the claim stays until that send is answered too", async () => {
		const harness = createTaskHarness();

		harness.store.dispatch({ type: 'task_start', ref: TASK });
		await waitTick();
		harness.crewCalls.length = 0;

		void harness.manager.handle({ type: 'worker_send', ref: TASK, text: 'one' });
		void harness.manager.handle({ type: 'worker_send', ref: TASK, text: 'two' });
		await waitTick();

		// Both turns' spend under the claim, then one release.
		expect(harness.crewCalls.slice(1)).toEqual([
			['task', 'set', TASK, '--spent-run=0.4'],
			['task', 'set', TASK, '--spent-run=0.8'],
			['task', 'stop', TASK, '--idle', '--run=r2'],
		]);
		harness.manager.stopAll();
	});

	it('its turn ends idle → the claim released (--idle), so crew can close it; the next words claim again before Claude reads them', async () => {
		const gate = Promise.withResolvers<CrewAnswer>();
		let starts = 0;
		const harness = createTaskHarness({
			answer: (args) => (args[1] === 'start' && ++starts === 2 ? gate.promise : undefined),
		});

		harness.store.dispatch({ type: 'task_start', ref: TASK });
		await waitTick();

		expect(harness.crewCalls.at(-1)).toEqual(['task', 'stop', TASK, '--idle', '--run=r1']);
		// Between turns: no close waits on this release, its session is still open.
		expect(harness.released).toEqual([]);
		expect(harness.manager.listRunning()).toEqual([TASK]);

		harness.store.dispatch({ type: 'send', ref: TASK, text: 'and the tests' });
		await waitTick();

		expect(harness.crewCalls.at(-1)).toEqual([
			'task',
			'start',
			TASK,
			'--owner=4242',
			'--resume',
			'--json',
		]);
		expect(harness.fake.sent).not.toContain('and the tests');

		gate.resolve({
			code: 0,
			stdout: JSON.stringify({ ...claimed, run: { ...RUN, id: 'r2' } }),
			stderr: '',
		});
		await waitTick();

		expect(harness.fake.sent.at(-1)).toBe('and the tests');
		expect(harness.crewCalls.at(-1)).toEqual(['task', 'stop', TASK, '--idle', '--run=r2']);
		harness.manager.stopAll();
	});

	it('Claude Code answers two sends in one turn, nothing left queued → the claim is still released between turns', async () => {
		const harness = createTaskHarness({ foldOn: 'first' });

		harness.store.dispatch({ type: 'task_start', ref: TASK });
		await waitTick();
		harness.crewCalls.length = 0;

		void harness.manager.handle({ type: 'worker_send', ref: TASK, text: 'first this' });
		void harness.manager.handle({ type: 'worker_send', ref: TASK, text: 'then that' });
		await waitTick();

		expect(harness.fake.sent.slice(-2)).toEqual(['first this', 'then that']);
		// One turn for both sends: released all the same, so a close is not held by a claim nobody uses.
		expect(harness.crewCalls.filter(isStop)).toEqual([
			['task', 'stop', TASK, '--idle', '--run=r2'],
		]);
		expect(harness.manager.listRunning()).toEqual([TASK]);
		harness.manager.stopAll();
	});

	it("a stop for a task this manager never claimed → no crew task stop (the claim may be another run's); a waiting close still hears it released", async () => {
		const harness = createTaskHarness();

		harness.manager.handle({ type: 'worker_stop', ref: TASK });
		await waitTick();

		expect(harness.crewCalls).toEqual([]);
		expect(harness.released).toEqual([TASK]);
	});

	it('the next words refused their claim (a limit) → never sent; the session stops saying why', async () => {
		let starts = 0;
		const recorded: string[] = [];
		const harness = createTaskHarness({
			answer: (args) =>
				args[1] === 'start' && ++starts === 2
					? { code: 1, stdout: '', stderr: 'Error: task 3 not started: 3 runs, its limit\n' }
					: undefined,
			changelog: new ChangelogRecorder({
				run: async (_args, options) => {
					recorded.push(options?.stdin ?? '');

					return { code: 0, stdout: '{}', stderr: '' };
				},
				itemsWaitMs: 1,
			}),
		});

		harness.store.dispatch({ type: 'task_start', ref: TASK });
		await waitTick();
		harness.store.dispatch({ type: 'send', ref: TASK, text: 'and the tests' });
		await waitTick();

		expect(harness.fake.sent.join()).not.toContain('and the tests');
		expect(harness.manager.listRunning()).toEqual([]);
		// Nor in the changelog, which has the words that were
		expect(recorded.join()).toContain('Fix the cart total');
		expect(recorded.join()).not.toContain('and the tests');
		expect(harness.store.state.sessions[TASK]?.status).toBe('stopped');
	});

	it('continued with no words → crew only reads it, no claim; its first words claim the run', async () => {
		const harness = createTaskHarness();

		harness.store.dispatch({ type: 'task_start', ref: TASK });
		await waitTick();
		harness.store.dispatch({ type: 'task_stop', ref: TASK });
		await waitTick();
		harness.crewCalls.length = 0;

		// Its first run is behind it: a later start waits for the developer's words.
		harness.store.dispatch({ type: 'task_start', ref: TASK });
		await waitTick();

		// Its session is open all the same: crew refuses a close meanwhile.
		expect(harness.crewCalls).toEqual([['task', 'show', TASK, '--json'], ATTACHED]);
		expect(harness.manager.listRunning()).toEqual([TASK]);

		harness.store.dispatch({ type: 'send', ref: TASK, text: 'and the tests' });
		await waitTick();

		// A fresh run of this session: no --resume, its round counted.
		expect(harness.crewCalls.slice(2, 3)).toEqual([
			['task', 'start', TASK, '--owner=4242', '--json'],
		]);
		expect(harness.fake.sent.at(-1)).toBe('and the tests');
		harness.manager.stopAll();
	});

	it('its hooks run crew as the shared fixture says; an install is refused there, a plain command is not', async () => {
		const harness = createTaskHarness();

		harness.store.dispatch({ type: 'task_start', ref: TASK });
		await waitTick();

		const hooks = harness.options[0]?.hooks as Record<string, HookCallbackMatcher[]>;
		const signal = new AbortController().signal;
		const created = await hooks.WorktreeCreate?.[0]?.hooks[0]?.(
			HOOK.create_input as never,
			undefined,
			{ signal },
		);
		const hookCall = harness.hookCalls[1];

		expect(hookCall?.args).toEqual(HOOK.commands.WorktreeCreate);
		expect(JSON.parse(hookCall?.stdin ?? '{}')).toEqual(HOOK.create_input);
		expect(hookCall?.env[HOOK.env]).toBe(TASK);
		// The folder it already works in.
		expect(created).toEqual({
			hookSpecificOutput: { hookEventName: 'WorktreeCreate', worktreePath: SCRATCH },
		});

		const bash = (command: string) =>
			hooks.PreToolUse?.[0]?.hooks[0]?.(
				{ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command } } as never,
				undefined,
				{ signal },
			);

		expect(await bash('cd store-api && pnpm install')).toMatchObject({
			hookSpecificOutput: { permissionDecision: 'deny', permissionDecisionReason: IN_TASK_REFUSAL },
		});
		expect(await bash('git status')).toEqual({});
		harness.manager.stopAll();
	});

	it('its file edits stay in its copy and its shell out of the main checkout, on every task', async () => {
		const harness = createTaskHarness();

		harness.store.dispatch({ type: 'task_start', ref: TASK });
		await waitTick();

		const hooks = harness.options[0]?.hooks as Record<string, HookCallbackMatcher[]>;
		const signal = new AbortController().signal;

		const call = (tool_name: string, tool_input: Record<string, unknown>) => {
			const matcher = hooks.PreToolUse?.find((row) =>
				new RegExp(`^(?:${row.matcher})$`).test(tool_name),
			);

			return matcher?.hooks[0]?.(
				{ hook_event_name: 'PreToolUse', tool_name, tool_input } as never,
				undefined,
				{ signal },
			);
		};

		expect(await call('Write', { file_path: '/w/store-front/cart.ts' })).toMatchObject({
			hookSpecificOutput: {
				permissionDecision: 'deny',
				permissionDecisionReason: describeEditRefusal(SCRATCH, '/w/store-front/cart.ts'),
			},
		});
		expect(await call('Edit', { file_path: `${SCRATCH}/store-api/cart.ts` })).toEqual({});
		expect(await call('Bash', { command: 'cd /w/store-front && ls' })).toMatchObject({
			hookSpecificOutput: { permissionDecisionReason: MAIN_CHECKOUT_REFUSAL },
		});
		harness.manager.stopAll();
	});

	describe('started from its main session', () => {
		it("fork_main → the main session's conversation copied, /compact with the task and its copy first, then the task; the main's own untouched", async () => {
			const harness = createTaskHarness({ forkMain: true, mainSession: 's-main' });

			harness.store.dispatch({ type: 'task_start', ref: TASK });
			await waitTick();

			expect(harness.options[0]).toMatchObject({ resume: 's-main', forkSession: true });
			expect(harness.fake.sent[0]).toBe(
				buildForkCompact({ ref: TASK, title: 'Fix the cart total', folder: SCRATCH }),
			);
			expect(harness.fake.sent[0]).toStartWith('/compact ');
			expect(harness.fake.sent[0]).toContain(SCRATCH);
			expect(harness.fake.sent[1]).toBe('Task #3: Fix the cart total');
			// The fork's own conversation is the task's; the main session keeps its own.
			expect(loadRegistry(harness.registryFile)[TASK]?.sessionId).toBe('s-1');
			expect(loadRegistry(harness.registryFile)[STORE]?.sessionId).toBe('s-main');
			harness.manager.stopAll();
		});

		it('fork_main with no main conversation → a fresh start, said on its stream', async () => {
			const harness = createTaskHarness({ forkMain: true });

			harness.store.dispatch({ type: 'task_start', ref: TASK });
			await waitTick();

			expect(harness.options[0]?.forkSession).toBeUndefined();
			expect(harness.fake.sent).toEqual(['Task #3: Fix the cart total']);
			expect(
				harness.store.state.sessions[TASK]?.stream.some(
					(item) => item.kind === 'notice' && item.text === FORK_UNAVAILABLE_NOTICE,
				),
			).toBe(true);
			harness.manager.stopAll();
		});

		it('fork_main with a conversation of its own → it resumes that, never the main again', async () => {
			const harness = createTaskHarness({
				forkMain: true,
				mainSession: 's-main',
				registry: { sessionId: 's-own', updatedAt: '' },
			});

			harness.store.dispatch({ type: 'task_start', ref: TASK });
			await waitTick();

			expect(harness.options[0]).toMatchObject({ resume: 's-own' });
			expect(harness.options[0]?.forkSession).toBeUndefined();
			expect(harness.fake.sent.some((text) => text.startsWith('/compact'))).toBe(false);
			harness.manager.stopAll();
		});

		it('no fork_main → never the main session’s conversation', async () => {
			const harness = createTaskHarness({ mainSession: 's-main' });

			harness.store.dispatch({ type: 'task_start', ref: TASK });
			await waitTick();

			expect(harness.options[0]?.resume).toBeUndefined();
			expect(harness.fake.sent).toEqual(['Task #3: Fix the cart total']);
			harness.manager.stopAll();
		});

		it('the main conversation gone from Claude’s store → a fresh session, the words replayed', async () => {
			const harness = createTaskHarness({
				forkMain: true,
				mainSession: 's-main',
				failResume: true,
			});

			harness.store.dispatch({ type: 'task_start', ref: TASK });
			await waitTick();

			expect(harness.fake.started).toEqual([SCRATCH]);
			expect(harness.options.at(-1)?.resume).toBeUndefined();
			expect(harness.fake.sent.at(-1)).toBe('Task #3: Fix the cart total');
			expect(loadRegistry(harness.registryFile)[STORE]?.sessionId).toBe('s-main');
			harness.manager.stopAll();
		});
	});
});

describe('the Crew session', () => {
	const startBoth = async () => {
		const store = new Store();
		const fake = createFakeQuery();
		const runQuery: NonNullable<SessionManagerOptions['runQuery']> = fake.runQuery;
		const started = new Map<string, Options>();
		const manager = new SessionManager({
			...connectStore(store),
			registryFile: join(mkdtempSync(join(tmpdir(), 'voiceos-mgr-')), 'sessions.json'),
			home: '/h',
			hasFolder: () => true,
			fetchOrientation: async () => '',
			findClaude: () => '/h/.local/bin/claude',
			runQuery: (params) => {
				started.set(params.options?.env?.CREW_REF ?? '', params.options ?? {});

				return runQuery(params);
			},
		});

		store.onEffect(manager.handle);
		store.dispatch({
			type: 'worktrees',
			worktrees: [createSetupWorktree('/h'), worktree('store-front/main')],
		});
		store.dispatch({ type: 'activate', ref: 'store-front/main' });
		await waitTick();

		return { manager, crew: started.get('setup'), other: started.get('store-front/main') };
	};

	const toolsOf = async (options: Options | undefined): Promise<string[]> => {
		const server = options?.mcpServers?.voiceos as McpSdkServerConfigWithInstance;
		const [here, there] = InMemoryTransport.createLinkedPair();
		const client = new Client({ name: 'test', version: '1' });

		await Promise.all([server.instance.connect(there), client.connect(here)]);

		return (await client.listTools()).tools.map((tool) => tool.name);
	};

	it('it alone asks before a destructive crew command, once its Claude Code is known', async () => {
		const { manager, crew, other } = await startBoth();
		const matchers: HookCallbackMatcher[] = crew?.hooks?.PreToolUse ?? [];
		const [matcher] = matchers;
		const hook = matcher?.hooks[0] as HookCallback | undefined;
		const answer = await hook?.(
			{
				hook_event_name: 'PreToolUse',
				tool_name: 'Bash',
				tool_input: { command: 'crew rm store-front' },
			} as never,
			undefined,
			{ signal: new AbortController().signal },
		);

		expect(answer).toMatchObject({ hookSpecificOutput: { permissionDecision: 'ask' } });
		expect(other?.hooks).toBeUndefined();
		manager.stopAll();
	});

	describe('its conversation from an earlier release', () => {
		// briefed: what its registry entry says it was last told.
		const resumeCrew = async (briefed: string) => {
			const store = new Store();
			const fake = createFakeQuery();
			const registryFile = join(mkdtempSync(join(tmpdir(), 'voiceos-mgr-')), 'sessions.json');

			recordSession({ file: registryFile, ref: 'setup', sessionId: 's-1', briefing: briefed });
			const manager = new SessionManager({
				...connectStore(store),
				registryFile,
				home: '/h',
				hasFolder: () => true,
				fetchOrientation: async () => SETUP_ORIENTATION,
				runQuery: fake.runQuery,
			});

			store.onEffect(manager.handle);
			store.dispatch({ type: 'worktrees', worktrees: [createSetupWorktree('/h')] });
			await waitTick();
			store.dispatch({ type: 'send', ref: 'setup', text: 'add signals' });
			await waitTick();
			store.dispatch({ type: 'send', ref: 'setup', text: 'and start it' });
			await waitTick();
			manager.stopAll();

			return { sent: fake.sent, briefing: loadRegistry(registryFile).setup?.briefing };
		};

		it('told what Crew is now, once, though Chat’s own context is the one it has', async () => {
			const { sent, briefing } = await resumeCrew(BRIEFING_VERSION);

			expect(sent[0]).toContain('You are Setup');
			expect(sent[0]?.endsWith('add signals')).toBe(true);
			expect(sent[1]).toBe('and start it');
			expect(briefing).toBe(versionOf(appendVoiceContext(SETUP_ORIENTATION, SETUP_REF)));
		});

		it('told already → its words go as said', async () => {
			const { sent } = await resumeCrew(
				versionOf(appendVoiceContext(SETUP_ORIENTATION, SETUP_REF)),
			);

			expect(sent).toEqual(['add signals', 'and start it']);
		});
	});

	it('no Claude Code on this machine → what to install, and nothing started', async () => {
		const store = new Store();
		const fake = createFakeQuery();
		const manager = new SessionManager({
			...connectStore(store),
			registryFile: join(mkdtempSync(join(tmpdir(), 'voiceos-mgr-')), 'sessions.json'),
			home: '/h',
			hasFolder: () => true,
			fetchOrientation: async () => '',
			findClaude: () => null,
			runQuery: fake.runQuery,
		});

		store.onEffect(manager.handle);
		store.dispatch({ type: 'worktrees', worktrees: [createSetupWorktree('/h')] });
		await waitTick();

		expect(fake.started).toHaveLength(0);
		expect(store.state.sessions.setup).toMatchObject({
			status: 'stopped',
			error: expect.stringContaining('https://claude.ai/install.sh'),
			// Empty, so Crew's card still says how to install it, and what Crew is for after.
			stream: [],
		});
		manager.stopAll();
	});

	it('it reaches the other sessions, and never searches the home folder', async () => {
		const { manager, crew, other } = await startBoth();

		expect(await toolsOf(crew)).toEqual(['ask_session', 'request_secret', 'open_task']);
		expect(await toolsOf(other)).toContain('search_files');
		manager.stopAll();
	});

	it('the claude found at its start is the one it runs', async () => {
		const { manager, crew } = await startBoth();

		expect(crew?.pathToClaudeCodeExecutable).toBe('/h/.local/bin/claude');
		manager.stopAll();
	});
});
