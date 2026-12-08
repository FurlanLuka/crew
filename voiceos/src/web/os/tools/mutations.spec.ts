import { describe, expect, it } from 'bun:test';
import type { ActionSpec, MutationResult } from '@furlanluka/gen-ui-workspace/protocol';
import type { ApiAsk } from '../../../api/schema.js';
import type { ActResult, HttpMethod, OsClient } from '../client.js';
import type { Overview } from '../os-context.js';
import { MACHINES, permission, session, summary, task } from '../spec-fixtures.js';
import { onSent } from '../composer.js';
import { toOsCall } from './dispatch.js';
import { allTasks, findSessions, needsYou, sessionsList } from './list-tools.js';
import {
	answerAsk,
	decideDenial,
	decideQueued,
	type MUTATIONS,
	reasonOf,
	sendWords,
	serversLifecycle,
	taskVerb,
} from './mutations.js';
import { TOOL } from '../../../shared/genui-tools.js';
import { ROOT, rootOfScreen, rootsFor, TOOLS } from './registry.js';
import { screenOfPane } from './screens.js';
import {
	describeSession,
	sessionActions,
	sessionView,
	taskView,
	toSessionPaneData,
	viewOf,
} from './session-tools.js';
import { devServers, describeServers, runsView, serversActions } from './side-tools.js';
import {
	byId,
	click,
	fakeApi,
	ids,
	main,
	OVERVIEW_READS,
	overview,
	WORKSTREAM,
} from './tool-fixtures.js';

const QUESTION = {
	id: 'q1',
	ref: 'a/main',
	at: 1,
	kind: 'question',
	questions: [{ question: 'Which?', options: [], multiSelect: false }],
	answers: {},
};

describe('the mutations', () => {
	const runOf = (
		mutation: (typeof MUTATIONS)[number],
		fields: Record<string, unknown>,
		answer?: ActResult,
		reads: Record<string, unknown> = {},
	) => {
		const { api, acts } = fakeApi(reads, answer);
		const result = (mutation.run as (ctx: unknown) => Promise<MutationResult>)({
			fields: mutation.fields.parse(fields),
			api,
		});

		return { result, acts };
	};

	it('words → the session’s send; queued → said so', async () => {
		const { result, acts } = runOf(
			sendWords,
			{ ref: 'vm1:a/main#2', label: 'A', text: 'hi' },
			{ ok: true, isQueued: true },
		);

		expect(await result).toMatchObject({
			status: 'done',
			speech: 'Queued: it goes to A once it can take it.',
		});
		expect(acts).toEqual([
			{ method: 'POST', path: '/sessions/vm1%3Aa%2Fmain%232/send', body: { text: 'hi' } },
		]);
	});

	it('"Input." the dictation started with → never sent', async () => {
		const { acts } = runOf(
			sendWords,
			{ ref: 'a/main', label: 'A', text: 'Input. Fix the cart.' },
			{ ok: true, isQueued: false },
		);

		expect(acts[0]?.body).toEqual({ text: 'Fix the cart.' });
	});

	it('words the session took → the box told they went; refused → not told', async () => {
		const heard: string[] = [];
		const stop = onSent((ref) => heard.push(ref));

		await runOf(sendWords, { ref: 'a/main', label: 'A', text: 'hi' }, { ok: true, isQueued: false })
			.result;
		await runOf(
			sendWords,
			{ ref: 'b/main', label: 'B', text: 'hi' },
			{ ok: false, status: 409, code: 'ASK_OPEN', message: 'It waits on you.' },
		).result;
		stop();
		expect(heard).toEqual(['a/main']);
	});

	it.each([
		['Deny.', 'Deny Bash for A', null],
		['deny bash', 'Deny Bash for A', null],
		['', 'Deny Bash for A', null],
		[undefined, 'Deny Bash for A', null],
		['Deny, use pnpm instead.', 'Deny Bash for A', 'Deny, use pnpm instead.'],
		[' no ', undefined, 'no'],
	])('reasonOf(%j, %j) → %j', (message, label, reason) =>
		expect(reasonOf(message, label)).toBe(reason),
	);

	it('a permission answer and a question answer → the ask’s answer body', async () => {
		const denied = runOf(answerAsk, {
			askId: 'a1',
			label: 'A',
			kind: 'permission',
			decision: 'deny',
			message: ' no ',
		});

		await denied.result;
		expect(denied.acts[0]).toEqual({
			method: 'POST',
			path: '/asks/a1/answer',
			body: { kind: 'permission', decision: 'deny', message: 'no' },
		});

		const answered = runOf(
			answerAsk,
			{ askId: 'q1', label: 'A', kind: 'question', question: 'Which?', answer: 'new' },
			undefined,
			{ asks: { asks: [QUESTION] } },
		);

		await answered.result;
		expect(answered.acts[0]?.body).toEqual({ kind: 'question', answers: { 'Which?': 'new' } });
	});

	it('a question that is not one of the ask’s → refused, nothing sent', async () => {
		const answered = runOf(
			answerAsk,
			{ askId: 'q1', label: 'A', kind: 'question', question: 'Something else?', answer: 'new' },
			undefined,
			{ asks: { asks: [QUESTION] } },
		);

		expect((await answered.result).status).toBe('conflict');
		expect(answered.acts).toEqual([]);
	});

	it('a click on an ask or a blocked call the pane no longer holds → refused, nothing sent', async () => {
		const stale = runOf(answerAsk, {
			askId: 'a2',
			label: 'A',
			kind: 'permission',
			decision: 'allow',
			shown: 'shown:a1',
		});
		const denial = runOf(decideDenial, {
			denialId: 'd2',
			label: 'A',
			verb: 'allow',
			shown: 'shown:d1',
		});

		expect(await stale.result).toEqual({
			status: 'conflict',
			speech: 'That changed while you clicked: look again.',
		});
		expect((await denial.result).status).toBe('conflict');
		expect([...stale.acts, ...denial.acts]).toEqual([]);
	});

	it('words a model wrote into the shown field → never read as a click', async () => {
		const question = runOf(
			answerAsk,
			{
				askId: 'q1',
				label: 'A',
				kind: 'question',
				question: 'Which?',
				answer: 'new',
				shownQuestion: 'the first one',
			},
			undefined,
			{ asks: { asks: [QUESTION] } },
		);

		expect((await question.result).status).toBe('done');
	});

	it('“always allow” or a secret’s yes said, not clicked → refused, nothing answered', async () => {
		const always = runOf(answerAsk, {
			askId: 'a1',
			label: 'A',
			kind: 'permission',
			decision: 'always',
			shown: 'Always allow',
		});
		const secret = runOf(answerAsk, { askId: 's1', label: 'A', kind: 'secret', isApproved: true });

		expect(await always.result).toEqual({
			status: 'conflict',
			speech: 'Always allow needs a click on the page.',
		});
		expect(await secret.result).toEqual({
			status: 'conflict',
			speech: 'Copying a secret needs a click on the page.',
		});
		expect([...always.acts, ...secret.acts]).toEqual([]);
	});

	it('the same clicked, and allow once, a secret’s no said → answered', async () => {
		const always = runOf(answerAsk, {
			askId: 'a1',
			label: 'A',
			kind: 'permission',
			decision: 'always',
			shown: 'shown:a1',
		});
		const secret = runOf(answerAsk, {
			askId: 's1',
			label: 'A',
			kind: 'secret',
			isApproved: true,
			shown: 'shown:s1',
		});
		const once = runOf(answerAsk, {
			askId: 'a1',
			label: 'A',
			kind: 'permission',
			decision: 'allow',
		});
		const no = runOf(answerAsk, { askId: 's1', label: 'A', kind: 'secret', isApproved: false });

		for (const each of [always, secret, once, no]) {
			expect((await each.result).status).toBe('done');
		}
	});

	it('a click on the ask the pane holds, or words that name none → answered', async () => {
		const shown = runOf(answerAsk, {
			askId: 'a1',
			label: 'A',
			kind: 'plan',
			isApproved: true,
			shown: 'shown:a1',
		});
		const said = runOf(answerAsk, {
			askId: 'a1',
			label: 'A',
			kind: 'plan',
			isApproved: true,
			shown: '',
		});

		expect((await shown.result).status).toBe('done');
		expect((await said.result).status).toBe('done');
	});

	it('an answer refused (answered on another device) → a conflict that says why', async () => {
		const { result } = runOf(
			answerAsk,
			{ askId: 'a1', label: 'A', kind: 'plan', isApproved: true },
			{
				ok: false,
				status: 409,
				code: 'ASK_NOT_OPEN',
				message: '',
			},
		);

		expect(await result).toEqual({
			status: 'conflict',
			speech: 'That was already answered, on another device or by the session.',
		});
	});

	it('queued words taken back → a DELETE', async () => {
		const { result, acts } = runOf(decideQueued, {
			ref: 'a/main',
			label: 'A',
			queuedId: 'q1',
			verb: 'take-back',
		});

		await result;
		expect(acts[0]).toEqual({ method: 'DELETE', path: '/sessions/a%2Fmain/queue/q1' });
	});

	it('servers started, stopped or restarted → final: no undo starts or stops them again', async () => {
		for (const verb of ['start', 'stop', 'restart'] as const) {
			const done = await runOf(serversLifecycle, { workstream: 'a/main', label: 'A', verb }).result;

			expect(done.status).toBe('done');
			expect(done).not.toHaveProperty('undo');
		}
	});

	it("a task closed → its workstream's session in its place; handed → said so", async () => {
		const closed = await runOf(taskVerb, {
			ref: 'a/main#1',
			title: 'Fix',
			verb: 'close',
			parent: 'a/main',
		}).result;
		const handed = runOf(taskVerb, { ref: 'a/main#1', title: 'Fix', verb: 'hand' });

		expect(closed).toMatchObject({
			status: 'done',
			open: { tool: TOOL.session, args: { ref: 'a/main' } },
		});
		expect(await handed.result).toMatchObject({ speech: 'Handed Fix over to the main session.' });
		expect(handed.acts[0]?.path).toBe('/tasks/a%2Fmain%231/hand');
	});
});
