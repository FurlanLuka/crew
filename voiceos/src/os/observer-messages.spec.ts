// Talking to the pane on screen: words that are no other request go to it as they were said.
import { describe, expect, it } from 'bun:test';
import type { ActionSpec, Args } from '../shared/os-protocol.js';
import { Observer } from './observer.js';
import type { HaikuClient } from './providers/haiku.js';
import type { JevClient } from './providers/jev.js';
import type { ChoiceAnswer } from './rules/decide.js';
import { centreOf } from './rules/workspace-rules.js';
import { WorkspaceSession } from './session/session.js';
import {
	action,
	deferred,
	fakeBrowser,
	type FakeTool,
	manifestOf,
	mutation,
	paneResult,
	tick,
	view,
} from './test-support.js';

const LATEST = 'Latest request (decide for this one): ';

const send = (isDirect: boolean, ref: Args[string] = 'store-front/main'): ActionSpec =>
	action({
		id: 'send',
		label: 'Send a message',
		tool: 'send-words',
		args: { ref },
		params: {
			text: {
				type: 'text',
				verbatim: true,
				dictate: { start: 'dictation' },
				...(isDirect ? { direct: true } : {}),
			},
		},
	});
const servers = action({
	id: 'servers',
	label: 'Show the dev servers',
	tool: 'dev-servers',
	placement: 'beside',
});
const overview = action({ id: 'overview', label: 'Give me an overview', tool: 'overview' });
const sessionRoot = action({ id: 'store_front', label: 'Open store-front', tool: 'session' });
const find = action({
	id: 'find',
	label: 'Find a session',
	tool: 'overview',
	params: { name: { type: 'text' } },
});
const signalsRoot = action({
	id: 'signals',
	label: 'Open signals',
	tool: 'session',
	args: { ref: 'signals/main' },
});

const sure = (choice: string, confidence = 0.95): ChoiceAnswer => ({
	choice,
	confidence,
	probabilities: { [choice]: confidence },
});

interface SetupOptions {
	pick?: (request: string, screen: string) => ChoiceAnswer;
	/** Holds Jev's answer to a request */
	hold?: (request: string) => Promise<void> | undefined;
	sendWords?: FakeTool;
	fill?: () => Promise<Args>;
	/** Every voice key is set */
	canTalk?: boolean;
}

const setup = async ({ pick, hold, sendWords, fill, canTalk = true }: SetupOptions = {}) => {
	const seen: string[] = [];
	const session = new WorkspaceSession({ id: 's1' });
	const browser = fakeBrowser(session, {
		session: (args) =>
			view({
				title: args.ref === 'signals/main' ? 'signals' : 'store-front',
				actions: [send(true, args.ref), servers],
				observed: ['It said: the cart totals are fixed'],
			}),
		'send-words': sendWords ?? (() => mutation({ status: 'done', speech: 'Sent.' })),
		'dev-servers': () => view({ title: 'Dev servers' }),
		overview: () => view({ title: 'Overview' }),
	});

	await session.perform({
		type: 'hello',
		manifest: manifestOf(
			{ session: 'view', 'send-words': 'mutation', 'dev-servers': 'view', overview: 'view' },
			[sessionRoot, signalsRoot, overview, find],
		),
	});

	const keyOf = (suffix: string): string => `${centreOf(session.state)[0]?.id}.${suffix}`;
	const jev: JevClient = {
		ask: async (state, questions) => {
			const request = state.slice(state.lastIndexOf(LATEST) + LATEST.length);

			seen.push(state, JSON.stringify(questions));
			await hold?.(request);

			if (request === 'open store-front') {
				return { action: sure('root.store_front') };
			}

			return {
				action:
					pick?.(request, state) ??
					sure(request.includes('dev servers') ? keyOf('servers') : 'unsupported'),
			};
		},
	};
	const haiku: HaikuClient = {
		fill: async (request) => {
			seen.push(JSON.stringify(request));

			return (await fill?.()) ?? {};
		},
		reply: async () => 'It is idle.',
	};
	const observer = new Observer({
		session,
		jev,
		haiku,
		confMin: 0.6,
		compose: () => false,
		canTalk: () => canTalk,
	});
	const hear = (text: string) => observer.say({ text, source: 'transcript' });

	await hear('open store-front');

	return {
		session,
		browser,
		observer,
		seen,
		hear,
		keyOf,
		sent: () => browser.calls.filter((c) => c.tool === 'send-words').map((c) => c.args),
		unsent: () => browser.sent.filter((m) => m.type === 'unsent'),
	};
};

const message = (text: string): Args => ({ ref: 'store-front/main', text });

describe('Observer: talking to the pane on screen', () => {
	it('words that are no request → sent whole, nothing said back', async () => {
		const { hear, sent, unsent } = await setup();

		const outcome = await hear('Uh, run the cart tests, please.');

		expect(outcome).toMatchObject({ status: 'delivered', speech: '' });
		expect(sent()).toEqual([message('Uh, run the cart tests, please.')]);
		expect(unsent()).toEqual([]);
	});

	it('a sure request → runs, nothing sent', async () => {
		const { hear, session, sent } = await setup();

		expect((await hear('show the dev servers')).status).toBe('done');
		expect(centreOf(session.state).map((p) => p.tool)).toEqual(['session', 'dev-servers']);
		expect(sent()).toEqual([]);
	});

	it('two sentences, the first slower to understand → both sent, in the order they were said', async () => {
		const gate = deferred<void>();
		const { hear, sent } = await setup({
			hold: (request) => (request === 'first' ? gate.promise : undefined),
		});

		const first = hear('first');
		const second = hear('second');
		await tick();
		expect(sent()).toEqual([]);
		gate.resolve();

		expect((await first).status).toBe('delivered');
		expect((await second).status).toBe('delivered');
		expect(sent()).toEqual([message('first'), message('second')]);
	});

	it('a message, then a request that takes the pane away → the message goes first', async () => {
		const gate = deferred<void>();
		const { hear, browser, session } = await setup({
			hold: (request) => (request === 'fix the cart' ? gate.promise : undefined),
			pick: (request) => sure(request === 'overview' ? 'root.overview' : 'unsupported'),
		});

		const said = hear('fix the cart');
		const asked = hear('overview');
		await tick();
		expect(browser.calls.map((c) => c.tool)).toEqual(['session']);
		gate.resolve();
		await Promise.all([said, asked]);

		expect(browser.calls.map((c) => c.tool).filter((t) => t !== 'session')).toEqual([
			'send-words',
			'overview',
		]);
		expect(centreOf(session.state)[0]?.tool).toBe('overview');
	});

	it('an ask opened while it was understood → not sent as its answer, the words come back', async () => {
		const gate = deferred<void>();
		const { hear, session, sent, unsent } = await setup({
			hold: (request) => (request === 'yes do it' ? gate.promise : undefined),
		});
		const [open] = centreOf(session.state);
		const said = hear('yes do it');
		await tick();

		await session.perform({
			type: 'report',
			panes: [
				{
					paneId: open?.id ?? '',
					resultId: open?.resultId ?? '',
					result: paneResult({ title: 'store-front', actions: [send(false)] }),
				},
			],
		});
		gate.resolve();

		expect((await said).status).toBe('refused');
		expect(sent()).toEqual([]);
		expect(unsent()).toMatchObject([{ text: 'yes do it' }]);
	});

	it('a request to open another session, then words → they go to the one it opened', async () => {
		const gate = deferred<void>();
		const { hear, sent } = await setup({
			hold: (request) => (request === 'open signals' ? gate.promise : undefined),
			pick: (request) => sure(request === 'open signals' ? 'root.signals' : 'unsupported'),
		});

		const opened = hear('open signals');
		const said = hear('run the tests');
		await tick();
		gate.resolve();

		expect((await opened).status).toBe('done');
		expect((await said).status).toBe('delivered');
		expect(sent()).toEqual([{ ref: 'signals/main', text: 'run the tests' }]);
	});

	it('a message, then a request of the same pane → runs on the pane as the message left it', async () => {
		const { hear, session } = await setup();

		const said = hear('fix the cart');
		const asked = hear('show the dev servers');

		expect((await said).status).toBe('delivered');
		expect((await asked).status).toBe('done');
		expect(centreOf(session.state).map((p) => p.tool)).toEqual(['session', 'dev-servers']);
	});

	it('a guess on half the sentence, still being understood → gives way to the whole one', async () => {
		const gate = deferred<void>();
		const { hear, observer, browser } = await setup({
			hold: (request) => (request === 'Open signals.' ? gate.promise : undefined),
			pick: (request) => sure(request === 'Open signals.' ? 'root.signals' : 'root.overview'),
		});

		const guess = observer.sayEarly('Open signals.', 't-early');
		await tick();
		await hear('Open signals. Actually, the overview.');
		gate.resolve();

		expect((await guess).status).toBe('superseded');
		expect(browser.calls.map((c) => c.tool)).toEqual(['session', 'overview']);
	});

	it('messages → no undo steps: undo still goes back to the screen before', async () => {
		const { hear, session } = await setup();
		await hear('show the dev servers');
		const { steps } = session;

		await hear('run the tests');

		expect(session.steps).toBe(steps);
		await session.perform({ type: 'undo', turnId: null });
		expect(centreOf(session.state).map((p) => p.tool)).toEqual(['session']);
	});

	it('a confirmation opened while it was understood → not sent, the words come back', async () => {
		const gate = deferred<void>();
		const { hear, session, sent, unsent } = await setup({
			hold: (request) => (request === 'fix the cart' ? gate.promise : undefined),
		});
		const said = hear('fix the cart');
		await tick();
		await session.perform({
			type: 'execute',
			action: { ...overview, confirm: 'Open it?' },
			paneId: null,
			resultId: null,
			args: {},
			turnId: null,
			source: 'click',
		});
		gate.resolve();

		expect((await said).status).toBe('refused');
		expect(session.state.pending).not.toBeNull();
		expect(sent()).toEqual([]);
		expect(unsent()).toHaveLength(1);
	});

	it('Jev down → nobody knows what they were: the words come back', async () => {
		const { hear, sent, unsent } = await setup({
			hold: (request) =>
				request === 'fix the cart' ? Promise.reject(new Error('down')) : undefined,
		});

		const outcome = await hear('fix the cart');

		expect(outcome).toMatchObject({ status: 'refused', code: 'TURN_FAILED' });
		expect(outcome.speech).toContain('Your words are in the box.');
		expect(sent()).toEqual([]);
		expect(unsent()).toMatchObject([{ text: 'fix the cart' }]);
	});

	it('refused with no page there → handed over once one says hello', async () => {
		const { session } = await setup();
		const offline = new WorkspaceSession({ id: 's2' });

		offline.keepWords({ ref: 'store-front/main' }, 'fix the cart');
		const browser = fakeBrowser(offline, {});
		await offline.perform({ type: 'hello', manifest: manifestOf({}) });
		await offline.perform({ type: 'hello', manifest: manifestOf({}) });

		expect(browser.sent.filter((m) => m.type === 'unsent')).toEqual([
			{ type: 'unsent', args: { ref: 'store-front/main' }, text: 'fix the cart' },
		]);
		expect(session.id).toBe('s1');
	});

	it('the session refuses → the words come back to the page, no dictation opens', async () => {
		const { hear, session, unsent } = await setup({
			sendWords: () => mutation({ status: 'conflict', speech: 'It waits on an answer.' }),
		});

		const outcome = await hear('run the tests');

		expect(outcome.status).toBe('refused');
		expect(outcome.speech).toContain('It waits on an answer.');
		expect(unsent()).toEqual([
			{ type: 'unsent', args: { ref: 'store-front/main' }, text: 'run the tests' },
		]);
		expect(session.isDictating).toBe(false);
	});

	it('"dictation" → opens the box; "send a message" → opens it empty; sounds → nothing', async () => {
		const { hear, session, sent } = await setup();

		await hear('um');
		expect(session.isDictating).toBe(false);
		await hear('Command dictation, run the tests');
		expect(session.view().capture).toMatchObject({ actionId: 'send', text: 'run the tests' });
		await hear('show the dev servers');
		expect(session.view().capture?.text).toBe('run the tests show the dev servers');
		await hear('cancel');
		await hear('send a message');
		expect(session.view().capture).toMatchObject({ actionId: 'send', text: '' });
		expect(sent()).toEqual([]);
	});

	it('the voice model’s own wording → never sent, and typed words are requests', async () => {
		const { observer, sent } = await setup();

		const asked = await observer.say({ text: 'please run tests', source: 'model_request' });
		await observer.say({ text: 'run the tests', source: 'typed' });

		expect(asked.status).toBe('superseded');
		expect(sent()).toEqual([]);
	});

	it('between two requests → asks which, and the short answer is no message', async () => {
		const { hear, sent, keyOf } = await setup({
			pick: () => ({
				choice: keyOf('servers'),
				confidence: 0.5,
				probabilities: { [keyOf('servers')]: 0.5, 'root.overview': 0.4 },
			}),
		});

		expect((await hear('show the stuff')).speech).toContain('Did you mean');
		await hear('the second');
		expect(sent()).toEqual([]);
	});

	it('after a question, words surely for the session → sent, never an empty box', async () => {
		const { hear, sent, session, keyOf } = await setup({
			pick: (request) =>
				request === 'run the tests'
					? sure(keyOf('send'))
					: {
							choice: keyOf('servers'),
							confidence: 0.5,
							probabilities: { [keyOf('servers')]: 0.5, 'root.overview': 0.4 },
						},
		});
		await hear('show the stuff');

		expect((await hear('run the tests')).status).toBe('delivered');
		expect(sent()).toHaveLength(1);
		expect(session.isDictating).toBe(false);
	});

	it('a model’s call between a question and its answer → the question still stands', async () => {
		const { hear, observer, sent, keyOf } = await setup({
			pick: (request) =>
				request === 'show the stuff'
					? {
							choice: keyOf('servers'),
							confidence: 0.5,
							probabilities: { [keyOf('servers')]: 0.5, 'root.overview': 0.4 },
						}
					: sure('unsupported'),
		});
		await hear('show the stuff');

		const ahead = observer.say({ text: 'second one', source: 'model_request' });
		await hear('the second');
		await ahead;

		expect(sent()).toEqual([]);
	});

	it('typed words Omnio passes on → answered as a request, never dropped', async () => {
		const { observer } = await setup();

		const outcome = await observer.say({
			text: 'make coffee',
			source: 'model_request',
			isTyped: true,
		});

		expect(outcome.status).toBe('refused');
		expect(outcome.speech).not.toBe('');
	});

	it('typed words Omnio passes on that are for the session → shown in the box, not sent', async () => {
		const { observer, session, sent, keyOf } = await setup({ pick: () => sure(keyOf('send')) });

		await observer.say({ text: 'run the tests', source: 'model_request', isTyped: true });

		expect(session.view().capture?.text).toBe('run the tests');
		expect(sent()).toEqual([]);
	});

	it('a request understood whose values fail to fill → refused, never put in the box', async () => {
		const { hear, unsent } = await setup({
			pick: () => sure('root.find'),
			fill: () => Promise.reject(new Error('down')),
		});

		expect(await hear('find Kofi')).toMatchObject({ code: 'TURN_FAILED' });
		expect(unsent()).toEqual([]);
	});

	it('what went on in the pane → for the voice alone, never in what Jev or Haiku read', async () => {
		const { hear, seen, session } = await setup();

		await hear('what is it doing');

		expect(session.observedScreen().centre[0]?.observed).toEqual([
			'It said: the cart totals are fixed',
		]);
		expect(seen.join('\n')).not.toContain('cart totals');
	});
});

describe('Observer: a short reply after news from another session', () => {
	const announceOther = (session: WorkspaceSession) =>
		session.perform({
			type: 'show_announcement',
			take: () => ({
				id: 'n1',
				text: 'signals asks: push it?',
				priority: 'normal',
				open: { tool: 'session', args: { ref: 'signals/main' } },
			}),
		});

	it('it asked → "yes" is not sent to the one on screen: asked whether to open it', async () => {
		const { session, hear, sent } = await setup();
		await announceOther(session);

		const outcome = await hear('Uh, yes, push it.');

		expect(outcome.status).toBe('ask');
		expect(sent()).toEqual([]);
	});

	it.each(['no', 'No, send it here.'])(
		'"%s" to that → the first words are sent here',
		async (no) => {
			const { session, hear, sent } = await setup();
			await announceOther(session);
			await hear('Yes, push it.');

			expect((await hear(no)).status).toBe('delivered');
			expect(sent()).toEqual([message('Yes, push it.')]);
		},
	);

	it('a "no" while a confirmation waits → answers that, the first words stay unsent', async () => {
		const { session, hear, sent } = await setup({
			pick: (request) => sure(request === 'no' ? 'confirm_no' : 'unsupported'),
		});
		await announceOther(session);
		await hear('Yes, push it.');
		await session.perform({
			type: 'execute',
			action: { ...overview, confirm: 'Open it?' },
			paneId: null,
			resultId: null,
			args: {},
			turnId: null,
			source: 'click',
		});

		await hear('no');

		expect(session.state.pending).toBeNull();
		expect(sent()).toEqual([]);
	});

	it('anything longer → a message for the one on screen', async () => {
		const { session, hear, sent } = await setup();
		await announceOther(session);

		await hear('yes and then rewrite the whole cart module too');

		expect(sent()).toHaveLength(1);
	});
});
