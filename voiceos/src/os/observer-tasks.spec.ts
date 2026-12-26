// Tasks by voice, as whole turns: one is added only when asked for, by a name, after a yes; and a card that
// is a question takes a bare yes or no.
import { describe, expect, it } from 'bun:test';
import type { ActionSpec, Args } from '../shared/os-protocol.js';
import { Observer } from './observer.js';
import type { ChoiceAnswer } from './rules/decide.js';
import { centreOf } from './rules/workspace-rules.js';
import { WorkspaceSession } from './session/session.js';
import { action, fakeBrowser, fakeClock, manifestOf, mutation, view } from './test-support.js';

const LATEST = 'Latest request (decide for this one): ';
const REF = 'store-front/main';

const send: ActionSpec = action({
	id: 'send',
	label: 'Send a message',
	tool: 'send-words',
	args: { ref: REF },
	params: { text: { type: 'text', verbatim: true, direct: true } },
});
const newTask = action({
	id: 'new_task',
	label: 'Add a task',
	tool: 'create-task',
	said: ['new task', 'add a task', 'create a task'],
	confirm: 'Add a task to store-front: {title}?',
	params: {
		words: { type: 'text', verbatim: true, question: 'What should the task do?' },
		title: { type: 'text', names: 'words' },
	},
});
const closeTask = action({
	id: 'close_tasks',
	label: 'Close or delete tasks',
	tool: 'close-card',
	placement: 'beside',
	params: { task: { type: 'text' } },
});
const closeNow = (n: string, spoken: string) =>
	action({
		id: `close_now:${n}`,
		label: `Close task ${n}`,
		tool: 'close-now',
		args: { n },
		exact: { words: [`close task ${n}`, `close task ${spoken}`], isOnly: true },
	});
const closeListed = action({
	id: 'close_listed',
	label: 'Yes, close it',
	tool: 'close-listed',
	reply: 'yes',
	destructive: true,
});
const keep = action({ id: 'keep', label: 'No, keep them', tool: 'tasks-card', reply: 'no' });

const sure = (choice: string, confidence = 0.95): ChoiceAnswer => ({
	choice,
	confidence,
	// Unsure is unsure between it and nothing here
	probabilities: { [choice]: confidence, ...(confidence < 0.6 ? { unsupported: 0.35 } : {}) },
});

const allow = action({ id: 'allow', label: 'Allow the command', tool: 'send-words' });

interface SetupOptions {
	/** The action Jev picks, by its id on the session's card */
	pick?: (request: string) => string | [string, number];
	fill?: Args;
	/** Reads a name out of the words; left out, they are kept whole */
	quote?: () => Promise<Args>;
	/** Writes the task's short name; left out, its words are the name */
	name?: (words: string) => Promise<string>;
	/** The card takes what is said as a message */
	canSpeak?: boolean;
}

const setup = async ({ pick, fill = {}, quote, name, canSpeak = true }: SetupOptions = {}) => {
	const offered = new Map<string, string>();
	const clock = fakeClock();
	const session = new WorkspaceSession({ id: 's1', clock });
	const browser = fakeBrowser(session, {
		session: () =>
			view({
				title: 'store-front',
				actions: [
					...(canSpeak ? [send] : []),
					newTask,
					closeTask,
					closeNow('4', 'four'),
					closeNow('40', 'forty'),
				],
			}),
		'close-card': () => view({ title: 'Close tasks', actions: [closeListed, keep] }),
		'tasks-card': () => view({ title: 'Tasks' }),
		'create-task': () => mutation({ status: 'done', speech: 'Added.' }),
		'close-now': () => mutation({ status: 'done', speech: 'Closed task #4.' }),
		'close-listed': () => mutation({ status: 'done', speech: 'Closed 1 task.' }),
		'send-words': () => mutation({ status: 'done', speech: 'Sent.' }),
	});

	await session.perform({
		type: 'hello',
		manifest: manifestOf(
			{
				session: 'view',
				'close-card': 'view',
				'tasks-card': 'view',
				'create-task': 'mutation',
				'close-listed': 'mutation',
				'close-now': 'mutation',
				'send-words': 'mutation',
			},
			[action({ id: 'front', label: 'Open store-front', tool: 'session', args: { ref: REF } })],
		),
	});

	const observer = new Observer({
		session,
		jev: {
			ask: async (state, questions) => {
				const request = state.slice(state.lastIndexOf(LATEST) + LATEST.length);
				const criterion = JSON.stringify(questions);

				offered.set(request, criterion);

				if (request === 'open store-front') {
					return { action: sure('root.front') };
				}

				const answer = { yes: 'confirm_yes', no: 'confirm_no' }[request];

				if (answer && criterion.includes(answer)) {
					return { action: sure(answer) };
				}

				const picked = pick?.(request) ?? 'unsupported';
				const [id, confidence] = typeof picked === 'string' ? [picked, 0.95] : picked;
				const key = `${centreOf(session.state)[0]?.id}.${id}`;

				return { action: criterion.includes(key) ? sure(key, confidence) : sure('unsupported') };
			},
		},
		haiku: {
			fill: async () => fill,
			reply: async () => '',
			...(quote ? { quote } : {}),
			...(name ? { name: ({ words }: { words: string }) => name(words) } : {}),
		},
		confMin: 0.6,
		compose: () => false,
		canTalk: () => true,
		clock,
	});
	const hear = (text: string) => observer.say({ text, source: 'transcript' });
	const argsOf = (tool: string) =>
		browser.calls.filter((call) => call.tool === tool).map((call) => call.args);

	await hear('open store-front');

	return {
		session,
		observer,
		hear,
		offered,
		wait: clock.advance,
		added: () => argsOf('create-task'),
		closed: () => argsOf('close-listed'),
		closedNow: () => argsOf('close-now').map((args) => args.n),
		sent: () => argsOf('send-words').map((args) => args.text),
		tools: () => centreOf(session.state).map((pane) => pane.tool),
	};
};

const announce = (session: WorkspaceSession, id = 'n1') =>
	session.perform({
		type: 'show_announcement',
		take: () => ({
			id,
			text: 'signals asks: push it?',
			priority: 'normal',
			open: { tool: 'session', args: { ref: 'signals/main' } },
		}),
	});

describe('Observer: a task is added only when one is asked for', () => {
	const MEANT_FOR_THE_SESSION =
		"Okay, can you use Solo to also add the, uh, like, what's currently blocking them? Also the small things, maybe?";

	it('work to do now, however sure the picker → not offered; the words go to the session', async () => {
		const { hear, offered, added, sent, session } = await setup({
			pick: () => ['new_task', 0.66],
		});

		expect((await hear(MEANT_FOR_THE_SESSION)).status).toBe('delivered');
		expect(offered.get(MEANT_FOR_THE_SESSION)).not.toContain('new_task');
		expect(sent()).toEqual([MEANT_FOR_THE_SESSION]);
		expect(added()).toEqual([]);
		expect(session.state.pending).toBeNull();
	});

	it.each([
		'Can you create a task to fix the cart totals?',
		'The totals are off since the update. Look into it, and create a task with this',
	])('asked of the session: "%s" → its message, no form', async (words) => {
		const { hear, added, sent, session } = await setup({ pick: () => ['new_task', 0.78] });

		expect((await hear(words)).status).toBe('delivered');
		expect(sent()).toEqual([words]);
		expect(added()).toEqual([]);
		expect(session.state.pending).toBeNull();
	});

	it('no session taking speech → "can you create a task" is still asked of Chat', async () => {
		const { hear, sent, session } = await setup({ pick: () => 'new_task', canSpeak: false });

		await hear('Can you create a task to fix the cart totals?');

		expect(session.state.pending).not.toBeNull();
		expect(sent()).toEqual([]);
	});

	it('"new task: …" → offered, confirmed by its name, added on yes', async () => {
		const { hear, offered, added, sent, session } = await setup({ pick: () => 'new_task' });

		const asked = await hear('new task: fix the cart totals');

		expect(offered.get('new task: fix the cart totals')).toContain('new_task');
		expect(asked.speech).toContain('Add a task to store-front: fix the cart totals?');
		expect(session.state.pending).not.toBeNull();
		expect(added()).toEqual([]);

		await hear('yes');
		expect(added()).toMatchObject([{ title: 'fix the cart totals' }]);
		expect(sent()).toEqual([]);
	});
});

describe('Observer: a value it asks for', () => {
	const ASKING = 'I want to create a new task';

	it('no name given → asked; the next words are it, and a yes adds it', async () => {
		const { hear, added, sent } = await setup({ pick: () => 'new_task' });

		expect((await hear(ASKING)).speech).toBe('What should the task do?');
		expect((await hear('Fix the cart totals')).speech).toContain('Fix the cart totals?');
		expect(added()).toEqual([]);
		await hear('yes');

		expect(added()).toMatchObject([{ title: 'Fix the cart totals' }]);
		expect(sent()).toEqual([]);
	});

	it('a no to the confirmation → nothing added', async () => {
		const { hear, added, sent, session } = await setup({ pick: () => 'new_task' });

		await hear(ASKING);
		await hear('Fix the cart totals');
		await hear('no');

		expect(added()).toEqual([]);
		expect(session.state.pending).toBeNull();
		expect(sent()).toEqual([]);
	});

	it('"never mind" → dropped; what is said next is the session\'s again', async () => {
		const { hear, added, sent } = await setup({
			pick: (request) => (request === ASKING ? 'new_task' : 'unsupported'),
		});

		await hear(ASKING);
		await hear('never mind');
		await hear('run the tests');

		expect(added()).toEqual([]);
		expect(sent()).toEqual(['run the tests']);
	});

	it('a bare sound → still asked', async () => {
		const { hear, session, sent } = await setup({ pick: () => 'new_task' });

		await hear(ASKING);
		await hear('uh');
		await hear('Fix the cart totals');

		expect(session.state.pending).not.toBeNull();
		expect(sent()).toEqual([]);
	});

	it('"Did you mean: Add a task?", then "yes" → its question, with the words first said', async () => {
		const { hear, session, added } = await setup({
			pick: () => ['new_task', 0.4],
			canSpeak: false,
		});

		expect((await hear('new task: fix the cart totals')).status).toBe('ask');
		await hear('yes');
		expect(session.state.pending).not.toBeNull();
		await hear('yes');

		expect(added()).toMatchObject([{ title: 'fix the cart totals' }]);
	});

	it("the voice model's wording, or words still being heard → never the name", async () => {
		const { hear, observer, session, added } = await setup({ pick: () => 'new_task' });

		await hear(ASKING);
		await observer.sayEarly('Fix the', 't-early');
		await observer.say({ text: 'Repair the totals', source: 'model_request' });
		expect(session.state.pending).toBeNull();

		await hear('Fix the cart totals');
		await hear('yes');
		expect(added()).toMatchObject([{ title: 'Fix the cart totals' }]);
	});

	it('the session asks something meanwhile → the words are not a name', async () => {
		const { hear, session, added } = await setup({
			pick: (request) => (request === ASKING ? 'new_task' : 'allow'),
		});

		await hear(ASKING);
		const [pane] = centreOf(session.state);
		const live = view({ title: 'store-front', actions: [newTask, allow] });

		if (live.kind !== 'view') {
			throw new Error('a view');
		}

		await session.perform({
			type: 'report',
			panes: [
				{
					paneId: pane?.id ?? '',
					resultId: pane?.resultId ?? '',
					result: live.result,
				},
			],
		});
		await hear('allow it');

		expect(session.state.pending).toBeNull();
		expect(added()).toEqual([]);
	});

	it('another session asks meanwhile → the words are not a name', async () => {
		const { hear, session, added } = await setup({
			pick: (request) => (request === ASKING ? 'new_task' : 'unsupported'),
		});

		await hear(ASKING);
		await announce(session);
		await hear('yes, push it');

		expect(session.state.pending).toBeNull();
		expect(added()).toEqual([]);
	});

	it('a name in two breaths → both, as one name', async () => {
		const reading = Promise.withResolvers<Args>();
		let reads = 0;
		const { hear, added } = await setup({
			pick: () => 'new_task',
			canSpeak: false,
			quote: () => {
				reads += 1;

				return reads === 2 ? reading.promise : Promise.resolve({});
			},
		});

		await hear(ASKING);
		reads = 1;
		const first = hear('Fix the cart totals');

		await Bun.sleep(0);
		const second = hear('on mobile');

		await Bun.sleep(0);
		reading.resolve({});
		await Promise.all([first, second]);
		await hear('yes');

		expect(added()).toMatchObject([{ title: 'Fix the cart totals on mobile' }]);
	});

	it('over a minute later → the words are a message', async () => {
		const { hear, sent, wait } = await setup({
			pick: (request) => (request === ASKING ? 'new_task' : 'unsupported'),
		});

		await hear(ASKING);
		wait(61_000);
		await hear('run the tests');

		expect(sent()).toEqual(['run the tests']);
	});
});

describe('Observer: a task gets a short name', () => {
	const SAID = 'new task: the cart totals are off when a coupon is used, look into it';

	it('its words are kept whole, and the name written from them is what is asked about', async () => {
		const { hear, added } = await setup({
			pick: () => 'new_task',
			name: async () => ' "Fix cart totals with a coupon." ',
		});

		expect((await hear(SAID)).speech).toContain('store-front: Fix cart totals with a coupon?');
		await hear('yes');

		expect(added()).toMatchObject([
			{
				title: 'Fix cart totals with a coupon',
				words: 'the cart totals are off when a coupon is used, look into it',
			},
		]);
	});

	it.each([
		['fails', () => Promise.reject(new Error('down'))],
		['is empty', () => Promise.resolve('  ')],
		['is a whole paragraph', () => Promise.resolve('word '.repeat(60))],
	])('the name %s → the words are the name, and nothing is lost', async (_what, name) => {
		const { hear, added } = await setup({ pick: () => 'new_task', name });

		await hear('new task: fix the cart totals');
		await hear('yes');

		expect(added()).toMatchObject([{ title: 'fix the cart totals', words: 'fix the cart totals' }]);
	});

	it('more is said while it is named → both breaths are what the task is about', async () => {
		const naming = Promise.withResolvers<string>();
		const { hear, added } = await setup({
			pick: () => 'new_task',
			canSpeak: false,
			name: (words) => (words.includes('mobile') ? Promise.resolve(words) : naming.promise),
		});

		await hear('I want to create a new task');
		const first = hear('Fix the cart totals');

		await Bun.sleep(0);
		const second = hear('on mobile');

		await Bun.sleep(0);
		naming.resolve('Fix the cart totals');
		await Promise.all([first, second]);
		await hear('yes');

		expect(added()).toMatchObject([{ words: 'Fix the cart totals on mobile' }]);
	});
});

describe('Observer: exact words run at once', () => {
	it.each(['close task 4', 'Close task four.', 'Okay, can you close task #4, please?'])(
		'"%s" → closed, with no question and no model asked',
		async (text) => {
			const { hear, closedNow, offered, tools, sent } = await setup({ pick: () => 'close_tasks' });

			expect((await hear(text)).speech).toBe('Closed task #4.');
			expect(closedNow()).toEqual(['4']);
			expect(offered.has(text)).toBe(false);
			expect(tools()).toEqual(['session']);
			expect(sent()).toEqual([]);
		},
	);

	it.each([
		'close task 4 and 5',
		"don't close task 4",
		'close task 4 when it is done',
		'close task 7',
	])('"%s" → closes nothing by itself, and is no choice a model gets', async (text) => {
		const { hear, closedNow, offered } = await setup({ pick: () => 'close_tasks' });

		await hear(text);
		expect(closedNow()).toEqual([]);
		expect(offered.get(text)).not.toContain('close_now');
	});

	it('"close task 40" → that one, never 4', async () => {
		const { hear, closedNow } = await setup();

		await hear('close task 40');
		expect(closedNow()).toEqual(['40']);
	});

	it("words still being heard, or the voice model's → nothing yet; the words themselves close it, once", async () => {
		const { hear, observer, closedNow, tools, sent } = await setup({ pick: () => 'close_tasks' });

		await observer.sayEarly('Close task 4.', 't-early');
		await observer.say({ text: 'Close task 4', source: 'model_request', isAhead: true });
		expect(closedNow()).toEqual([]);
		expect(tools()).toEqual(['session']);

		await hear('Close task 4.');
		expect(closedNow()).toEqual(['4']);
		expect(sent()).toEqual([]);
	});

	it("the voice model's wording of typed words → a model decides, and nothing closes by itself", async () => {
		const { observer, closedNow, offered } = await setup({ pick: () => 'close_tasks' });

		await observer.say({ text: 'close task 4', source: 'model_request', isTyped: true });

		expect(offered.has('close task 4')).toBe(true);
		expect(closedNow()).toEqual([]);
	});

	it('the answer to a question → the answer, not a close', async () => {
		const { hear, closedNow, added } = await setup({ pick: () => 'new_task' });

		await hear('I want to create a new task');
		await hear('close task 4');
		await hear('yes');

		expect(closedNow()).toEqual([]);
		expect(added()).toMatchObject([{ words: 'close task 4' }]);
	});
});

describe('Observer: "go there" after news', () => {
	const refOf = (session: WorkspaceSession) => centreOf(session.state)[0]?.args.ref;

	it.each(['go there', 'Open directly.', 'okay, take me there'])(
		'"%s" → the session the news was about, with no model asked',
		async (text) => {
			const { hear, session, sent, offered } = await setup();

			await announce(session);
			await hear(text);

			expect(refOf(session)).toBe('signals/main');
			expect(offered.has(text)).toBe(false);
			expect(sent()).toEqual([]);
		},
	);

	it('no news, or over a minute later → words for the session on screen', async () => {
		const { hear, session, sent, wait } = await setup();

		await hear('go there');
		await announce(session);
		wait(61_000);
		await hear('go there');

		expect(refOf(session)).toBe(REF);
		expect(sent()).toEqual(['go there', 'go there']);
	});

	it('news of the session on screen → words for it', async () => {
		const { hear, session, sent } = await setup();

		await announce(session);
		await hear('go there');
		await announce(session, 'n2');
		await hear('go there');

		expect(refOf(session)).toBe('signals/main');
		expect(sent()).toEqual(['go there']);
	});
});

describe('Observer: a bare yes or no on a card that asks', () => {
	const closing = () => setup({ pick: () => 'close_tasks', fill: { task: '4' } });

	it('"close the task four", then "yes" → closed, nothing sent', async () => {
		const { hear, tools, closed, sent } = await closing();

		await hear('close the task four');
		expect(tools()).toContain('close-card');
		await hear('Yes.');

		expect(closed()).toHaveLength(1);
		expect(sent()).toEqual([]);
	});

	it('"no" → kept, the tasks are back', async () => {
		const { hear, tools, closed, sent } = await closing();

		await hear('close the task four');
		await hear('no');

		expect(closed()).toEqual([]);
		expect(tools()).toContain('tasks-card');
		expect(sent()).toEqual([]);
	});

	it('a minute later, or after other words → a yes closes nothing', async () => {
		const late = await closing();

		await late.hear('close the task four');
		late.wait(61_000);
		await late.hear('yes');
		expect(late.closed()).toEqual([]);

		const other = await setup({
			pick: (request) => (request === 'close the task four' ? 'close_tasks' : 'unsupported'),
			fill: { task: '4' },
		});

		await other.hear('close the task four');
		await other.hear('run the tests');
		await other.hear('yes');
		expect(other.closed()).toEqual([]);
	});

	it('another session asked since → the yes closes nothing', async () => {
		const { hear, session, closed } = await closing();

		await hear('close the task four');
		await announce(session);
		await hear('yes');

		expect(closed()).toEqual([]);
	});

	it("the session in use again → the yes is not the card's", async () => {
		const { hear, closed, session } = await closing();

		await hear('close the task four');
		const pane = centreOf(session.state).find((each) => each.tool === 'session');

		await session.perform({
			type: 'execute',
			action: send,
			paneId: pane?.id ?? null,
			resultId: pane?.resultId ?? null,
			args: { ref: REF, text: 'typed by hand' },
			turnId: null,
			source: 'click',
		});
		await hear('yes');

		expect(closed()).toEqual([]);
	});

	it("words still being heard, or the voice model's own yes → close nothing", async () => {
		const { hear, observer, closed } = await closing();

		await hear('close the task four');
		await observer.sayEarly('yes', 't-early');
		await observer.say({ text: 'yes', source: 'model_request' });

		expect(closed()).toEqual([]);
	});
});
