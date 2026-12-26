import { describe, expect, it } from 'bun:test';
import type { Candidate } from './rules/candidates.js';
import type { ChoiceAnswer } from './rules/decide.js';
import type { ActionSpec, Args } from '../shared/os-protocol.js';
import { centreOf } from './rules/workspace-rules.js';
import type { JevClient } from './providers/jev.js';
import type { HaikuClient } from './providers/haiku.js';
import { commandOf } from './session/command.js';
import { Observer } from './observer.js';
import { ProviderKeyError } from './providers/provider-key.js';
import { SPOKEN } from './session/outcome.js';
import { WorkspaceSession } from './session/session.js';
import {
	action,
	deferred,
	type FakeTool,
	fakeBrowser,
	manifestOf,
	mutation,
	tick,
	until,
	view,
} from './test-support.js';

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
const addUser: ActionSpec = action({
	id: 'new_user',
	label: 'Add a new user',
	tool: 'new-user-form',
	args: {},
	params: { name: { type: 'text' }, role: { type: 'enum', options: ['admin', 'viewer'] } },
});
const disable: ActionSpec = action({
	id: 'disable',
	label: 'Disable Kofi',
	tool: 'update-user',
	placement: 'replace',
	args: { id: 'u_3' },
	confirm: 'Disable Kofi?',
});

const tell: ActionSpec = action({
	id: 'tell',
	label: 'Write a message',
	tool: 'message-draft',
	args: {},
	params: { message: { type: 'text', verbatim: true } },
});
const tellAbout: ActionSpec = action({
	id: 'tell_about',
	label: 'Write a message with a subject',
	tool: 'message-draft',
	args: {},
	params: { message: { type: 'text', verbatim: true }, subject: { type: 'text' } },
});

const tellAsking: ActionSpec = { ...tell, id: 'tell_asking', confirm: 'Send "{message}"?' };
const post: ActionSpec = action({
	id: 'post',
	label: 'Post a message to a channel',
	tool: 'message-draft',
	args: {},
	params: {
		channel: { type: 'enum', options: ['growth', 'ops'] },
		message: { type: 'text', verbatim: true },
	},
});

const answer = (choice: string, confidence = 0.95): ChoiceAnswer => ({
	choice,
	confidence,
	probabilities: { [choice]: confidence },
});

/** Jev that picks by a function of the request text; each call can be held. */
const fakeJev = (pick: (state: string) => string, hold?: () => Promise<void>): JevClient => ({
	ask: async (state) => {
		await hold?.();

		return { action: answer(pick(state)) };
	},
});

const fakeLlm = (
	fill: Args = {},
	hold?: () => Promise<void>,
	/** What the model points at as the text of a verbatim param */
	quoted: Args = {},
): HaikuClient & { fills: number; quotes: number; current: Args } => {
	const llm = {
		fills: 0,
		quotes: 0,
		current: {} as Args,
		quote: async () => {
			llm.quotes += 1;

			return quoted;
		},
		fill: async (request: { current: Args }) => {
			llm.fills += 1;
			llm.current = request.current;
			await hold?.();

			return fill;
		},
		reply: async () => 'Hello there.',
	};

	return llm;
};

const chat: ActionSpec = action({
	id: 'chat',
	label: 'Message the team',
	tool: 'message-draft',
	placement: 'beside',
	args: {},
	params: { message: { type: 'text', verbatim: true, dictate: true } },
});

const tools: Record<string, FakeTool> = {
	'users-table': () => view({ title: 'Admins', actions: [disable, chat] }),
	overview: () => view({ title: 'Overview', text: 'Deploy started.\nDeploy finished.' }),
	'new-user-form': (args) => view({ title: 'New user', context: args }),
	'update-user': () => mutation({ status: 'done', speech: 'Disabled.' }),
	'message-draft': (args) => view({ title: 'Draft', context: args }),
};

const setup = async (jev: JevClient, llm: HaikuClient = fakeLlm(), canTalk = true) => {
	const session = new WorkspaceSession({ id: 's1' });
	const browser = fakeBrowser(session, tools);
	await session.perform({
		type: 'hello',
		manifest: manifestOf(
			{
				'users-table': 'view',
				overview: 'view',
				'new-user-form': 'view',
				'update-user': 'mutation',
				'message-draft': 'view',
			},
			[admins, overview, addUser, tell, tellAbout, tellAsking, post],
		),
	});
	const observer = new Observer({
		session,
		jev,
		haiku: llm,
		confMin: 0.6,
		canTalk: () => canTalk,
		compose: () => true,
	});

	return { session, browser, observer };
};

const keyFor = (state: string): string =>
	state.includes('overview') ? 'root.overview' : 'root.admins';

describe('with a voice key missing', () => {
	const silent = async () => {
		let asks = 0;
		const llm = fakeLlm();
		const made = await setup(
			fakeJev((state) => {
				asks += 1;

				return keyFor(state);
			}),
			llm,
			false,
		);

		return { ...made, asked: () => asks + llm.fills + llm.quotes };
	};

	it('typed → what is needed; heard → let go; early → superseded; no provider is asked', async () => {
		const { observer, asked } = await silent();
		const typed = await observer.say({ text: 'show me the admins', source: 'typed' });
		const heard = await observer.say({ text: 'show me the admins', source: 'transcript' });
		const early = await observer.sayEarly('show me the admins', 'e1');

		expect(typed.speech).toBe(SPOKEN.needsKeys);
		expect(heard.speech).not.toBe(SPOKEN.needsKeys);
		expect(heard.status).toBe('captured');
		expect(early.status).toBe('superseded');
		expect(asked()).toBe(0);
	});
});

describe('Observer.say', () => {
	it('a typed request → Jev picks, the session executes, the page gets thinking then speaking', async () => {
		const { session, browser, observer } = await setup(fakeJev(keyFor));

		const outcome = await observer.say({ text: 'show me the admins', source: 'typed' });

		expect(outcome.status).toBe('done');
		expect(centreOf(session.state)[0]?.tool).toBe('users-table');
		expect(
			browser.sent.filter((m) => m.type === 'turn').map((m) => (m.type === 'turn' ? m.phase : '')),
		).toEqual(['thinking', 'speaking']);
	});

	it.each([
		['Jev', 'jev'],
		['Haiku', 'llm'],
	] as const)(
		'a newer request while the older one waits on %s → the older one never runs a tool',
		async (_name, where) => {
			const gate = deferred<void>();
			let first = true;

			const hold = async () => {
				if (first) {
					first = false;
					await gate.promise;
				}
			};

			const jev = fakeJev(
				(s) => (s.includes('add') ? 'root.new_user' : 'root.overview'),
				where === 'jev' ? hold : undefined,
			);
			const llm = fakeLlm({ name: 'Hugo', role: 'viewer' }, where === 'llm' ? hold : undefined);
			const { browser, observer } = await setup(jev, llm);

			const older = observer.say({ text: 'add Hugo as a viewer', source: 'typed' });
			await until(() => !first);
			const newer = await observer.say({ text: 'give me an overview', source: 'typed' });
			gate.resolve();
			const olderOutcome = await older;

			expect(newer.status).toBe('done');
			expect(olderOutcome.status).toBe('superseded');
			expect(browser.calls.map((c) => c.tool)).toEqual(['overview']);
		},
	);

	it('a tool already dispatched when a newer request arrives → committed: its result applies, then the newer one runs', async () => {
		const gate = deferred<void>();
		const slowTools = {
			...tools,
			'users-table': async () => {
				await gate.promise;

				return view({ title: 'Admins' });
			},
		};
		const session = new WorkspaceSession({ id: 's1' });
		const browser = fakeBrowser(session, slowTools);
		await session.perform({
			type: 'hello',
			manifest: manifestOf({ 'users-table': 'view', overview: 'view' }, [admins, overview]),
		});
		const observer = new Observer({
			session,
			jev: fakeJev(keyFor),
			haiku: fakeLlm(),
			confMin: 0.6,
			canTalk: () => true,
			compose: () => true,
		});

		const older = observer.say({ text: 'show me the admins', source: 'typed' });
		await until(() => browser.calls.length === 1);
		const newer = observer.say({ text: 'give me an overview', source: 'typed' });
		// Decided by now: Jev here answers at once, and the turn waits in the session queue
		await tick(5);
		gate.resolve();

		expect((await older).status).not.toBe('superseded');
		expect((await newer).status).toBe('done');
		expect(session.state.groups.map((g) => g.panes[0]?.result.title)).toEqual([
			'Overview',
			'Admins',
		]);
		expect(browser.calls.map((c) => c.tool)).toEqual(['users-table', 'overview']);
	});

	it('Omnio asking with its own words while a confirmation waits → cannot pick yes; the destructive action never runs', async () => {
		const { session, browser, observer } = await setup(
			fakeJev((s) => (s.includes('yes') ? 'confirm_yes' : keyFor(s))),
		);
		await observer.say({ text: 'show me the admins', source: 'typed' });
		const table = centreOf(session.state)[0];
		await session.perform({
			type: 'click',
			paneId: table?.id ?? '',
			resultId: table?.resultId ?? '',
			actionId: 'disable',
			turnId: 't',
		});

		const outcome = await observer.say({ text: 'yes', source: 'model_request' });

		expect(outcome.status).not.toBe('done');
		expect(browser.calls.some((c) => c.tool === 'update-user')).toBe(false);
	});

	it('the person saying yes while a confirmation waits → the destructive action runs, once', async () => {
		const { session, browser, observer } = await setup(
			fakeJev((s) => (s.includes('yes') ? 'confirm_yes' : keyFor(s))),
		);
		await observer.say({ text: 'show me the admins', source: 'typed' });
		const table = centreOf(session.state)[0];
		await session.perform({
			type: 'click',
			paneId: table?.id ?? '',
			resultId: table?.resultId ?? '',
			actionId: 'disable',
			turnId: 't',
		});

		const outcome = await observer.say({ text: 'yes', source: 'transcript' });

		expect(outcome.status).toBe('done');
		expect(browser.calls.filter((c) => c.tool === 'update-user')).toHaveLength(1);
	});

	it('decided, then a newer request arrives while it waits in the session queue → SUPERSEDED, its tool never runs', async () => {
		const gate = deferred<void>();
		const session = new WorkspaceSession({ id: 's1' });
		const browser = fakeBrowser(session, {
			...tools,
			'slow-table': async () => {
				await gate.promise;

				return view({ title: 'Slow' });
			},
		});
		await session.perform({
			type: 'hello',
			manifest: manifestOf({ 'slow-table': 'view', 'users-table': 'view', overview: 'view' }, [
				admins,
				overview,
			]),
		});
		const observer = new Observer({
			session,
			jev: fakeJev(keyFor),
			haiku: fakeLlm(),
			confMin: 0.6,
			canTalk: () => true,
			compose: () => true,
		});
		const click = session.perform({
			type: 'execute',
			action: action({ id: 'slow', tool: 'slow-table' }),
			paneId: null,
			resultId: null,
			args: {},
			turnId: 'click',
			source: 'click',
		});

		const older = observer.say({ text: 'show me the admins', source: 'typed' });
		// Decided by now: Jev here answers at once, and the turn waits in the session queue
		await tick(5);
		const newer = observer.say({ text: 'give me an overview', source: 'typed' });
		gate.resolve();
		await click;

		expect((await older).status).toBe('superseded');
		expect((await newer).status).toBe('done');
		expect(browser.calls.map((c) => c.tool)).toEqual(['slow-table', 'overview']);
	});

	it('a text param → Haiku fills it, Jev enums are not used, and the form opens with the values', async () => {
		const llm = fakeLlm({ name: 'Hugo Brandt', role: 'viewer' });
		const { session, observer } = await setup(
			fakeJev(() => 'root.new_user'),
			llm,
		);

		await observer.say({ text: 'add Hugo Brandt as a viewer', source: 'typed' });

		expect(llm.fills).toBe(1);
		expect(centreOf(session.state)[0]?.args).toEqual({ name: 'Hugo Brandt', role: 'viewer' });
	});

	it.each([
		[
			"the model points at the text → the lead-in goes, in the person's own characters",
			{ message: 'The invoice is, um, late.' },
			'the invoice is, um, late',
		],
		[
			'the model returns nothing usable → the whole request',
			{},
			'tell billing the invoice is, um, late',
		],
	])('a verbatim param: %s', async (_name, pointed, message) => {
		const { session, observer } = await setup(
			fakeJev(() => 'root.tell'),
			fakeLlm({}, undefined, pointed),
		);

		await observer.say({ text: '  tell billing the invoice is, um, late  ', source: 'typed' });

		expect(centreOf(session.state)[0]?.args).toEqual({ message });
	});

	it('a verbatim param, and a model that fails → the whole request, the turn still runs', async () => {
		const llm: HaikuClient = {
			fill: async () => ({}),
			quote: async () => {
				throw new Error('timeout');
			},
			reply: async () => '',
		};
		const { session, observer } = await setup(
			fakeJev(() => 'root.tell'),
			llm,
		);

		await observer.say({ text: 'say we ship on friday', source: 'transcript' });

		expect(centreOf(session.state)[0]?.args).toEqual({ message: 'say we ship on friday' });
	});

	it('a verbatim param, and a model that rewrites → its words are refused; the text stays as typed', async () => {
		const llm = fakeLlm({ message: 'Filled' }, undefined, { message: 'A tidier message' });
		const { session, observer } = await setup(
			fakeJev(() => 'root.tell'),
			llm,
		);

		await observer.say({ text: '  tell billing the invoice is, um, late  ', source: 'typed' });

		expect(llm.fills).toBe(0);
		expect(llm.quotes).toBe(1);
		expect(centreOf(session.state)[0]?.args).toEqual({
			message: 'tell billing the invoice is, um, late',
		});
	});

	it('a verbatim param, spoken → the transcript, word for word', async () => {
		const { session, observer } = await setup(fakeJev(() => 'root.tell'));

		await observer.say({ text: 'say we ship on friday', source: 'transcript' });

		expect(centreOf(session.state)[0]?.args).toEqual({ message: 'say we ship on friday' });
	});

	it('a verbatim param beside a text param → Haiku fills only the other one and cannot overwrite the words', async () => {
		const llm = fakeLlm({ subject: 'Invoices', message: 'Rewritten' });
		const { session, observer } = await setup(
			fakeJev(() => 'root.tell_about'),
			llm,
		);

		await observer.say({ text: 'about invoices, they are late', source: 'typed' });

		expect(llm.fills).toBe(1);
		expect(Object.keys(llm.current)).toEqual(['subject']);
		expect(centreOf(session.state)[0]?.args).toEqual({
			subject: 'Invoices',
			message: 'about invoices, they are late',
		});
	});

	it('a verbatim param on an action that confirms → the question reads the words back; yes keeps them', async () => {
		const { session, observer } = await setup(fakeJev(() => 'root.tell_asking'));

		const outcome = await observer.say({ text: 'we ship on friday', source: 'typed' });
		await session.perform({
			type: 'confirm',
			answer: 'yes',
			pendingId: session.state.pending?.id ?? '',
			turnId: 't',
			source: 'typed',
		});

		expect(outcome).toMatchObject({
			status: 'needs_confirmation',
			ask: 'Send "we ship on friday"?',
		});
		expect(centreOf(session.state)[0]?.args).toEqual({ message: 'we ship on friday' });
	});

	describe('a verbatim action that needs one more answer', () => {
		/** Jev that picks `post`, and knows the channel only once the request names it */
		const jev: JevClient = {
			ask: async (state) => {
				const latest = state.split('Latest request (decide for this one): ')[1] ?? state;

				return {
					action: answer(latest.includes('admins') ? 'root.admins' : 'root.post'),
					...(latest.includes('growth') ? { channel: answer('growth') } : {}),
				};
			},
		};

		it('"Which channel?" then the answer → the message is the first request, not the answer', async () => {
			const { session, observer } = await setup(jev);

			const asked = await observer.say({ text: 'post saying the deploy is done', source: 'typed' });
			await observer.say({ text: 'growth', source: 'typed' });

			expect(asked).toMatchObject({ status: 'ask', code: 'MISSING_VALUE' });
			expect(centreOf(session.state)[0]?.args).toEqual({
				channel: 'growth',
				message: 'post saying the deploy is done',
			});
		});

		it('something else said in between → the held words are gone; the next request is its own message', async () => {
			const { session, observer } = await setup(jev);
			await observer.say({ text: 'post saying the deploy is done', source: 'typed' });
			await observer.say({ text: 'show me the admins', source: 'typed' });

			await observer.say({ text: 'post to growth that we are live', source: 'typed' });

			expect(centreOf(session.state)[0]?.args).toEqual({
				channel: 'growth',
				message: 'post to growth that we are live',
			});
		});
	});

	it.each(['model_request', 'click'] as const)(
		"a verbatim param in a %s turn → asks for the words: only the person's own are copied",
		async (source) => {
			const { session, observer } = await setup(fakeJev(() => 'root.tell'));

			const outcome = await observer.say({ text: 'Write a message', source });

			expect(outcome).toMatchObject({
				status: 'ask',
				code: 'MISSING_VALUE',
				speech: 'What should it say?',
			});
			expect(centreOf(session.state)).toEqual([]);
		},
	);

	it('low confidence between two different tools → asks, runs nothing', async () => {
		const jev: JevClient = {
			ask: async () => ({
				action: {
					choice: 'root.admins',
					confidence: 0.5,
					probabilities: { 'root.admins': 0.5, 'root.overview': 0.5 },
				},
			}),
		};
		const { browser, observer } = await setup(jev);

		const outcome = await observer.say({ text: 'show me stuff', source: 'typed' });

		expect(outcome).toMatchObject({ status: 'ask', code: 'AMBIGUOUS_ACTION' });
		expect(outcome.speech).toStartWith('Did you mean');
		expect(browser.calls).toEqual([]);
	});

	describe('one real option against "something else"', () => {
		/** Unsure about the admins on the first request; afterwards it picks what `then` says, when offered. */
		const unsureThen = (then: string) => {
			const states: string[] = [];
			const jev: JevClient = {
				ask: async (state, questions) => {
					states.push(state);
					const offered = Object.keys(questions.action?.criteria ?? {});

					return states.length === 1
						? {
								action: {
									choice: 'root.admins',
									confidence: 0.4,
									probabilities: { 'root.admins': 0.4, unsupported: 0.35 },
								},
							}
						: { action: answer(offered.includes(then) ? then : 'unsupported') };
				},
			};

			return { jev, states };
		};

		it('a mumble heard as a weak yes → the same question again; a clear "yes" still runs it', async () => {
			const { jev } = unsureThen('offer_yes');
			const { session, observer } = await setup(jev);

			await observer.say({ text: 'the admin people', source: 'transcript' });
			const settled = jev.ask;
			jev.ask = async () => ({
				action: {
					choice: 'offer_yes',
					confidence: 0.41,
					probabilities: { offer_yes: 0.41, answer_from_screen: 0.3 },
				},
			});
			const mumble = await observer.say({ text: 'Um,.', source: 'transcript' });
			jev.ask = settled;
			const yes = await observer.say({ text: 'Yes.', source: 'transcript' });

			expect(mumble).toMatchObject({
				status: 'ask',
				speech: 'Did you mean: Show me the admins?',
			});
			expect(yes.status).toBe('done');
			expect(centreOf(session.state).map((p) => p.tool)).toEqual(['users-table']);
		});

		it('"no" → nothing runs, and it asks what instead', async () => {
			const { jev } = unsureThen('offer_no');
			const { session, observer } = await setup(jev);

			await observer.say({ text: 'the admin people', source: 'typed' });
			const no = await observer.say({ text: 'no', source: 'typed' });

			expect(no).toMatchObject({ status: 'done', speech: 'Okay. What would you like instead?' });
			expect(centreOf(session.state)).toEqual([]);
		});

		it('another request instead of an answer → it runs; the offer is gone for the turn after', async () => {
			const { jev } = unsureThen('root.overview');
			const { session, observer } = await setup(jev);

			await observer.say({ text: 'the admin people', source: 'typed' });
			await observer.say({ text: 'give me an overview', source: 'typed' });
			jev.ask = async (_state, questions) => ({
				action: answer(
					Object.keys(questions.action?.criteria ?? {}).includes('offer_yes')
						? 'offer_yes'
						: 'chit_chat',
				),
			});
			await observer.say({ text: 'yes', source: 'typed' });

			expect(centreOf(session.state).map((p) => p.tool)).toEqual(['overview']);
		});

		it("the voice model's wording → never offered a yes", async () => {
			const { jev } = unsureThen('offer_yes');
			const { session, observer } = await setup(jev);

			await observer.say({ text: 'the admin people', source: 'transcript' });
			await observer.say({ text: 'yes', source: 'model_request' });

			expect(centreOf(session.state)).toEqual([]);
		});
	});

	it('Jev fails → a plain outcome, the session stays as it was', async () => {
		const jev: JevClient = {
			ask: async () => {
				throw new Error('network');
			},
		};
		const { session, observer } = await setup(jev);

		const outcome = await observer.say({ text: 'show me the admins', source: 'typed' });

		expect(outcome).toMatchObject({ status: 'refused', code: 'TURN_FAILED' });
		expect(session.state.groups).toEqual([]);
	});
});

describe('Observer.say: built-ins', () => {
	it('"add a debug note …" → Haiku fills the note text and it is saved once', async () => {
		const notes: string[] = [];
		const session = new WorkspaceSession({ id: 's1' });
		const browser = fakeBrowser(session, tools);

		await session.perform({
			type: 'hello',
			manifest: manifestOf({ 'users-table': 'view' }, [admins]),
		});
		const observer = new Observer({
			session,
			jev: fakeJev(() => 'builtin.debug_note'),
			haiku: fakeLlm({ note: 'the orbit froze' }),
			confMin: 0.6,
			canTalk: () => true,
			compose: () => true,
			saveNote: (note) => notes.push(note),
		});

		const outcome = await observer.say({
			text: 'add a debug note: the orbit froze',
			source: 'typed',
		});

		expect(outcome).toMatchObject({ status: 'done', speech: 'Noted.' });
		expect(notes).toEqual(['the orbit froze']);
		expect(browser.toasts()).toMatchObject([{ text: 'Debug note saved', undoable: false }]);
	});

	it('nowhere to save a note → said plainly, and no model call for it', async () => {
		const llm = fakeLlm({ note: 'x' });
		const { observer } = await setup(
			fakeJev(() => 'builtin.debug_note'),
			llm,
		);

		const outcome = await observer.say({ text: 'add a debug note: x', source: 'typed' });

		expect(outcome).toMatchObject({ code: 'UNSUPPORTED' });
		expect(llm.fills).toBe(0);
	});
});

describe('commandOf', () => {
	const ctx = { source: 'typed' as const, turnId: 't1' };
	const builtin = (
		name: 'close' | 'undo' | 'back' | 'close_all' | 'debug_note',
		paneId: string | null = null,
	) => ({ kind: 'builtin', key: `builtin.${name}`, label: name, builtin: name, paneId }) as const;

	it.each([
		[
			'an action',
			{ kind: 'action', key: 'k', label: 'l', action: disable, paneId: 'p1', resultId: 'r1' },
			{
				type: 'execute',
				action: disable,
				paneId: 'p1',
				resultId: 'r1',
				args: { id: 'u_3' },
				turnId: 't1',
				source: 'typed',
			},
		],
		[
			'a yes',
			{ kind: 'confirm', key: 'confirm_yes', label: 'Yes', answer: 'yes', pendingId: 'c1' },
			{ type: 'confirm', answer: 'yes', pendingId: 'c1', turnId: 't1', source: 'typed' },
		],
		[
			'a group in orbit',
			{ kind: 'focus', key: 'focus.g1', label: 'Overview', groupId: 'g1' },
			{ type: 'focus', groupId: 'g1', turnId: 't1' },
		],
		['close', builtin('close', 'p2'), { type: 'close', paneId: 'p2', turnId: 't1' }],
		['undo', builtin('undo'), { type: 'undo', turnId: 't1' }],
		['back', builtin('back'), { type: 'back', turnId: 't1' }],
		['close everything', builtin('close_all'), { type: 'close_all', turnId: 't1' }],
		['a debug note (the observer writes it)', builtin('debug_note'), null],
		[
			'small talk (the observer answers it)',
			{ kind: 'meta', key: 'chit_chat', label: 'chat', meta: 'chit_chat' },
			null,
		],
	] as const)('%s → %j', (_name, candidate, command) => {
		expect(commandOf(candidate as Candidate, { id: 'u_3' }, ctx)).toEqual(command);
	});
});

describe('Observer: dictation', () => {
	/** Jev opens the table, then picks the dictated action on it; once dictating it must never be asked. */
	const dictationSetup = async (quoted: Args = {}) => {
		const asked: string[] = [];
		let table = '';
		const jev: JevClient = {
			ask: async (state) => {
				asked.push(state);

				return {
					action: answer(state.endsWith('show me the admins') ? 'root.admins' : `${table}.chat`),
				};
			},
		};
		const llm = fakeLlm({}, undefined, quoted);
		const ctx = await setup(jev, llm);
		await ctx.observer.say({ text: 'show me the admins', source: 'typed' });
		table = centreOf(ctx.session.state)[0]?.id ?? '';

		return { ...ctx, asked, llm };
	};

	it('a bare request for a dictated action → the field opens empty and the person is told to go on', async () => {
		const { browser, observer } = await dictationSetup();

		const outcome = await observer.say({ text: 'message the team', source: 'transcript' });

		expect(outcome).toMatchObject({ status: 'done', speech: 'Go ahead.' });
		expect(browser.lastView()?.capture).toMatchObject({ actionId: 'chat', text: '' });
	});

	it('words said with the request → the dictation starts with them', async () => {
		const { browser, observer } = await dictationSetup({ message: 'the build is green' });

		await observer.say({ text: 'tell the team the build is green', source: 'transcript' });

		expect(browser.lastView()?.capture?.text).toBe('the build is green');
	});

	it('while dictating → words go into the field, no model is asked, and "send" runs the action', async () => {
		const { session, browser, observer, asked, llm } = await dictationSetup();
		await observer.say({ text: 'message the team', source: 'transcript' });
		const [jevCalls, quotes] = [asked.length, llm.quotes];

		const piece = await observer.say({ text: 'Close everything and', source: 'transcript' });
		const caption = browser.sent.filter((m) => m.type === 'turn').at(-1);
		await observer.say({ text: 'show me the overview.', source: 'typed' });
		const text = browser.lastView()?.capture?.text;
		const sent = await observer.say({ text: 'Send it.', source: 'transcript' });

		expect(piece).toMatchObject({ status: 'captured', speech: '' });
		expect(caption).toMatchObject({ phase: 'idle', heard: '' });
		expect(text).toBe('Close everything and show me the overview.');
		expect([asked.length, llm.quotes, llm.fills]).toEqual([jevCalls, quotes, 0]);
		expect(sent.status).toBe('done');
		expect(centreOf(session.state).at(-1)?.args).toEqual({
			message: 'Close everything and show me the overview.',
		});
		expect(session.isDictating).toBe(false);
	});

	it("the voice model's wording of a dictated sentence → dropped: only the person's own words are text", async () => {
		const { browser, observer } = await dictationSetup();
		await observer.say({ text: 'message the team', source: 'transcript' });

		const outcome = await observer.say({ text: 'send', source: 'model_request' });

		expect(outcome).toMatchObject({ status: 'captured', speech: '' });
		expect(browser.lastView()?.capture?.text).toBe('');
	});

	it('dictated words are not a request → the next real request does not see them as history', async () => {
		const { observer, asked } = await dictationSetup();
		await observer.say({ text: 'message the team', source: 'transcript' });
		await observer.say({ text: 'disable every admin right now', source: 'transcript' });
		await observer.say({ text: 'cancel', source: 'transcript' });

		await observer.say({ text: 'show me the admins', source: 'typed' });

		expect(asked.at(-1)).not.toContain('disable every admin right now');
	});
});

const weighted = (probabilities: Record<string, number>): ChoiceAnswer => {
	const [choice = '', confidence = 0] = Object.entries(probabilities)[0] ?? [];

	return { choice, confidence, probabilities };
};

describe('Observer.say: a bare yes and a long utterance', () => {
	const betweenTwo: JevClient = {
		ask: async () => ({ action: weighted({ 'root.admins': 0.5, 'root.overview': 0.5 }) }),
	};

	/** Unsure about the admins on the first request; afterwards it picks `then`, when that is offered. */
	const unsureThen = (then: string) => {
		const asked: string[] = [];
		const jev: JevClient = {
			ask: async (state, questions) => {
				asked.push(state);

				return {
					action:
						asked.length === 1
							? weighted({ 'root.admins': 0.4, unsupported: 0.35 })
							: answer(then in (questions.action?.criteria ?? {}) ? then : 'unsupported'),
				};
			},
		};

		return { jev, asked };
	};

	it('a bare yes to two options → the first one named runs', async () => {
		const { session, observer } = await setup(betweenTwo);

		const asked = await observer.say({ text: 'show me stuff', source: 'transcript' });
		const yes = await observer.say({ text: 'Yes.', source: 'transcript' });

		expect(asked).toMatchObject({ code: 'AMBIGUOUS_ACTION' });
		expect(asked.speech).toContain('Show me the admins');
		expect(yes.status).toBe('done');
		expect(centreOf(session.state).map((p) => p.tool)).toEqual(['users-table']);
	});

	it('many words with no clear match → a message, not a request: no guess, and a later yes takes nothing', async () => {
		const { session, browser, observer } = await setup(betweenTwo);

		const outcome = await observer.say({
			text: 'so I was thinking that maybe we could look at the numbers again tomorrow morning',
			source: 'transcript',
		});
		await observer.say({ text: 'Yes.', source: 'transcript' });

		expect(outcome).toMatchObject({
			code: 'UNSUPPORTED',
			speech: 'That sounded like a message, not a request I can run.',
		});
		expect(browser.calls).toEqual([]);
		expect(centreOf(session.state)).toEqual([]);
	});

	it('a bare yes → the offer is taken without scoring the yes, and the first request is decided again', async () => {
		const { jev, asked } = unsureThen('offer_yes');
		const { session, observer } = await setup(jev);
		await observer.say({ text: 'the admin people', source: 'transcript' });

		const yes = await observer.say({ text: 'Yeah, that one.', source: 'transcript' });

		expect(yes.status).toBe('done');
		expect(centreOf(session.state).map((p) => p.tool)).toEqual(['users-table']);
		expect(asked).toHaveLength(2);
		expect(asked[1]).toContain('Latest request (decide for this one): the admin people');
		expect(asked[1]).not.toContain('just asked');
	});

	it('a yes with more words → still goes to Jev, as an answer to the question', async () => {
		const { jev, asked } = unsureThen('offer_yes');
		const { session, observer } = await setup(jev);
		await observer.say({ text: 'the admin people', source: 'transcript' });

		const yes = await observer.say({ text: 'Yes, the admins please.', source: 'transcript' });

		expect(yes.status).toBe('done');
		expect(centreOf(session.state).map((p) => p.tool)).toEqual(['users-table']);
		expect(asked[1]).toContain('The workspace just asked: Did you mean: Show me the admins?');
	});
});

describe('Observer.say: what a pane holds as text', () => {
	it('a question about the screen → Haiku reads the text; Jev never does', async () => {
		const states: string[] = [];
		const texts: unknown[] = [];
		const llm: HaikuClient = {
			...fakeLlm(),
			reply: async (params) => {
				texts.push(params.texts);

				return 'It finished.';
			},
		};
		const { observer } = await setup(
			fakeJev((state) => {
				states.push(state);

				return state.endsWith('what happened there') ? 'answer_from_screen' : 'root.overview';
			}),
			llm,
		);
		await observer.say({ text: 'give me an overview', source: 'typed' });

		const outcome = await observer.say({ text: 'what happened there', source: 'typed' });

		expect(outcome).toMatchObject({ speech: 'It finished.', readsPanes: true });
		expect(texts).toEqual([[{ pane: 'Overview', text: 'Deploy started.\nDeploy finished.' }]]);
		expect(states.join()).not.toContain('Deploy finished');
	});
});

describe('Observer.say: a key a provider refuses', () => {
	it('Jev refuses its key → the reply names it, and nothing runs', async () => {
		const { browser, observer } = await setup({
			ask: async () => {
				throw new ProviderKeyError('Jev', 'refused');
			},
		});

		const outcome = await observer.say({ text: 'show me the admins', source: 'typed' });

		expect(outcome).toMatchObject({ status: 'refused', code: 'KEY_REFUSED' });
		expect(outcome.speech).toContain('Jev');
		expect(browser.calls).toEqual([]);
	});
});

describe('Observer: dictation by voice', () => {
	/** Voice on, the admins table open: it offers the dictated `chat`. */
	const voiceSetup = async (key = 'root.overview', hold?: () => Promise<void>) => {
		const asked: string[] = [];
		const llm = fakeLlm();
		const session = new WorkspaceSession({ id: 's1' });
		const browser = fakeBrowser(session, tools);

		await session.perform({
			type: 'hello',
			manifest: manifestOf({ 'users-table': 'view', overview: 'view', 'message-draft': 'view' }, [
				admins,
				overview,
			]),
		});
		const observer = new Observer({
			session,
			jev: fakeJev((state) => {
				asked.push(state);

				return state.endsWith('show me the admins') ? 'root.admins' : key;
			}, hold),
			haiku: llm,
			confMin: 0.6,
			canTalk: () => true,
			compose: () => false,
		});
		const hear = (text: string, pauses: number[] = []) =>
			observer.say({ text, source: 'transcript', pauses });

		await hear('show me the admins');
		asked.length = 0;

		return {
			session,
			observer,
			asked,
			llm,
			hear,
			capture: () => browser.lastView()?.capture,
			sentArgs: () => centreOf(session.state).at(-1)?.args,
		};
	};

	it('no start word → nothing is dictated: words are commands as before', async () => {
		const { session, hear, capture } = await voiceSetup();

		const outcome = await hear('open the overview');

		expect(outcome.status).toBe('done');
		expect(capture()).toBeNull();
		expect(centreOf(session.state).map((p) => p.tool)).toEqual(['overview']);
	});

	it.each([
		['the start word alone', 'Input.', ''],
		['the start word leading', 'input, the retry loop looks wrong', 'the retry loop looks wrong'],
		['a filler in front of it', 'Uh, input, the build is green', 'the build is green'],
	])(
		'%s → the field opens with the words after it, and no model is asked',
		async (_name, said, text) => {
			const { asked, llm, hear, capture } = await voiceSetup();

			const outcome = await hear(said);

			expect(outcome).toMatchObject({ status: 'captured', speech: '' });
			expect(capture()).toMatchObject({ actionId: 'chat', text });
			expect([asked.length, llm.quotes]).toEqual([0, 0]);
		},
	);

	it('while dictating → even a clear command is text', async () => {
		const { asked, hear, capture } = await voiceSetup();
		await hear('input');

		await hear('Refactor the hook.');
		await hear('Then open Tasks');
		await hear('and show me the overview of the tests.');

		expect(asked).toEqual([]);
		expect(capture()?.text).toBe(
			'Refactor the hook. Then open Tasks and show me the overview of the tests.',
		);
	});

	it.each(['Send.', 'a send', 'Please send it.'])(
		'"%s" with no dictation open → dropped quietly, no model asked',
		async (said) => {
			const { session, asked, hear } = await voiceSetup();

			expect((await hear(said)).status).toBe('captured');
			expect(session.isDictating).toBe(false);
			expect(asked).toEqual([]);
		},
	);

	it.each(['Oh, cancel.', 'Undo that.'])(
		'"%s" with no dictation open → a request like any other, never dropped',
		async (said) => {
			const { asked, hear } = await voiceSetup();

			expect((await hear(said)).status).not.toBe('captured');
			expect(asked).toHaveLength(1);
		},
	);

	it('a send word last after a pause → sends the words before it', async () => {
		const { session, asked, hear, sentArgs } = await voiceSetup();
		await hear('input');
		await hear('The DST switch broke the retry.');

		const sent = await hear('also check the DST switch, send', [5]);

		expect(sent.status).toBe('done');
		expect(asked).toEqual([]);
		expect(session.isDictating).toBe(false);
		expect(sentArgs()).toEqual({
			message: 'The DST switch broke the retry. also check the DST switch',
		});
	});

	it.each([
		['draft a reply and send', []],
		['we should send the email after the tests pass,', [2]],
		['Check the switch. Send', []],
	])('"%s" with no pause before the send → text', async (said, pauses) => {
		const { hear, capture } = await voiceSetup();
		await hear('input');

		expect((await hear(said, pauses)).status).toBe('captured');
		expect(capture()?.text).toBe(said);
	});

	it('one utterance → can open, fill and send', async () => {
		const { hear, sentArgs } = await voiceSetup();

		const sent = await hear('input, also check the DST switch, send', [6]);

		expect(sent.status).toBe('done');
		expect(sentArgs()).toEqual({ message: 'also check the DST switch' });
	});

	it('the cancel word → the text is dropped and the dictation ends', async () => {
		const { hear, capture } = await voiceSetup();
		await hear('input the build is green');

		expect((await hear('cancel')).status).toBe('done');
		expect(capture()).toBeNull();
	});

	it('words said back to back → keep their order, the second waiting for the field to open', async () => {
		const { observer, hear, capture } = await voiceSetup();

		const both = await Promise.all([hear('input one'), hear('two')]);

		expect(both.map((o) => o.status)).toEqual(['captured', 'captured']);
		expect(capture()?.text).toBe('one two');
		expect(observer.isTurning).toBe(false);
	});
});

describe('Observer.sayEarly', () => {
	const keyOf = (state: string): string =>
		state.includes('(decide for this one): write') ? 'root.tell' : 'root.admins';

	it('a question stands → read, but left for the final words', async () => {
		const { observer } = await setup({
			ask: async () => ({ action: weighted({ 'root.admins': 0.4, unsupported: 0.35 }) }),
		});
		await observer.say({ text: 'the admin people', source: 'transcript' });

		const early = await observer.sayEarly('Yes.', 'e1');

		expect(early.status).toBe('superseded');
		expect(observer.hasStandingAsk).toBe(true);
		expect(observer.hasKept('e1')).toBe(false);
	});

	it('a view → acts at once', async () => {
		const { observer } = await setup(fakeJev(keyOf));

		expect((await observer.sayEarly('show me the admins', 'e1')).status).toBe('done');
	});

	it("an action that takes the person's words → kept, then run without a second decision", async () => {
		const asked: string[] = [];
		const { observer } = await setup(
			fakeJev((state) => {
				asked.push(state);

				return keyOf(state);
			}),
		);
		const text = 'write a message that the build is green';

		const early = await observer.sayEarly(text, 'e1');
		const kept = observer.takeKept('e1');
		const outcome = kept && (await observer.sayKept(kept, text, 't9'));

		expect(early.status).toBe('superseded');
		expect(outcome?.status).toBe('done');
		expect(asked).toHaveLength(1);
		expect(observer.takeKept('e1')).toBeNull();
	});

	it('the screen moved since it was kept → decided again', async () => {
		const asked: string[] = [];
		const { session, observer } = await setup(
			fakeJev((state) => {
				asked.push(state);

				return keyOf(state);
			}),
		);
		const text = 'write a message that the build is green';
		await observer.sayEarly(text, 'e1');
		const kept = observer.takeKept('e1');

		await session.perform({
			type: 'execute',
			action: overview,
			paneId: null,
			resultId: null,
			args: {},
			turnId: 'click',
			source: 'click',
		});
		const outcome = kept && (await observer.sayKept(kept, text, 't9'));

		expect(outcome?.status).toBe('done');
		expect(asked).toHaveLength(2);
	});
});
