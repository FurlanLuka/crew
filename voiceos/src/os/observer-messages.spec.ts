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
	view,
} from './test-support.js';

const LATEST = 'Latest request (decide for this one): ';

const send = (isDirect: boolean): ActionSpec =>
	action({
		id: 'send',
		label: 'Send a message',
		tool: 'send-words',
		args: { ref: 'store-front/main' },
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

const sure = (choice: string, confidence = 0.95): ChoiceAnswer => ({
	choice,
	confidence,
	probabilities: { [choice]: confidence },
});

interface SetupOptions {
	pick?: (request: string) => ChoiceAnswer;
	/** Holds Jev's answer to a request */
	hold?: (request: string) => Promise<void> | undefined;
	sendWords?: FakeTool;
}

const setup = async ({ pick, hold, sendWords }: SetupOptions = {}) => {
	const seen: string[] = [];
	const session = new WorkspaceSession({ id: 's1' });
	const browser = fakeBrowser(session, {
		session: () =>
			view({
				title: 'store-front',
				actions: [send(true), servers],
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
			[sessionRoot, overview],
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
					pick?.(request) ??
					sure(request.includes('dev servers') ? keyOf('servers') : 'unsupported'),
			};
		},
	};
	const haiku: HaikuClient = {
		fill: async (request) => {
			seen.push(JSON.stringify(request));

			return {};
		},
		reply: async () => 'It is idle.',
	};
	const observer = new Observer({ session, jev, haiku, confMin: 0.6, compose: () => false });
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
		await Promise.resolve();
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

		const outcome = await hear('Yes, push it.');

		expect(outcome.status).toBe('ask');
		expect(sent()).toEqual([]);
	});

	it('anything longer → a message for the one on screen', async () => {
		const { session, hear, sent } = await setup();
		await announceOther(session);

		await hear('yes and then rewrite the whole cart module too');

		expect(sent()).toHaveLength(1);
	});
});
