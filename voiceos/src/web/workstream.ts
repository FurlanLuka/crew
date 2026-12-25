import { TASK_STATUS_LABELS, type TaskFact, type TaskInfo } from '../shared/tasks.js';
import { formatAge } from '../state/working.js';
import { countOf } from './count.js';

const ageSince = (iso: string | undefined, now: number): string | null => {
	const at = iso ? Date.parse(iso) : Number.NaN;

	return Number.isNaN(at) ? null : formatAge(now - at);
};

// Which limit stopped a task, if one did: the only time a budget or a round count is shown.
export const describeLimitHit = (task: Pick<TaskInfo, 'budget' | 'rounds'>): string | null => {
	const { limit, spent } = task.budget;

	if (limit && spent >= limit) {
		return `spent its $${limit}`;
	}

	if (task.rounds.limit && task.rounds.count >= task.rounds.limit) {
		return `${countOf(task.rounds.limit, 'run')}, its limit`;
	}

	return null;
};

export interface StatusBlock {
	label: string;
	// "updated 20s ago", or where a note came from.
	note: string | null;
	sentence: string | null;
	facts: TaskFact[];
	// A note's own text: what a task that has not run yet is about.
	body: string | null;
}

// What of a task its details say.
export type TaskStory = Pick<
	TaskInfo,
	| 'status'
	| 'summary'
	| 'facts'
	| 'body'
	| 'budget'
	| 'rounds'
	| 'from'
	| 'updated'
	| 'closed'
	| 'handed'
> & { run?: { started: string } };

// The one block every task opens with: its status, one sentence, label/value lines. The runs it had
// and a limit it hit are lines like any other; a budget nobody hit is never shown.
export const describeStatusBlock = (task: TaskStory, now: number): StatusBlock => {
	const updated = ageSince(task.updated, now);
	const limit = describeLimitHit(task);
	const runs = task.rounds.count;
	const started = task.run ? ageSince(task.run.started, now) : null;
	const extra: TaskFact[] = [
		...(runs > 0
			? [
					{
						label: 'Runs',
						value: `${countOf(runs, 'run')}${started ? ` · this one started ${started} ago` : ''}`,
					},
				]
			: []),
		...(limit ? [{ label: 'Stopped', value: `It ${limit}` }] : []),
		...(task.handed ? [{ label: 'Handed', value: 'To the main session' }] : []),
		...(task.from ? [{ label: 'From', value: task.from }] : []),
	];
	const body = task.body?.trim() || null;

	return {
		label: task.closed ? 'Closed' : task.handed ? 'Handed over' : TASK_STATUS_LABELS[task.status],
		note: updated ? `updated ${updated} ago` : null,
		sentence: task.summary?.trim() || null,
		facts: [...(task.facts ?? []), ...extra],
		// Once the task speaks for itself, its brief is in its first message.
		body: task.summary || runs > 0 ? null : body,
	};
};
