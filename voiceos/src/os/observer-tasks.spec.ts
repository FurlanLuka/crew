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
	params: { title: { type: 'text', verbatim: true, question: 'What should the task be called?' } },
});
const closeTask = action({
	id: 'close_tasks',
	label: 'Close or delete tasks',
	tool: 'close-card',
	placement: 'beside',
	params: { task: { type: 'text' } },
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
	probabilities: { [choice]: confidence },
});

interface SetupOptions {
	/** The action Jev picks, by its id on the session's card */
	pick?: (request: string) => string | [string, number];
	fill?: Args;
}

const setup = async ({ pick, fill = {} }: SetupOptions = {}) => {
	const offered = new Map<string, string>();
	const clock = fakeClock();
	const session = new WorkspaceSession({ id: 's1', clock });
	const browser = fakeBrowser(session, {
		session: () => view({ title: 'store-front', actions: [send, newTask, closeTask] }),
		'close-card': () => view({ title: 'Close tasks', actions: [closeListed, keep] }),
		'tasks-card': () => view({ title: 'Tasks' }),
		'create-task': () => mutation({ status: 'done', speech: 'Added.' }),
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
		haiku: { fill: async () => fill, reply: async () => '' },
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
		sent: () => argsOf('send-words').map((args) => args.text),
		tools: () => centreOf(session.state).map((pane) => pane.tool),
	};
};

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

		expect((await hear(ASKING)).speech).toBe('What should the task be called?');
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

describe('Observer: a bare yes or no on a card that asks', () => {
	const closing = () => setup({ pick: () => 'close_tasks', fill: { task: '4' } });

	it('"close task 4", then "yes" → closed, nothing sent', async () => {
		const { hear, tools, closed, sent } = await closing();

		await hear('close task 4');
		expect(tools()).toContain('close-card');
		await hear('Yes.');

		expect(closed()).toHaveLength(1);
		expect(sent()).toEqual([]);
	});

	it('"no" → kept, the tasks are back', async () => {
		const { hear, tools, closed, sent } = await closing();

		await hear('close task 4');
		await hear('no');

		expect(closed()).toEqual([]);
		expect(tools()).toContain('tasks-card');
		expect(sent()).toEqual([]);
	});

	it('a minute later, or after other words → a yes closes nothing', async () => {
		const late = await closing();

		await late.hear('close task 4');
		late.wait(61_000);
		await late.hear('yes');
		expect(late.closed()).toEqual([]);

		const other = await setup({
			pick: (request) => (request === 'close task 4' ? 'close_tasks' : 'unsupported'),
			fill: { task: '4' },
		});

		await other.hear('close task 4');
		await other.hear('run the tests');
		await other.hear('yes');
		expect(other.closed()).toEqual([]);
	});

	it("the session in use again → the yes is not the card's", async () => {
		const { hear, closed, session } = await closing();

		await hear('close task 4');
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

		await hear('close task 4');
		await observer.sayEarly('yes', 't-early');
		await observer.say({ text: 'yes', source: 'model_request' });

		expect(closed()).toEqual([]);
	});
});
