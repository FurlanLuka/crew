// What a task says about itself, pure: the block its details open with (the page's own words for it), and
// the closed ones, newest first.
import type { ApiTask } from '../../api/schema.js';
import { describeStatusBlock, type StatusBlock } from '../workstream.js';

export const storyOf = ({ isHanded, ...task }: ApiTask, now: number): StatusBlock =>
	describeStatusBlock({ ...task, ...(isHanded ? { handed: 'main' } : {}) }, now);

// The rest are counted: a list of everything ever closed is no list to look through.
export const SHOWN_CLOSED = 30;

const closedAt = (task: ApiTask): number => Date.parse(task.closed ?? task.updated) || 0;

export const listClosedTasks = (
	tasks: ApiTask[],
	workstream?: string,
): { tasks: ApiTask[]; total: number } => {
	const closed = tasks
		.filter((task) => task.isClosed && (!workstream || task.workstream === workstream))
		.sort((a, b) => closedAt(b) - closedAt(a));

	return { tasks: closed.slice(0, SHOWN_CLOSED), total: closed.length };
};
