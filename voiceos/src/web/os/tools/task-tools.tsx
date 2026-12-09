// Tasks by voice: one added to a workstream named, and tasks closed by number, title, status or age.
// crew has no hard delete, so "delete" is a close: the copy goes to the trash, an unmerged branch is
// kept. A close by filter opens the Close tasks card first: it asks with the count and the numbers,
// and only its yes closes them, each through the task close path one after another.
import { action, type MaybeAction, param } from '@furlanluka/gen-ui-react/define-tool';
import type { MutationResult } from '@furlanluka/gen-ui-workspace/protocol';
import { z } from 'zod';
import type { ApiTask } from '../../../api/schema.js';
import { describeRefusal, taskCreateRequest, taskRequest } from '../adapt.js';
import { CloseTasksCard } from '../CloseTasksCard.js';
import { countOf } from '../../count.js';
import {
	describeCloseQuestion,
	describeFilter,
	findWorkstream,
	matchTasks,
	parseOlderThan,
	toTaskTitle,
	STATUS_FILTERS,
	type StatusFilter,
	type TaskFilter,
} from '../task-filters.js';
import { defineMutation, defineTool } from './kit.js';
import { outcomeOf } from './mutations.js';
import { SIDE, TOOL } from '../../../shared/genui-tools.js';

// What the close takes when said; the workstream on screen is fixed by the action that offers it.
export const CLOSE_PARAMS = {
	task: param.text('A task number ("4") or words of its title, when one task is named'),
	status: param.oneOf(STATUS_FILTERS, {
		clearable: true,
		description: 'Which tasks by status; "them all" or "every task" is all open',
	}),
	olderThan: param.text(
		'How old, as said: "yesterday", "a week", "3 days", "December 1"; only when an age is said',
	),
};

// A workstream named in the words, for a close from anywhere.
export const NAMED_CLOSE_PARAMS = {
	...CLOSE_PARAMS,
	named: param.text('The workstream named, e.g. "store-front"; only when one is named'),
};

const closeFields = z.object({
	// A workstream's ref, fixed by the card that offers it.
	workstream: z.string().optional(),
	named: z.string().optional(),
	task: z.string().optional(),
	status: z.enum(STATUS_FILTERS).nullable().optional(),
	olderThan: z.string().optional(),
});

type CloseFields = z.infer<typeof closeFields>;

export interface CloseTasksData {
	// Where it looked: a workstream's label, or "every workstream".
	scope: string;
	matches: ApiTask[];
	// What the filter is, in words; or why there is none ("No workstream is called …").
	filter: string;
	problem: string | null;
}

const EVERYWHERE = 'every workstream';

// The filter the words make, against what is listed now: a name resolved, an age read.
export const toCloseData = (
	fields: CloseFields,
	tasks: ApiTask[],
	workstreams: Parameters<typeof findWorkstream>[0],
	now: number,
): CloseTasksData => {
	const named = fields.named?.trim() ? findWorkstream(workstreams, fields.named) : null;
	const fixed = fields.workstream
		? workstreams.find((each) => each.ref === fields.workstream)
		: undefined;
	const workstream = named?.kind === 'one' ? named.workstream : fixed;
	const scope = workstream?.label ?? fields.workstream ?? EVERYWHERE;
	const olderThan = fields.olderThan?.trim() ? parseOlderThan(fields.olderThan, now) : undefined;
	const filter: TaskFilter = {
		workstream: workstream?.ref ?? fields.workstream,
		status: (fields.status ?? undefined) as StatusFilter | undefined,
		olderThan: olderThan ?? undefined,
		task: fields.task,
	};
	const words = describeFilter(filter, fields.olderThan?.trim() || undefined);
	const problem =
		named?.kind === 'none'
			? `No workstream is called ${fields.named}.`
			: named?.kind === 'many'
				? `${fields.named} could be ${named.workstreams.map((each) => each.label).join(' or ')}: say which.`
				: olderThan === null
					? `I can't read “${fields.olderThan}” as an age. Say “yesterday”, “a week” or a date.`
					: null;

	return {
		scope,
		matches: problem ? [] : matchTasks(tasks, filter),
		filter: words,
		problem,
	};
};

export const describeCloseTasks = (data: CloseTasksData) => {
	const question = describeCloseQuestion(data.matches);
	const where = data.scope === EVERYWHERE ? '' : ` in ${data.scope}`;

	return {
		title: 'Close tasks',
		spokenTitle: 'the tasks to close',
		subtitle: `${data.filter} · ${data.scope}`,
		summary: countOf(data.matches.length, 'task'),
		speech:
			data.problem ??
			(data.matches.length === 0
				? `No ${data.filter}${where} to close.`
				: `${question} Say yes to close ${data.matches.length === 1 ? 'it' : 'them'}.`),
		context: {
			pane: 'a question: close these tasks? nothing is closed until yes',
			scope: data.scope,
			filter: data.filter,
			tasks: data.matches.map((each) => `#${each.n} ${each.title}`),
		},
	};
};

interface CloseOutcome {
	ref: string;
	n: number;
	ok: boolean;
	reason: string;
}

// "Closed 4 tasks. #7 was refused: it is running.", one line per refusal after the count.
export const describeCloseOutcomes = (outcomes: CloseOutcome[]): MutationResult => {
	const closed = outcomes.filter((each) => each.ok).length;
	const refused = outcomes.filter((each) => !each.ok);
	const lines = refused.map((each) => `#${each.n} was refused: ${each.reason}`);
	const speech = [closed > 0 ? `Closed ${countOf(closed, 'task')}.` : '', ...lines]
		.filter(Boolean)
		.join(' ');

	return closed > 0
		? { status: 'done', speech, toast: speech }
		: { status: 'conflict', speech: speech || 'Nothing was closed.' };
};

// One after another, through the task close path: a refusal (a running session, a task gone) is
// said and the rest still close.
export const closeTasks = defineMutation({
	name: 'close-listed-tasks',
	fields: z.object({
		tasks: z.array(z.object({ ref: z.string().min(1), n: z.number() })).min(1),
	}),
	run: async ({ fields, api }) => {
		const outcomes: CloseOutcome[] = [];

		for (const each of fields.tasks) {
			const request = taskRequest(each.ref, 'close');
			const result = await api.act(request.method, request.path, request.body);

			outcomes.push({
				...each,
				ok: result.ok,
				reason: result.ok ? '' : describeRefusal(result.code, result.message),
			});
		}

		return describeCloseOutcomes(outcomes);
	},
});

// The card is the question: its yes closes what it lists, its no closes the card.
export const closeTasksActions = (data: CloseTasksData, fields: CloseFields): MaybeAction[] => [
	data.matches.length > 0 &&
		action(
			'close_listed',
			data.matches.length === 1 ? 'Yes, close it' : 'Yes, close them',
			closeTasks.with({ tasks: data.matches.map((each) => ({ ref: each.ref, n: each.n })) }),
			{
				destructive: true,
				hint: `only a yes to this card's question: “yes”, “yes, close them”, “do it”; closes the ${countOf(data.matches.length, 'task')} it lists`,
			},
		),
	action('keep', 'No, keep them', 'close', {
		hint: "a no to this card's question: “no”, “cancel”, “keep them”",
	}),
	// Other words for another set: the card asks again.
	action(
		'refilter',
		'Close tasks',
		closeTasksView.with({ ...(fields.workstream ? { workstream: fields.workstream } : {}) }),
		{
			params: fields.workstream ? CLOSE_PARAMS : NAMED_CLOSE_PARAMS,
			suggest: false,
			hint: 'another set to close, by number, title, status or age',
		},
	),
];

export const closeTasksView = defineTool({
	name: TOOL.closeTasks,
	fields: closeFields,
	...SIDE,
	load: async ({ fields, api }): Promise<CloseTasksData> => {
		const [tasks, workstreams] = await Promise.all([
			api.load({ kind: 'tasks' }),
			api.load({ kind: 'workstreams' }),
		]);

		return toCloseData(fields, tasks.tasks, workstreams.workstreams, Date.now());
	},
	describe: ({ data }) => describeCloseTasks(data),
	actions: ({ data, fields }) => closeTasksActions(data, fields),
	component: CloseTasksCard,
});

// The action a card offers for its workstream (or every one): the words fill the filter, the card
// asks before anything closes. "close this" closes the card, never a task.
export const closeTasksAction = (workstream: string | null): MaybeAction =>
	action(
		'close_tasks',
		'Close or delete tasks',
		closeTasksView.with(workstream ? { workstream } : {}),
		{
			placement: 'beside',
			params: workstream ? CLOSE_PARAMS : NAMED_CLOSE_PARAMS,
			suggest: false,
			hint: `${workstream ? "this workstream's" : "every workstream's"} tasks, by number, title, status or age: “close task 4”, “close the checkout retry task”, “close all handed-over tasks”, “delete tasks older than a week”, “close them all”; never “close this”, which closes the card`,
		},
	);

// A task added to a workstream named in the words, from anywhere.
export const createTaskNamed = defineMutation({
	name: 'create-task-named',
	fields: z.object({ named: z.string().min(1), title: z.string().min(1).max(200) }),
	run: async ({ fields, api }) => {
		const found = findWorkstream(
			(await api.load({ kind: 'workstreams' })).workstreams,
			fields.named,
		);

		if (found.kind !== 'one') {
			return {
				status: 'conflict',
				speech:
					found.kind === 'none'
						? `No workstream is called ${fields.named}.`
						: `${fields.named} could be ${found.workstreams.map((each) => each.label).join(' or ')}: say which.`,
			};
		}

		const request = taskCreateRequest(found.workstream.ref, toTaskTitle(fields.title));

		return outcomeOf(
			await api.act(request.method, request.path, request.body),
			`Added a task to ${found.workstream.label}: ${toTaskTitle(fields.title)}. It waits until you start it.`,
		);
	},
});

export const TASK_PARAMS = {
	title: param.text('What the task should do', { verbatim: true }),
};

export const TASK_MUTATIONS = [closeTasks, createTaskNamed];
