// Two cards beside the big one about tasks as crew keeps them: everything known of one task, and the
// closed ones, which have no session left to open. Either reopens a closed task.
import { action, type MaybeAction } from '../workspace/define-tool.js';
import { z } from 'zod';
import type { ApiTask } from '../../../api/schema.js';
import { countOf } from '../../count.js';
import { SIDE, TOOL } from '../../../shared/os-tools.js';
import { ClosedTasksCard } from '../ClosedTasksCard.js';
import { canHandTask, canStartTask, startLabelOf, stateOfTask } from '../look.js';
import { describeCloseQuestion } from '../task-filters.js';
import { listClosedTasks, SHOWN_CLOSED } from '../task-story.js';
import { TaskDetailsCard } from '../TaskDetailsCard.js';
import { defineCollection, defineTool } from './kit.js';
import { startTaskOf, taskVerb } from './mutations.js';
import { openRef } from './session-tools.js';

const reopen = (task: ApiTask) =>
	taskVerb.with({ ref: task.ref, title: task.title, verb: 'reopen' });

// --- One task ---

export interface TaskDetailsData {
	// null: crew has no such task.
	task: ApiTask | null;
}

export const taskDetailsActions = ({ task }: TaskDetailsData): MaybeAction[] => {
	if (!task) {
		return [];
	}

	if (task.isClosed) {
		return [
			action('reopen', 'Reopen this task', reopen(task), {
				hint: '“reopen it”, “open it again”; it waits until you start it',
			}),
			action('closed', 'Back to the closed tasks', {
				tool: TOOL.closedTasks,
				args: { workstream: task.workstream },
			}),
		];
	}

	const verb = (name: 'stop' | 'hand' | 'close') =>
		taskVerb.with({ ref: task.ref, title: task.title, verb: name });

	return [
		action('open', 'Open its session', openRef(task.ref), { placement: 'new' }),
		canStartTask(task) &&
			action('start', `${startLabelOf(task)} this task`, startTaskOf(task), {
				group: 'start_task',
				hint: 'only when asked to start it',
			}),
		task.isRunning &&
			action('stop', 'Stop this task', verb('stop'), {
				group: 'stop_task',
				hint: 'ends its session; the task stays open: “stop the task”',
			}),
		canHandTask(task) &&
			action('hand', 'Hand this task over to the main session', verb('hand'), {
				group: 'hand_task',
				confirm: `Hand ${task.title} over to the main session?`,
				hint: 'only when asked to hand it over',
			}),
		action('close_task', 'Close this task', verb('close'), {
			confirm: describeCloseQuestion([task]),
			destructive: true,
			hint: 'only when the task itself is to be closed, e.g. “close the task”; “close this” closes the card',
		}),
	];
};

export const taskDetails = defineTool({
	name: TOOL.taskDetails,
	fields: z.object({ ref: z.string().min(1) }),
	...SIDE,
	load: async ({ fields, api }): Promise<TaskDetailsData> => ({
		task: (await api.load({ kind: 'tasks' })).tasks.find((each) => each.ref === fields.ref) ?? null,
	}),
	describe: ({ data: { task }, fields }) => ({
		title: task?.title ?? fields.ref,
		spokenTitle: 'the task’s details',
		subtitle: task ? `task #${task.n} of ${task.workstream}` : 'No longer in crew',
		speech: task ? `${task.title}: ${stateOfTask(task)}.` : 'That task is gone.',
		context: {
			pane: "one task's details",
			...(task ? { task: task.title, number: task.n, state: stateOfTask(task) } : {}),
		},
	}),
	actions: ({ data }) => taskDetailsActions(data),
	component: TaskDetailsCard,
});

export const taskDetailsAction = (ref: string): MaybeAction =>
	action('task_details', "Show this task's details", taskDetails.with({ ref }), {
		placement: 'beside',
		suggest: false,
		hint: 'what the task is about, its facts and runs: “task details”, “what is this task about”',
	});

// --- The closed ones ---

export interface ClosedTasksData {
	// The newest, up to SHOWN_CLOSED.
	tasks: ApiTask[];
	total: number;
}

export const closedTasks = defineCollection({
	name: TOOL.closedTasks,
	// No workstream: every one's.
	fields: z.object({ workstream: z.string().optional() }),
	...SIDE,
	load: async ({ fields, api }): Promise<ClosedTasksData> =>
		listClosedTasks((await api.load({ kind: 'tasks' })).tasks, fields.workstream),
	describe: ({ data, fields }) => ({
		title: 'Closed tasks',
		spokenTitle: 'the closed tasks',
		subtitle: `${fields.workstream ?? 'every workstream'} · closed in the last 7 days`,
		summary: `${data.total} closed`,
		speech:
			data.total === 0
				? 'No tasks closed in the last 7 days.'
				: `${countOf(data.total, 'closed task')}${data.total > SHOWN_CLOSED ? `, the newest ${SHOWN_CLOSED} shown` : ''}.`,
		context: { pane: 'closed tasks: they can be reopened', total: data.total },
	}),
	rows: {
		items: (data) => data.tasks,
		id: (task) => task.ref,
		label: (task) => task.title,
		hint: (task) => `task ${task.n} in ${task.workstream}`,
		line: (task) => `${task.title} (#${task.n}, closed)`,
		open: (task) => taskDetails.with({ ref: task.ref }),
	},
	actions: ({ data, fields }) => [
		...data.tasks.map((task) =>
			action(`reopen:${task.ref}`, `Reopen ${task.title}`, reopen(task), {
				group: `reopen:${task.ref}`,
				suggest: false,
				hint: `task ${task.n} in ${task.workstream}`,
			}),
		),
		fields.workstream !== undefined &&
			action('tasks', 'Back to the open tasks', {
				tool: TOOL.workstreamTasks,
				args: { workstream: fields.workstream },
			}),
	],
	component: ClosedTasksCard,
});

// A workstream's, or every one's; on the Tasks card it takes that card's place.
export const closedTasksAction = (workstream: string | null): MaybeAction =>
	action(
		'closed_tasks',
		'Show the closed tasks',
		closedTasks.with(workstream ? { workstream } : {}),
		{
			placement: 'beside',
			suggest: false,
			hint: 'the tasks already closed, to look at or reopen: “show closed tasks”, “reopen a task”',
		},
	);
