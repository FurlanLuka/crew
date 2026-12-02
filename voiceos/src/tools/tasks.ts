// Tasks and tools by voice: "make a task to look at the slow logs", "open task 7", "hand the logs
// task to the main session", "close task 2", "run review as a task". Each is the reducer action the
// page dispatches (shared/protocol.ts TaskAction): crew does the work on the workstream's machine,
// and the next listing shows what it did. A refusal comes back as a notice, never guessed here.
import {
	baseRef,
	isChatRef,
	isSetupRef,
	isTaskRef,
	splitRef,
	taskNumberOf,
	toTaskRef,
} from '../shared/machine-ref.js';
import type { State } from '../shared/protocol.js';
import { toSpokenName } from '../shared/spoken.js';
import { isTaskClosed, type TaskInfo, type ToolInfo, type ToolWhere } from '../shared/tasks.js';
import { normalizeName, resolveRef } from '../router/refs.js';
import { readLabel, readScreenRef } from '../state/helpers.js';
import { createLogger } from '../log.js';
import { toPlainWords } from './session-naming.js';
import { fail, succeed, type ToolResult } from './results.js';
import type { ToolContext } from './tools.js';

const log = createLogger('tools');

// A title the developer will hear back and see in the list: a few words, never their whole request.
const MAX_TITLE_CHARS = 80;

interface TaskToolParams {
	state: State;
	input: Record<string, unknown>;
	toolContext: ToolContext;
}

type Found<T> = { ok: true; value: T } | { ok: false; result: ToolResult };

const readText = (value: unknown): string | null =>
	typeof value === 'string' && value.trim() ? value.trim() : null;

const sayWorkstream = (state: State, ref: string): string => toSpokenName(readLabel(state, ref));

// Words that name the workstream on screen rather than another: "here", "this one", "the main
// session" (on a task's screen, its workstream's).
const SCREEN_PHRASES = new Set([
	'here',
	'this',
	'this one',
	'this workstream',
	'this session',
	'main',
	'main session',
	'the main session',
	'the main one',
	'its main session',
]);

// "in qa main", "qa main's", "the qa main workstream" → "qa main".
const readWorkstreamPhrase = (said: string): string =>
	said
		.toLowerCase()
		.replace(/[.,!?]+/g, ' ')
		.replace(/\s+/g, ' ')
		.trim()
		.replace(/^(?:in|on|for|to|of|from)\s+/, '')
		.replace(/'s$/, '')
		.replace(/\s+(?:workstream|project)$/, '')
		.trim();

// Every workstream crew lists, active or not: never a task, a plain session or setup.
const listWorkstreams = (state: State): string[] =>
	state.order.filter((ref) => !isTaskRef(ref) && !isSetupRef(ref) && !isChatRef(ref));

const joinAlternatives = (names: string[]): string =>
	names.length > 1 ? `${names.slice(0, -1).join(', ')} or ${names.at(-1)}` : (names[0] ?? '');

// A workstream said in full in the words: "qa main", "qa three", "qa/main", or its given name.
const isSaidIn = (state: State, ref: string, utterance: string): boolean => {
	const plain = toPlainWords(utterance);
	const { local } = splitRef(ref);
	const forms = [toSpokenName(local), local, state.names[ref] ?? ''].filter(Boolean);

	return utterance.trim() !== '' && forms.some((form) => plain.includes(toPlainWords(form)));
};

// "here", "this one", "the main session" in the developer's own words: the workstream on screen,
// whatever project the model also passed.
const SCREEN_WORDS = /\b(?:here|this one|this workstream|the main session)\b/i;

interface ResolveWorkstreamParams {
	state: State;
	said: string;
	// The workstream on screen (a task's screen is its workstream's).
	screen: string | null;
	// The workstreams the developer's words name.
	namedInWords: string[];
}

// A workstream as said, matched the way session names are ("qa main", "qa/main", its given name),
// else a project alone: its one workstream, the one on screen when it is the project's, or the one
// of them the developer's words named. Asked only when none of those settles it.
const resolveWorkstream = ({
	state,
	said,
	screen,
	namedInWords,
}: ResolveWorkstreamParams): Found<string> => {
	const phrase = readWorkstreamPhrase(said);
	const workstreams = listWorkstreams(state);
	const ref = resolveRef(state, phrase, workstreams);

	if (ref) {
		return { ok: true, value: ref };
	}

	const wanted = normalizeName(phrase.replace(/^the\s+/, ''));
	const ofProject = workstreams.filter(
		(listed) => normalizeName(splitRef(listed).workspace) === wanted,
	);
	const inWords = namedInWords.filter((listed) => ofProject.includes(listed));
	const settled =
		ofProject.length === 1
			? ofProject[0]
			: screen && ofProject.includes(screen)
				? screen
				: inWords.length === 1
					? inWords[0]
					: undefined;

	if (settled) {
		return { ok: true, value: settled };
	}

	if (ofProject.length > 1) {
		const question = `Which of ${toSpokenName(phrase)}'s workstreams: ${joinAlternatives(ofProject.map((listed) => sayWorkstream(state, listed)))}?`;

		return { ok: false, result: askBack(question) };
	}

	return {
		ok: false,
		result: fail(`No workstream "${said}". Ask which workstream, in a few words.`),
	};
};

// The workstream named in the words, any of them, active or not; else the one on screen (a task's
// screen is its workstream's). null with nothing named off a session: the caller decides.
const findWorkstream = (state: State, named: unknown, utterance = ''): Found<string | null> => {
	const name = readText(named);
	const screenRef = readScreenRef(state);
	const screen = screenRef ? baseRef(screenRef) : null;

	if (!name || SCREEN_PHRASES.has(readWorkstreamPhrase(name))) {
		return { ok: true, value: screen };
	}

	const namedInWords = listWorkstreams(state).filter((ref) => isSaidIn(state, ref, utterance));

	// "Run the logs tool here" with a project passed beside it: here is the screen's workstream.
	if (screen && SCREEN_WORDS.test(utterance) && namedInWords.length === 0) {
		return { ok: true, value: screen };
	}

	return resolveWorkstream({ state, said: name, screen, namedInWords });
};

// A question Voice OS asks itself, word for word: the turn ends on it, nothing guessed.
const askBack = (question: string): ToolResult => ({
	...fail(`Voice OS asked "${question}": say nothing.`),
	isFinal: true,
	reply: question,
});

interface FoundTask {
	ref: string;
	task: TaskInfo;
}

const listOpenTasks = (state: State, workstream: string | null): FoundTask[] =>
	Object.entries(state.tasks)
		.filter(([ref]) => workstream === null || ref === workstream)
		.flatMap(([ref, tasks]) =>
			tasks
				.filter((task) => !isTaskClosed(task))
				.map((task) => ({ ref: toTaskRef(ref, task.n), task })),
		);

const describeMatches = (matches: FoundTask[]): string =>
	matches.map(({ task }) => `#${task.n} ${task.title}`).join(', ');

// The task the words name: by its number ("task 7"), by words of its title ("the logs task"), or,
// named neither way, the task on screen — unless the words name another workstream, whose task is
// then asked about. A closed one is found too, so "close task 2" twice says so.
const findTask = (
	state: State,
	input: Record<string, unknown>,
	utterance = '',
): Found<FoundTask> => {
	const named = findWorkstream(state, input.workstream, utterance);

	if (!named.ok) {
		return named;
	}

	const workstream = named.value;
	const number =
		typeof input.number === 'number' && Number.isInteger(input.number) ? input.number : null;
	const title = readText(input.title);
	const screen = readScreenRef(state);

	if (number === null && !title) {
		const task = screen && isTaskRef(screen) ? findListed(state, screen) : null;
		const isNamedElsewhere =
			readText(input.workstream) !== null && workstream !== null && task !== null
				? baseRef(task.ref) !== workstream
				: false;

		if (task && !isNamedElsewhere) {
			return { ok: true, value: task };
		}

		return {
			ok: false,
			result: fail(
				workstream && isNamedElsewhere
					? `Which of ${sayWorkstream(state, workstream)}'s tasks? ${describeOpen(state, workstream)} Ask in a few words.`
					: 'No task on screen: ask which task, in a few words.',
			),
		};
	}

	if (number !== null) {
		if (workstream === null) {
			return findNumberAnywhere(state, number);
		}

		const task = findListed(state, toTaskRef(workstream, number));

		return task
			? { ok: true, value: task }
			: {
					ok: false,
					result: fail(
						`${sayWorkstream(state, workstream)} has no task ${number}. ${describeOpen(state, workstream)}`,
					),
				};
	}

	// Words of the title, matched the way session names are ("the logs task" finds "Slow logs").
	const wanted = normalizeName(title ?? '');
	const matches = listOpenTasks(state, workstream).filter(({ task }) =>
		normalizeName(task.title).includes(wanted),
	);

	if (matches.length === 1 && matches[0]) {
		return { ok: true, value: matches[0] };
	}

	return {
		ok: false,
		result: fail(
			matches.length > 1
				? `Several tasks match: ${describeMatches(matches)}. Ask which, in a few words.`
				: `No open task matches "${title}". ${workstream ? describeOpen(state, workstream) : ''}`.trim(),
		),
	};
};

// "Open task 7" off any workstream's screen: the one workstream with an open task 7, else asked.
const findNumberAnywhere = (state: State, number: number): Found<FoundTask> => {
	const matches = listOpenTasks(state, null).filter(({ task }) => task.n === number);

	if (matches.length === 1 && matches[0]) {
		return { ok: true, value: matches[0] };
	}

	if (matches.length > 1) {
		const names = matches.map(({ ref }) => sayWorkstream(state, baseRef(ref)));

		return {
			ok: false,
			result: askBack(`Task ${number} of which workstream: ${joinAlternatives(names)}?`),
		};
	}

	return { ok: false, result: askBack(`No workstream has an open task ${number}.`) };
};

const findListed = (state: State, ref: string): FoundTask | null => {
	const n = taskNumberOf(ref);
	const task = state.tasks[baseRef(ref)]?.find((listed) => listed.n === n);

	return task ? { ref, task } : null;
};

const describeOpen = (state: State, workstream: string): string => {
	const open = listOpenTasks(state, workstream);

	return open.length ? `Its open tasks: ${describeMatches(open)}.` : 'It has no open tasks.';
};

const refuseClosed = ({ task }: FoundTask): ToolResult => ({
	...succeed(`task ${task.n} is closed`),
	reply: `Task ${task.n} is closed.`,
});

// Each call's input and, when refused, why: "open task 7 said nothing" is answered from the log.
// The inputs are numbers, a few title words, a workstream and a tool name: nothing secret.
const logCall =
	(name: string, run: (params: TaskToolParams) => ToolResult) =>
	(params: TaskToolParams): ToolResult => {
		const result = run(params);

		log.info(name, {
			input: params.input,
			ok: result.ok,
			...(result.ok ? {} : { reason: result.content }),
		});

		return result;
	};

// "Make a task to look at the slow logs": a new task, Not started, in the workstream on screen
// unless one is named. Its body is the developer's words as heard: the task's agent reads them, and
// the kernel never writes what a session reads.
export const newTask = logCall('new_task', ({ state, input, toolContext }) => {
	const title = readText(input.title)?.slice(0, MAX_TITLE_CHARS);

	if (!title) {
		return fail('A task needs a title: a few words of what the developer asked.');
	}

	const named = findWorkstream(state, input.workstream, toolContext.utterance);

	if (!named.ok) {
		return named.result;
	}

	if (named.value === null) {
		return fail('No workstream on screen: ask which workstream the task is for, in a few words.');
	}

	const workstream = named.value;
	const body = toolContext.utterance?.trim() || title;
	const isForked = input.with_main_context === true;

	toolContext.dispatch({
		type: 'task_add',
		workstream,
		title,
		body,
		...(isForked ? { forkMain: true as const } : {}),
	});

	return {
		...succeed(
			`task "${title}" added to ${workstream}, Not started; Voice OS said so: say nothing`,
		),
		reply: `New task for ${sayWorkstream(state, workstream)}${isForked ? ", with the main session's context" : ''}: ${title}.`,
		recordAs: { name: 'new_task', input: { ...input, workstream } },
	};
});

// "Open task 7", "show me the logs task": the task's session on screen.
export const openTask = logCall('open_task', ({ state, input, toolContext }) => {
	const found = findTask(state, input, toolContext.utterance);

	if (!found.ok) {
		return found.result;
	}

	const { ref, task } = found.value;

	if (isTaskClosed(task) || !state.sessions[ref]) {
		return refuseClosed(found.value);
	}

	toolContext.dispatch({ type: 'switch_view', view: { kind: 'session', ref } });

	return {
		...succeed(`showing ${ref}; Voice OS said so: say nothing`),
		reply: `Task ${task.n}: ${task.title}.`,
		recordAs: { name: 'open_task', input: { ...input, ref } },
	};
});

// "Hand the logs task to the main session": crew's hand-over text goes to the workstream's main
// session as information, never an instruction.
export const handTask = logCall('hand_task', ({ state, input, toolContext }) => {
	const found = findTask(state, input, toolContext.utterance);

	if (!found.ok) {
		return found.result;
	}

	const { ref, task } = found.value;

	if (isTaskClosed(task)) {
		return refuseClosed(found.value);
	}

	toolContext.dispatch({ type: 'task_hand', ref });

	return {
		...succeed(`handed ${ref} to its main session; Voice OS said so: say nothing`),
		reply: `Handed task ${task.n} to ${sayWorkstream(state, baseRef(ref))}'s main session.`,
		recordAs: { name: 'hand_task', input: { ...input, ref } },
	};
});

// "Close task 2": crew trashes its scratch copy and decides its branches. One still working is
// asked about first: closing stops its agent, and crew closes it once its run is released. Either
// way "Closed" is said only when crew has closed it (state/tasks.ts reduceClosed).
export const closeTask = logCall('close_task', ({ state, input, toolContext }) => {
	const found = findTask(state, input, toolContext.utterance);

	if (!found.ok) {
		return found.result;
	}

	const { ref, task } = found.value;

	if (isTaskClosed(task)) {
		return refuseClosed(found.value);
	}

	const status = state.sessions[ref]?.status;

	if (input.force !== true && (status === 'running' || status === 'blocked')) {
		return fail(
			`Not closed: task ${task.n} is working. Ask in a few words whether to close it anyway; on a yes call close_task again with force true.`,
		);
	}

	const isWorking = status !== undefined && status !== 'stopped';

	toolContext.dispatch({ type: 'task_close', ref, isSpoken: true });

	return {
		...succeed(`closing ${ref}; Voice OS says when crew has closed it, or why not: say nothing`),
		reply: isWorking ? `Stopping task ${task.n}, then closing it.` : `Closing task ${task.n}.`,
		recordAs: { name: 'close_task', input: { ...input, ref } },
	};
});

// A tool by its name as said: the exact name first, then the one whose name holds the words.
const findTool = (tools: ToolInfo[], said: string): ToolInfo[] => {
	const wanted = normalizeName(said);
	const exact = tools.filter((tool) => normalizeName(tool.name) === wanted);

	return exact.length ? exact : tools.filter((tool) => normalizeName(tool.name).includes(wanted));
};

const isToolWhere = (value: unknown): value is ToolWhere => value === 'main' || value === 'task';

// "Run review", "run review as a task": a saved tool's prompt in the workstream's main session, or as
// a new task that starts at once. Where it ran last is the default.
export const runTool = logCall('run_tool', ({ state, input, toolContext }) => {
	const name = readText(input.tool);

	if (!name) {
		return fail('Which tool? Ask in a few words.');
	}

	const matches = findTool(state.tools, name);
	const tool = matches.length === 1 ? matches[0] : undefined;

	if (!tool) {
		const known = state.tools.map((listed) => listed.name).join(', ');

		return fail(
			matches.length > 1
				? `Several tools match: ${matches.map((match) => match.name).join(', ')}. Ask which, in a few words.`
				: `No tool called "${name}". ${known ? `The tools: ${known}.` : 'No tools are saved; they are added on the page.'}`,
		);
	}

	const named = findWorkstream(state, input.workstream, toolContext.utterance);

	if (!named.ok) {
		return named.result;
	}

	if (named.value === null) {
		return fail('No workstream on screen: ask which workstream to run it in, in a few words.');
	}

	const workstream = named.value;
	const where = isToolWhere(input.where) ? input.where : (tool.last ?? 'main');

	toolContext.dispatch({ type: 'tool_run', toolId: tool.id, where, workstream });

	const spoken = sayWorkstream(state, workstream);

	return {
		...succeed(`ran ${tool.name} in ${workstream} (${where}); Voice OS said so: say nothing`),
		reply:
			where === 'task'
				? `Running ${tool.name} as a new task in ${spoken}.`
				: `Running ${tool.name} in ${spoken}'s main session.`,
		recordAs: { name: 'run_tool', input: { ...input, workstream, where } },
	};
});
