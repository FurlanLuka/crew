// Tasks by voice: one added to a workstream named, and tasks closed by number, title, status or age.
// crew has no hard delete, so "delete" is a close: the copy goes to the trash, an unmerged branch is
// kept. "Close task 4" and nothing else closes that one at once, unless it is running. A close by filter
// opens the Close tasks card first: it asks with the count and the numbers, and only its yes closes them,
// each through the task close path one after another.
import { action, type MaybeAction, param, root } from '../workspace/define-tool.js';
import type { ActionSpec, MutationResult } from '../../../shared/os-protocol.js';
import { z } from 'zod';
import type { ApiTask } from '../../../api/schema.js';
import { describeRefusal, taskRequest } from '../adapt.js';
import { CloseTasksCard } from '../CloseTasksCard.js';
import { countOf } from '../../count.js';
import {
	describeChoice,
	describeCloseQuestion,
	describeFilter,
	findWorkstream,
	matchTasks,
	numberSaid,
	spokenNumber,
	parseOlderThan,
	STATUS_FILTERS,
	type StatusFilter,
	type TaskFilter,
} from '../task-filters.js';
import { defineMutation, defineTool } from './kit.js';
import {
	createTask,
	describeAdded,
	NEW_TASK_FIELDS,
	outcomeOf,
	run,
	taskVerb,
	toNewTask,
} from './mutations.js';
import { SIDE, TOOL } from '../../../shared/os-tools.js';
import { openByRefActions } from './session-tools.js';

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
	// One number, a task in several workstreams: which one is asked, and nothing closes as a set.
	isChoice: boolean;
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
	const matches = matchTasks(tasks, filter);
	const n = numberSaid(fields.task);
	// A number is one task's: said again once it is closed, that is the answer.
	const closed =
		n !== null &&
		matches.length === 0 &&
		workstream &&
		tasks.some((task) => task.workstream === workstream.ref && task.n === n && task.isClosed);

	const readProblem = (): string | null => {
		if (named?.kind === 'none') {
			return `No workstream is called ${fields.named}.`;
		}

		if (named?.kind === 'many') {
			return `${fields.named} could be ${named.workstreams.map((each) => each.label).join(' or ')}: say which.`;
		}

		if (olderThan === null) {
			return `I can't read “${fields.olderThan}” as an age. Say “yesterday”, “a week” or a date.`;
		}

		return closed ? `Task #${n} is already closed.` : null;
	};

	const problem = readProblem();

	return {
		scope,
		matches: problem ? [] : matches,
		filter: words,
		problem,
		isChoice: !problem && n !== null && matches.length > 1,
	};
};

// What the question still covers, as the list stands now: the same data while nothing closed, so a
// card that reports it settles.
export const stillOpen = (data: CloseTasksData, tasks: ApiTask[]): CloseTasksData => {
	const open = new Set(tasks.filter((task) => !task.isClosed).map((task) => task.ref));
	const matches = data.matches.filter((task) => open.has(task.ref));

	if (matches.length === data.matches.length) {
		return data;
	}

	return {
		...data,
		matches,
		problem: matches.length === 0 ? 'Closed. Nothing is left to close here.' : null,
	};
};

export const describeCloseTasks = (data: CloseTasksData) => {
	const question = describeCloseQuestion(data.matches);
	const where = data.scope === EVERYWHERE ? '' : ` in ${data.scope}`;
	const ask = data.isChoice
		? describeChoice(data.matches)
		: `${question} Say yes to close ${data.matches.length === 1 ? 'it' : 'them'}.`;

	return {
		title: 'Close tasks',
		spokenTitle: 'the tasks to close',
		subtitle: `${data.filter} · ${data.scope}`,
		summary: countOf(data.matches.length, 'task'),
		speech:
			data.problem ?? (data.matches.length === 0 ? `No ${data.filter}${where} to close.` : ask),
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

const tasksCardOf = (workstream: string) => ({
	tool: TOOL.workstreamTasks,
	args: { workstream },
});

// One after another, through the task close path: a refusal (a running session, a task gone) is
// said and the rest still close.
export const closeTasks = defineMutation({
	name: 'close-listed-tasks',
	fields: z.object({
		tasks: z.array(z.object({ ref: z.string().min(1), n: z.number() })).min(1),
		// The workstream whose tasks card takes the question's place.
		workstream: z.string().optional(),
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

		const result = describeCloseOutcomes(outcomes);

		return result.status === 'done' && fields.workstream
			? { ...result, open: tasksCardOf(fields.workstream) }
			: result;
	},
});

const closeOf = (tasks: ApiTask[], workstream: string | undefined) =>
	closeTasks.with({
		tasks: tasks.map((each) => ({ ref: each.ref, n: each.n })),
		...(workstream ? { workstream } : {}),
	});

// The card is the question: its yes closes what it lists, its no closes the card. Either way the
// workstream's tasks are back when it was about one workstream.
export const closeTasksActions = (data: CloseTasksData, fields: CloseFields): MaybeAction[] => [
	data.matches.length > 0 &&
		!data.isChoice &&
		action(
			'close_listed',
			data.matches.length === 1 ? 'Yes, close it' : 'Yes, close them',
			closeOf(data.matches, fields.workstream),
			{
				destructive: true,
				reply: 'yes',
				hint: `only a yes to this card's question: “yes”, “yes, close them”, “do it”; closes the ${countOf(data.matches.length, 'task')} it lists`,
			},
		),
	...(data.isChoice
		? data.matches.map((each) =>
				action(
					`close_one:${each.ref}`,
					`Close the one in ${each.workstream}`,
					closeOf([each], each.workstream),
					{ destructive: true, confirm: describeCloseQuestion([each]) },
				),
			)
		: []),
	action('keep', 'No, keep them', fields.workstream ? tasksCardOf(fields.workstream) : 'close', {
		reply: 'no',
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
	// Asked for from anywhere it is the big card, which the sidebar opens sessions through.
	...openByRefActions(),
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

type ClosableTask = Pick<ApiTask, 'ref' | 'workstream' | 'n' | 'title' | 'isRunning'>;

const closeWords = (n: number): string[] =>
	['close', 'delete'].flatMap((verb) =>
		[`${n}`, spokenNumber(n)].flatMap((said) => [
			`${verb} task ${said}`,
			`${verb} task number ${said}`,
		]),
	);

// "Close task 4", said alone, closes it: the number is the yes. Anything longer, and one that is still
// running, goes to the card, which asks. onScreen: closed on its own card, its main session takes its
// place.
export const closeNowActions = (tasks: ClosableTask[], onScreen?: string): MaybeAction[] =>
	tasks.map(
		(task) =>
			!task.isRunning &&
			action(
				`close_now:${task.ref}`,
				`Close task #${task.n}`,
				taskVerb.with({
					ref: task.ref,
					title: `task #${task.n} ${task.title}`,
					verb: 'close',
					...(task.ref === onScreen ? { parent: task.workstream } : {}),
				}),
				{ destructive: true, suggest: false, exact: { words: closeWords(task.n), isOnly: true } },
			),
	);

// Where every workstream's tasks are listed, a number two of them share names neither.
export const withOwnNumber = <T extends { n: number }>(tasks: T[]): T[] =>
	tasks.filter((task) => tasks.filter((each) => each.n === task.n).length === 1);

// A task added to a workstream named in the words, from anywhere.
export const createTaskNamed = defineMutation({
	name: 'create-task-named',
	fields: z.object({ named: z.string().min(1), ...NEW_TASK_FIELDS }),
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

		return outcomeOf(
			await run(api, toNewTask(found.workstream.ref, fields)),
			describeAdded(found.workstream.label, fields.title),
		);
	},
});

// A task is added only when one is asked for in so many words: anything else said beside a session is for
// that session, however much it sounds like work to do.
const NEW_TASK_SAID = [
	'new task',
	'another task',
	'add task',
	'add a task',
	'create task',
	'create a task',
	'make a task',
	'start a task',
	'open a task',
];

// The words as they were said, and a short name written from them.
const NEW_TASK_PARAMS = {
	words: param.text('What the task should do', {
		verbatim: true,
		question: 'What should the task do?',
	}),
	title: param.text('Its short name', { names: 'words' }),
};

// Said, it asks what it is about when nothing says, then for a yes. The card's own form adds it directly.
export const newTaskAction = (workstream: string, label: string): MaybeAction =>
	action('new_task', 'Add a task', createTask.with({ workstream, label }), {
		params: NEW_TASK_PARAMS,
		said: NEW_TASK_SAID,
		confirm: `Add a task to ${label}: {title}?`,
		suggest: false,
		hint: 'only when a new task is asked for: “new task: fix the cart totals”, “create a task to …”, “I want to create a new task”; work to do now is for the session, not a task',
	});

// From anywhere: a card's own takes the workstream on screen.
export const newTaskRoot = (id: string): ActionSpec =>
	root(id, 'Add a task to a workstream by its name', createTaskNamed, {
		params: {
			named: param.text('The workstream named, e.g. "store-front"; empty when none is', {
				question: 'In which workstream?',
			}),
			...NEW_TASK_PARAMS,
		},
		said: NEW_TASK_SAID,
		confirm: 'Add a task to {named}: {title}?',
		suggest: false,
		hint: 'only when a new task is asked for and a workstream is named, or none is on screen: “add a task to store-front to fix the cart totals”, “new task in store-api: …”',
	});

export const TASK_MUTATIONS = [closeTasks, createTaskNamed];
