// Every change the tab makes, as mutations: a click and the same words said take one
// path, through the chat API. A refusal comes back as a conflict, so the pane it ran from loads again
// and the reason is said; only the server lifecycle can be undone, the rest says it is final.
import type { MutationResult } from '../../../shared/os-protocol.js';
import { z } from 'zod';
import type { ApiTask } from '../../../api/schema.js';
import type { ActResult, OsClient } from '../client.js';
import { hasTaskRun } from '../look.js';
import {
	type ApiRequest,
	activateRequest,
	describeRefusal,
	fixServerRequest,
	part,
	serversRequest,
	sendRequest,
	sessionPath,
	taskCreateRequest,
	taskRequest,
	toolRemoveRequest,
	toolRunRequest,
} from '../adapt.js';
import { noteSent, SEND_TOOL } from '../composer.js';
import { pressSetupNext } from '../../first-run/setup-next.js';
import { openPage } from '../open-page.js';
import { toTaskTitle } from '../task-filters.js';
import { TASK_LIMITS } from '../../../shared/tasks.js';
import { isTaskRef } from '../../../shared/machine-ref.js';
import { defineMutation } from './kit.js';
import { TOOL } from '../../../shared/os-tools.js';

const ref = z.string().min(1);

export const run = (api: OsClient, request: ApiRequest): Promise<ActResult> =>
	api.act(request.method, request.path, request.body);

// done: what is said and shown once the API took it.
export const outcomeOf = (
	result: ActResult,
	done: string,
	extra: Partial<Extract<MutationResult, { status: 'done' }>> = {},
): MutationResult =>
	result.ok
		? { status: 'done', speech: done, toast: done, ...extra }
		: { status: 'conflict', speech: describeRefusal(result.code, result.message) };

export const sendWords = defineMutation({
	name: SEND_TOOL,
	fields: z.object({ ref, label: z.string(), text: z.string().min(1) }),
	run: async ({ fields, api }) => {
		const result = await run(api, sendRequest(fields.ref, fields.text));

		if (result.ok) {
			noteSent(fields.ref, fields.text);
		}

		return outcomeOf(
			result,
			result.ok && result.isQueued
				? `Queued: it goes to ${fields.label} once it can take it.`
				: `Sent to ${fields.label}.`,
		);
	},
});

export const interruptSession = defineMutation({
	name: 'interrupt-session',
	fields: z.object({ ref, label: z.string() }),
	run: async ({ fields, api }) =>
		outcomeOf(
			await run(api, { method: 'POST', path: `${sessionPath(fields.ref)}/interrupt` }),
			`Stopped ${fields.label}.`,
		),
});

export const activateSession = defineMutation({
	name: 'activate-session',
	fields: z.object({ ref, label: z.string() }),
	run: async ({ fields, api }) =>
		outcomeOf(await run(api, activateRequest(fields.ref)), `Activated ${fields.label}.`),
});

// One answer to one ask, by its id: an answer to an ask already answered elsewhere is the API's 409.
// answer: a question's answer (said, or the option clicked); message: a denial's or a rejection's
// reason.
const CHANGED: MutationResult = {
	status: 'conflict',
	speech: 'That changed while you clicked: look again.',
};

// A click names what its button showed, marked: the field is a param, so a model filling it from
// words ("always allow") must never read as a click on another ask. Only a marked value that now names
// another is refused.
const SHOWN_MARK = 'shown:';

export const markShown = (id: string): string => `${SHOWN_MARK}${id}`;

export const isShownElse = (shown: string | undefined, bound: string): MutationResult | null =>
	shown?.startsWith(SHOWN_MARK) && shown.slice(SHOWN_MARK.length) !== bound ? CHANGED : null;

export const isClicked = (shown: string | undefined): boolean =>
	shown?.startsWith(SHOWN_MARK) === true;

// A rule kept for good, or a secret copied out, is the developer's click on the page: words heard
// wrong must never do either. Allow once, a plan's approval and a denial can still be said aloud.
export const needsClick = (fields: {
	kind: string;
	decision?: string | undefined;
	isApproved?: boolean | undefined;
	shown?: string | undefined;
}): MutationResult | null =>
	!isClicked(fields.shown) &&
	(fields.decision === 'always' || (fields.kind === 'secret' && fields.isApproved === true))
		? {
				status: 'conflict',
				speech:
					fields.kind === 'secret'
						? 'Copying a secret needs a click on the page.'
						: 'Always allow needs a click on the page.',
			}
		: null;

const wordsOf = (text: string): string[] => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

// The reason a refusal carries: a verbatim param copies the request whole, so "Deny." alone would
// arrive as the reason. Words that only repeat the action's label are dropped; anything more stays.
export const reasonOf = (message: string | undefined, label = ''): string | null => {
	const text = message?.trim() ?? '';
	const own = new Set(wordsOf(label));

	return wordsOf(text).some((word) => !own.has(word)) ? text : null;
};

interface QuestionFields {
	kind: string;
	askId: string;
	question?: string | undefined;
	decline?: boolean | undefined;
}

// A question's answer must name one of the ask's own questions, however the action was built.
const refuseQuestion = async (
	api: OsClient,
	fields: QuestionFields,
): Promise<MutationResult | null> => {
	if (fields.kind !== 'question' || fields.decline) {
		return null;
	}

	const ask = (await api.load({ kind: 'asks' })).asks.find((each) => each.id === fields.askId);

	return ask?.kind === 'question' && ask.questions.some((each) => each.question === fields.question)
		? null
		: CHANGED;
};

export const answerAsk = defineMutation({
	name: 'answer-ask',
	fields: z.object({
		askId: z.string().min(1),
		label: z.string(),
		kind: z.enum(['permission', 'question', 'plan', 'command', 'redirect', 'secret']),
		decision: z.enum(['allow', 'always', 'deny']).optional(),
		isApproved: z.boolean().optional(),
		decline: z.boolean().optional(),
		question: z.string().optional(),
		answer: z.string().optional(),
		message: z.string().optional(),
		// The ask the clicked button showed; empty when said.
		shown: z.string().optional(),
		// And the question it showed, for a question.
		shownQuestion: z.string().optional(),
		// The action's own label: a reason made only of its words is no reason.
		words: z.string().optional(),
	}),
	run: async ({ fields, api }) => {
		const refusal =
			needsClick(fields) ??
			isShownElse(fields.shown, fields.askId) ??
			isShownElse(fields.shownQuestion, fields.question ?? '') ??
			(await refuseQuestion(api, fields));

		if (refusal) {
			return refusal;
		}

		const reason = reasonOf(fields.message, fields.words);
		const message = reason ? { message: reason } : {};
		const body = (() => {
			switch (fields.kind) {
				case 'permission':
					return { kind: 'permission', decision: fields.decision ?? 'deny', ...message };
				case 'question':
					return fields.decline || !fields.answer?.trim()
						? { kind: 'question', decline: true }
						: { kind: 'question', answers: { [fields.question ?? '']: fields.answer.trim() } };
				case 'plan':
				case 'redirect':
					return { kind: fields.kind, isApproved: fields.isApproved === true, ...message };
				default:
					return { kind: fields.kind, isApproved: fields.isApproved === true };
			}
		})();

		return outcomeOf(
			await run(api, { method: 'POST', path: `/asks/${part(fields.askId)}/answer`, body }),
			`Answered ${fields.label}.`,
		);
	},
});

export const decideDenial = defineMutation({
	name: 'decide-denial',
	fields: z.object({
		denialId: z.string().min(1),
		label: z.string(),
		verb: z.enum(['allow', 'dismiss']),
		shown: z.string().optional(),
	}),
	run: async ({ fields, api }) =>
		isShownElse(fields.shown, fields.denialId) ??
		outcomeOf(
			await run(api, { method: 'POST', path: `/denials/${part(fields.denialId)}/${fields.verb}` }),
			fields.verb === 'allow'
				? `Allowed it once for ${fields.label}.`
				: `Left it blocked for ${fields.label}.`,
		),
});

export const decideQueued = defineMutation({
	name: 'decide-queued',
	fields: z.object({
		ref,
		label: z.string(),
		queuedId: z.string().min(1),
		verb: z.enum(['send-now', 'take-back']),
	}),
	run: async ({ fields, api }) =>
		outcomeOf(
			await run(
				api,
				fields.verb === 'send-now'
					? {
							method: 'POST',
							path: `${sessionPath(fields.ref)}/queue/${part(fields.queuedId)}/send-now`,
						}
					: {
							method: 'DELETE',
							path: `${sessionPath(fields.ref)}/queue/${part(fields.queuedId)}`,
						},
			),
			fields.verb === 'send-now'
				? `Sent the queued words to ${fields.label}.`
				: `Took the queued words back from ${fields.label}.`,
		),
});

const SERVER_WORDS = {
	start: 'Starting',
	stop: 'Stopped',
	restart: 'Restarting',
} as const;

export const serversLifecycle = defineMutation({
	name: 'servers-lifecycle',
	fields: z.object({
		workstream: ref,
		label: z.string(),
		verb: z.enum(['start', 'stop', 'restart']),
	}),
	// Final: undoing a start by stopping what came up (or the other way round) is a new change, not
	// the screen going back.
	run: async ({ fields, api }) =>
		outcomeOf(
			await run(api, serversRequest(fields.workstream, fields.verb)),
			`${SERVER_WORDS[fields.verb]} ${fields.label}'s dev servers.`,
		),
});

export const fixServer = defineMutation({
	name: 'fix-server',
	fields: z.object({ workstream: ref, label: z.string(), server: z.string().min(1) }),
	run: async ({ fields, api }) =>
		outcomeOf(
			await run(api, fixServerRequest(fields.workstream, fields.server)),
			`Asked ${fields.label} to fix ${fields.server}.`,
		),
});

export const openServerPage = defineMutation({
	name: 'open-server-page',
	fields: z.object({
		workstream: ref,
		name: z.string().min(1),
		url: z.url({ protocol: /^https?$/ }),
	}),
	run: async ({ fields }) => openPage({ ...fields, page: location }),
});

export const setupNext = defineMutation({
	name: 'setup-next',
	fields: z.object({ label: z.string() }),
	run: async ({ fields }) =>
		pressSetupNext()
			? { status: 'done', isStepless: true, speech: `${fields.label}.` }
			: { status: 'conflict', speech: 'The setup has moved on.' },
});

const TASK_WORDS: Record<
	'start' | 'stop' | 'hand' | 'close' | 'reopen',
	(title: string) => string
> = {
	start: (title) => `Started ${title}.`,
	stop: (title) => `Stopped ${title}.`,
	hand: (title) => `Handed ${title} over to the main session.`,
	close: (title) => `Closed ${title}.`,
	reopen: (title) => `Reopened ${title}.`,
};

const CONTINUED = (title: string): string => `${title} is ready: tell it what to do next.`;

// A close leaves the task's card for its workstream's main session (open: a view in its place).
export const taskVerb = defineMutation({
	name: 'task-verb',
	fields: z.object({
		ref,
		title: z.string(),
		verb: z.enum(['start', 'stop', 'hand', 'close', 'reopen']),
		parent: z.string().optional(),
		// A start of one that ran before: it waits for words.
		hasRun: z.boolean().optional(),
	}),
	run: async ({ fields, api }) =>
		outcomeOf(
			await run(api, taskRequest(fields.ref, fields.verb)),
			fields.verb === 'start' && fields.hasRun
				? CONTINUED(fields.title)
				: TASK_WORDS[fields.verb](fields.title),
			fields.verb === 'close' && fields.parent
				? { open: { tool: TOOL.session, args: { ref: fields.parent } } }
				: {},
		),
});

// Started for the first time, or gone on with after a reopen.
export const startTaskOf = (task: ApiTask) =>
	taskVerb.with({
		ref: task.ref,
		title: task.title,
		verb: 'start',
		...(hasTaskRun(task) ? { hasRun: true } : {}),
	});

export const describeAdded = (label: string, title: string): string =>
	`Added a task to ${label}: ${title}. It waits until you start it.`;

// words: what was asked for, whole; title: the short name written from them.
export const NEW_TASK_FIELDS = {
	words: z.string().min(1).max(TASK_LIMITS.body),
	title: z.string().min(1).max(TASK_LIMITS.title),
};

// The words are what the task is about, unless its name already says all of them.
export const toNewTask = (
	workstream: string,
	{ words, title }: { words: string; title: string },
): ApiRequest =>
	taskCreateRequest({
		workstream,
		title,
		...(toTaskTitle(words) === title ? {} : { body: words }),
	});

export const createTask = defineMutation({
	name: 'create-task',
	fields: z.object({ workstream: ref, label: z.string(), ...NEW_TASK_FIELDS }),
	run: async ({ fields, api }) =>
		outcomeOf(
			await run(api, toNewTask(fields.workstream, fields)),
			describeAdded(fields.label, fields.title),
		),
});

export const runSavedTool = defineMutation({
	name: 'run-saved-tool',
	fields: z.object({
		toolId: z.string().min(1),
		name: z.string(),
		workstream: ref,
		label: z.string(),
		where: z.enum(['main', 'task']),
	}),
	run: async ({ fields, api }) => {
		const result = await run(api, toolRunRequest(fields.toolId, fields.workstream, fields.where));

		return outcomeOf(
			result,
			fields.where === 'task'
				? `${fields.name} started as a task.`
				: result.ok && result.isQueued
					? `Queued ${fields.name}: it goes to ${fields.label} once it can take it.`
					: `Sent ${fields.name} to ${fields.label}.`,
		);
	},
});

export const removeSavedTool = defineMutation({
	name: 'remove-saved-tool',
	fields: z.object({ toolId: z.string().min(1), name: z.string() }),
	run: async ({ fields, api }) =>
		outcomeOf(await run(api, toolRemoveRequest(fields.toolId)), `Deleted ${fields.name}.`),
});

// A session whose Claude stopped by itself: the words waiting for it are sent once it is back.
export const restartSession = defineMutation({
	name: 'restart-session',
	fields: z.object({ ref, label: z.string() }),
	run: async ({ fields, api }) =>
		outcomeOf(
			await run(
				api,
				isTaskRef(fields.ref) ? taskRequest(fields.ref, 'start') : activateRequest(fields.ref),
			),
			`Restarting ${fields.label}.`,
		),
});

export const MUTATIONS = [
	sendWords,
	interruptSession,
	activateSession,
	answerAsk,
	decideDenial,
	decideQueued,
	serversLifecycle,
	fixServer,
	openServerPage,
	setupNext,
	taskVerb,
	createTask,
	runSavedTool,
	removeSavedTool,
	restartSession,
];
