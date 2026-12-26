// Which tasks a spoken close means, pure: a status, an age, a number or words of a title, in one
// workstream or every one; the question asked before any of them closes; and the workstream a name
// said means. crew has no hard delete: closing is the only way a task goes.
import { withoutFullStop } from '../../shared/full-stop.js';
import type { ApiTask, ApiWorkstream } from '../../api/schema.js';
import { countOf } from '../count.js';

// As said: "close all handed-over tasks", "close the done ones", "close them all".
export const STATUS_FILTERS = [
	'handed over',
	'done',
	'not started',
	'needs you',
	'working',
	'all open',
] as const;

export type StatusFilter = (typeof STATUS_FILTERS)[number];

export interface TaskFilter {
	// A workstream's ref; absent: every workstream.
	workstream?: string | undefined;
	status?: StatusFilter | undefined;
	// Made before this moment (epoch ms).
	olderThan?: number | undefined;
	// A number ("4", "#4") or words of its title ("the checkout retry").
	task?: string | undefined;
}

const DAY_MS = 24 * 60 * 60 * 1000;

const UNIT_MS: Record<string, number> = {
	minute: 60 * 1000,
	hour: 60 * 60 * 1000,
	day: DAY_MS,
	week: 7 * DAY_MS,
	month: 30 * DAY_MS,
};

const NUMBER_WORDS: Record<string, number> = {
	a: 1,
	an: 1,
	one: 1,
	two: 2,
	three: 3,
	four: 4,
	five: 5,
	six: 6,
	seven: 7,
	ten: 10,
	fourteen: 14,
	thirty: 30,
};

const MONTHS = [
	'jan',
	'feb',
	'mar',
	'apr',
	'may',
	'jun',
	'jul',
	'aug',
	'sep',
	'oct',
	'nov',
	'dec',
] as const;

const startOfDay = (at: number): number => {
	const day = new Date(at);

	day.setHours(0, 0, 0, 0);

	return day.getTime();
};

const monthOf = (word: string): number => MONTHS.findIndex((month) => word.startsWith(month));

// "December 1", "1 December", "Dec 1, 2026": the start of that day, in this year unless said.
const parseDayAndMonth = (text: string, now: number): number | null => {
	const words = text.replace(/,/g, ' ').split(/\s+/).filter(Boolean);
	const month = words.map(monthOf).find((index) => index >= 0);
	const numbers = words.map((word) => Number.parseInt(word, 10)).filter(Number.isFinite);
	const day = numbers.find((value) => value >= 1 && value <= 31);
	const year = numbers.find((value) => value > 31) ?? new Date(now).getFullYear();

	return month === undefined || day === undefined ? null : new Date(year, month, day).getTime();
};

// How old a task must be to match, as said, to the moment it must be made before; null: not an age
// this reads. "yesterday" is the start of yesterday, "a week" seven days back from now, a date the
// start of that day.
export const parseOlderThan = (said: string, now: number): number | null => {
	const text = said
		.toLowerCase()
		.replace(/^(older than|before|from before)\s+/, '')
		.replace(/\s+(old|ago)$/, '')
		.trim();

	if (text === 'today') {
		return startOfDay(now);
	}

	if (text === 'yesterday') {
		return startOfDay(now) - DAY_MS;
	}

	if (/^last (week|month)$/.test(text)) {
		return now - (UNIT_MS[text.slice(5)] ?? 0);
	}

	const relative = /^(\d+|[a-z]+)\s+(minute|hour|day|week|month)s?$/.exec(text);

	if (relative?.[1] && relative[2]) {
		const count = /^\d+$/.test(relative[1])
			? Number.parseInt(relative[1], 10)
			: NUMBER_WORDS[relative[1]];
		const unit = UNIT_MS[relative[2]];

		return count && unit ? now - count * unit : null;
	}

	if (/^\d{4}-\d{2}-\d{2}$/.test(text)) {
		const [year, month, day] = text.split('-').map(Number);

		return year && month && day ? new Date(year, month - 1, day).getTime() : null;
	}

	return parseDayAndMonth(text, now);
};

const matchesStatus = (task: ApiTask, status: StatusFilter | undefined): boolean => {
	switch (status) {
		case undefined:
		case 'all open':
			return true;
		case 'handed over':
			return task.isHanded;
		case 'done':
			return !task.isHanded && task.status === 'done';
		case 'not started':
			return !task.isHanded && task.status === 'not_started' && !task.isRunning;
		case 'needs you':
			return !task.isHanded && task.status === 'needs_you';
		case 'working':
			return !task.isHanded && (task.isRunning || task.status === 'working');
	}
};

const normal = (text: string): string =>
	text
		.toLowerCase()
		.replace(/[^\p{L}\p{N}]+/gu, ' ')
		.trim();

// Words that say "a task" and nothing about which.
const FILLER = new Set(['the', 'task', 'tasks', 'number', 'one', 'a', 'an']);

const ONES = [
	...['', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'],
	...['eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen'],
	...['eighteen', 'nineteen'],
];
const TENS = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];

// "four", "twenty one", as a transcript may write it; digits from a hundred on.
export const spokenNumber = (n: number): string =>
	n < 1 || n > 99 ? `${n}` : (ONES[n] ?? `${TENS[Math.floor(n / 10)]} ${ONES[n % 10]}`.trim());

// The number a task is named by: "4", "#4", "task number 4"; null when it is named by words.
export const numberSaid = (said: string | undefined): number | null => {
	const digits = /^(?:the\s+)?(?:task\s*)?(?:number\s*)?#?\s*(\d+)$/i.exec(said?.trim() ?? '')?.[1];

	return digits ? Number.parseInt(digits, 10) : null;
};

const matchesTask = (task: ApiTask, said: string | undefined): boolean => {
	if (!said?.trim()) {
		return true;
	}

	const number = numberSaid(said);

	if (number !== null) {
		return task.n === number;
	}

	const words = normal(said)
		.split(' ')
		.filter((word) => word && !FILLER.has(word));

	return words.length > 0 && words.every((word) => normal(task.title).includes(word));
};

// The open tasks a filter means, by workstream, then number.
export const matchTasks = (tasks: ApiTask[], filter: TaskFilter): ApiTask[] =>
	tasks
		.filter((task) => !task.isClosed)
		.filter((task) => !filter.workstream || task.workstream === filter.workstream)
		.filter((task) => matchesStatus(task, filter.status))
		.filter(
			(task) =>
				filter.olderThan === undefined || (Date.parse(task.created) || 0) < filter.olderThan,
		)
		.filter((task) => matchesTask(task, filter.task))
		.sort((a, b) => a.workstream.localeCompare(b.workstream) || a.n - b.n);

const LISTED = 8;

// "#4", or "store-front/main#4" when the tasks span workstreams.
const numberOf = (task: ApiTask, isOneWorkstream: boolean): string =>
	isOneWorkstream ? `#${task.n}` : `${task.workstream}#${task.n}`;

// What is asked before anything closes, with what happens to the copies: "Close task #4 Checkout
// retry? Its copy goes to the trash; its branch is kept if unmerged." / "Close 5 tasks (#2, #4, #7,
// #9, #11)? …".
export const describeCloseQuestion = (tasks: ApiTask[]): string => {
	const isOneWorkstream = new Set(tasks.map((task) => task.workstream)).size <= 1;
	const [only] = tasks;

	if (only && tasks.length === 1) {
		return `Close task ${numberOf(only, isOneWorkstream)} ${only.title}? Its copy goes to the trash; its branch is kept if unmerged.`;
	}

	const listed = tasks.slice(0, LISTED).map((task) => numberOf(task, isOneWorkstream));
	const more = tasks.length > LISTED ? ` and ${tasks.length - LISTED} more` : '';

	return `Close ${countOf(tasks.length, 'task')} (${listed.join(', ')}${more})? Their copies go to the trash; their branches are kept if unmerged.`;
};

// One number, several workstreams: "Task #4 is in store-front/main and store-api/main. Which one?"
export const describeChoice = (tasks: ApiTask[]): string =>
	`Task #${tasks[0]?.n} is in ${tasks.map((task) => task.workstream).join(' and ')}. Which one?`;

// What the filter is, in words, for "No handed-over tasks in store-front/main to close.".
export const describeFilter = (filter: TaskFilter, olderThanSaid?: string): string => {
	const status =
		filter.status && filter.status !== 'all open' ? `${filter.status.replace(' ', '-')} ` : 'open ';
	const named = filter.task ? ` matching “${filter.task}”` : '';
	const age = olderThanSaid ? ` older than ${olderThanSaid.replace(/^older than\s+/i, '')}` : '';

	return `${status}tasks${named}${age}`;
};

// A title as said: a transcript ends its sentence with a full stop a task's title never has.
export const toTaskTitle = (said: string): string => withoutFullStop(said.trim()).trim();

export type WorkstreamMatch =
	| { kind: 'one'; workstream: ApiWorkstream }
	| { kind: 'none' }
	| { kind: 'many'; workstreams: ApiWorkstream[] };

// The workstream a name said means: its label, its given name or its ref holding the words, and an
// exact one winning over the rest ("store-front" over "store-front-admin").
export const findWorkstream = (workstreams: ApiWorkstream[], said: string): WorkstreamMatch => {
	const byRef = workstreams.find((each) => each.ref === said.trim());

	// A click names it by its ref, its machine included: a label another machine shares never competes.
	if (byRef) {
		return { kind: 'one', workstream: byRef };
	}

	const wanted = normal(said);
	const names = (each: ApiWorkstream) =>
		[each.label, each.name ?? '', each.ref, each.ref.split('/')[0] ?? ''].map(normal);
	const exact = workstreams.filter((each) => names(each).includes(wanted));
	const holding = workstreams.filter((each) => names(each).some((name) => name.includes(wanted)));
	const found = exact.length > 0 ? exact : holding;
	const [only] = found;

	if (!wanted || found.length === 0) {
		return { kind: 'none' };
	}

	return only && found.length === 1
		? { kind: 'one', workstream: only }
		: { kind: 'many', workstreams: found };
};
