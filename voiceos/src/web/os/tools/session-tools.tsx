// A session or a task in the big card, as views. What picks an action reads the session's state, never
// its words: a session's text can carry anything. Its own words go only into `observed`, which the voice
// alone reads, to talk about the session and speak for it.
import { action, param } from '../workspace/define-tool.js';
import type { MaybeAction } from '../workspace/define-tool.js';
import { z } from 'zod';
import type { ApiSession, ApiTask, ApiWorkstream } from '../../../api/schema.js';
import { baseRef, isTaskRef } from '../../../shared/machine-ref.js';
import { crashOf, isOffline } from '../../../api/needs.js';
import {
	ASK_KIND_WORDS,
	canActivate,
	canHandTask,
	canStartTask,
	startLabelOf,
	isWorking,
	describeSessionSub,
	lookOfSession,
	stateOfTask,
	type Tone,
	toneOfTask,
	isManaged,
} from '../look.js';
import { NEXT_SAID } from '../../first-run/steps.js';
import type { Overview, SetupNext } from '../os-context.js';
import { DICTATION_WORD, SEND_ACTION, takesSpeech } from '../composer.js';
import { CHECKS_ACTION } from '../crew/use-crew-setup.js';
import { SessionCard } from '../SessionCard.js';
import { defineTool } from './kit.js';
import { askActions, SHOWN } from './ask-actions.js';
import {
	activateSession,
	decideDenial,
	decideQueued,
	interruptSession,
	restartSession,
	sendWords,
	startTaskOf,
	taskVerb,
	setupNext,
} from './mutations.js';
import { colorSession, deactivateSession, renameSession } from './manage-mutations.js';
import { changelogView } from './changelog-tools.js';
import { sessionDetails } from './manage-tools.js';
import { TOOL } from '../../../shared/os-tools.js';
import { MODE_LABELS } from '../../../shared/modes.js';
import { needsAction } from './list-tools.js';
import { closeNowActions, closeTasksAction, newTaskAction } from './task-tools.js';
import { closedTasksAction, taskDetailsAction } from './task-views.js';
import { loadOverview } from './overview.js';
import {
	devServers,
	openPageActions,
	openTasksOf,
	runsView,
	toolsView,
	workstreamTasks,
} from './side-tools.js';

export interface SessionPaneData {
	session: ApiSession;
	task: ApiTask | null;
	workstream: ApiWorkstream | null;
	// A task's main session, by its label.
	parent: { ref: string; label: string } | null;
	sub: string;
	tone: Tone;
	isOffline: boolean;
	openTasks: ApiTask[];
	// Why its Claude stopped by itself, while it should run.
	crash: string | null;
	// The first project is set up in it: what is said there goes to it, never to another card.
	isAlone?: boolean;
	// That setup's button, for the words that press it.
	setupNext?: SetupNext | null;
}

export const sessionFields = z.object({ ref: z.string().min(1) });

// The one way the pane's data is built: by the loader from fresh reads, and by the card from what
// it follows live.
export const toSessionPaneData = (session: ApiSession, overview: Overview): SessionPaneData => {
	const ref = session.ref;
	const task = overview.tasks.find((each) => each.ref === ref) ?? null;
	const offline = isOffline(overview.machines, session.machine);
	const look = lookOfSession({
		session,
		asks: overview.asks,
		denials: session.denials.length,
		isOffline: offline,
	});
	const parentRef = isTaskRef(ref) ? baseRef(ref) : null;

	return {
		session,
		task,
		workstream: overview.workstreams.find((each) => each.ref === baseRef(ref)) ?? null,
		parent: parentRef
			? {
					ref: parentRef,
					label: overview.sessions.find((each) => each.ref === parentRef)?.label ?? parentRef,
				}
			: null,
		sub: `${describeSessionSub(session, overview.machines)}${task ? ` · ${stateOfTask(task)}` : ''}`,
		tone: task && look.tone !== 'needs' ? toneOfTask(task) : look.tone,
		isOffline: offline,
		openTasks: openTasksOf(overview.tasks, baseRef(ref)),
		crash: offline ? null : crashOf(session),
	};
};

export const titleOf = (data: SessionPaneData): string => data.task?.title ?? data.session.label;

export const hasWorkstreamCards = (data: SessionPaneData): boolean =>
	data.session.kind === 'main' || data.session.kind === 'chat' || data.session.kind === 'task';

export const hasServers = (data: SessionPaneData): boolean =>
	data.session.kind !== 'chat' && !data.workstream?.isChat;

// A workstream's, beside its main session: a task's work is in the same one, and a plain session or
// Setup has none.
export const hasChangelog = (data: SessionPaneData): boolean => data.session.kind === 'main';

const MAX_SPOKEN = 5;
// Short enough that every line fits what the voice may read of the screen.
const LINE_CHARS = 300;

const clip = (text: string): string => {
	const line = text.replace(/\s+/g, ' ').trim();

	return line.length > LINE_CHARS ? `${line.slice(0, LINE_CHARS - 1)}…` : line;
};

// What lately went on in it, oldest first: a task's own summary, the developer's last words to it and
// what it said aloud since. Not its other text, and never what a tool or another session wrote.
export const observedOf = ({ session, task }: SessionPaneData): string[] => {
	const said = session.stream.items.findLast(
		(item) => item.kind === 'user' && !item.from && !item.isApproval,
	);
	const spoken = session.stream.items
		.flatMap((item) => (item.kind === 'text' && item.spoken ? [item.spoken] : []))
		.slice(-MAX_SPOKEN);

	return [
		...(task?.summary ? [`Task summary: ${clip(task.summary)}`] : []),
		...(said?.kind === 'user' ? [`The developer last said: ${clip(said.text)}`] : []),
		...spoken.map((line) => `It said: ${clip(line)}`),
	];
};

// What a session or a task says about itself. Never its words or its asks' inputs in anything but
// `observed`: the models that pick what to run read the rest.
export const describeSession = (data: SessionPaneData) => {
	const { session, task } = data;
	const title = titleOf(data);
	const [ask] = session.asks;

	return {
		title,
		spokenTitle: title,
		subtitle: data.sub,
		summary: data.sub,
		observed: observedOf(data),
		isAlone: data.isAlone ?? false,
		speech: ask ? `${title} waits on ${ASK_KIND_WORDS[ask.kind]}.` : `Here's ${title}.`,
		context: {
			pane: task ? 'a task: its own Claude Code session' : 'a Claude Code session',
			session: title,
			status: session.status,
			kind: session.kind,
			isActive: session.isActive,
			isOffline: data.isOffline,
			hasCrashed: data.crash !== null,
			waitingOn: session.asks.map((each) => ASK_KIND_WORDS[each.kind]),
			blockedCalls: session.denials.length,
			queuedWords: session.queue.length,
			// What the card itself shows, so a question about it ("which branch?") is answered from it.
			...(session.branch ? { branch: session.branch } : {}),
			model: session.model,
			permissionMode: MODE_LABELS[session.mode],
			openTasks: data.openTasks.length,
			...(task ? { task: { status: task.status, isClosed: task.isClosed } } : {}),
			...(data.parent ? { workstream: data.parent.label } : {}),
		},
	};
};

// Labels are what people say, never the session's or a task's name: a voice request is matched against
// every label, so a name in one pulls a sentence that mentions it onto that action. Words that match
// none are the message itself. The box shows its own words for send (OsComposer), never this label.
export const SEND_LABEL = 'Send a message';

const ONLY_ASKED = (what: string) => `only when asked to ${what}, never for words about it`;

// A card's hint is the ways people ask for it, so a short request in any of them runs it directly.
const CARD_HINT = (what: string, ways: string[]) =>
	`${what}, beside the session: ${ways.map((way) => `“${way}”`).join(', ')}`;

// None to open: the dev servers say why, and the words are not sent to the session as a message.
const pageActions = (workstream: string, data: SessionPaneData): MaybeAction[] => {
	const pages = openPageActions(workstream, data.workstream?.servers ?? []).filter(Boolean);

	return pages.length > 0
		? pages
		: [
				action('no_page', 'Open a dev server’s page', devServers.with({ workstream }), {
					placement: 'beside',
					suggest: false,
					hint: 'none has one up now, so its dev servers open instead: “open the page”, “open the website”, “open this dev server”',
				}),
			];
};

export const sessionActions = (data: SessionPaneData): MaybeAction[] => {
	const { session, task, parent } = data;
	const ref = session.ref;
	const label = titleOf(data);
	const workstream = baseRef(ref);
	const [ask] = session.asks;
	const [denial] = session.denials;
	const isOpenTask = task !== null && !task.isClosed;
	const cards = hasWorkstreamCards(data);

	return [
		parent &&
			action('parent', 'Go to the main session', sessionView.with({ ref: parent.ref }), {
				hint: "this task's workstream: “go to the main session”, “open the main session”",
			}),
		cards &&
			hasServers(data) &&
			action('servers', 'Show the dev servers', devServers.with({ workstream }), {
				placement: 'beside',
				hint: CARD_HINT("this workstream's dev servers", [
					'dev servers',
					'open the dev servers',
					'show me the servers',
				]),
			}),
		...(cards && hasServers(data) ? pageActions(workstream, data) : []),
		cards &&
			action('tasks', 'Show the tasks', workstreamTasks.with({ workstream }), {
				placement: 'beside',
				hint: CARD_HINT("this workstream's tasks", [
					'show tasks',
					'what are the tasks',
					'open the tasks',
				]),
			}),
		// Its workstream's, from its main session or any of its tasks: "new task: …", "close task 4".
		cards &&
			!data.workstream?.isChat &&
			newTaskAction(workstream, data.parent?.label ?? data.session.label),
		cards && !data.workstream?.isChat && closeTasksAction(workstream),
		...(cards ? closeNowActions(data.openTasks, ref) : []),
		cards && !data.workstream?.isChat && closedTasksAction(workstream),
		task !== null && taskDetailsAction(ref),
		hasChangelog(data) &&
			action('changelog', 'Show the changelog', changelogView.with({ workstream }), {
				placement: 'beside',
				hint: CARD_HINT('what was done in this workstream', [
					'show the changelog',
					'open the changelog',
				]),
			}),
		cards &&
			action('tools', 'Show the saved tools', toolsView.with({ workstream }), {
				placement: 'beside',
				hint: CARD_HINT('the saved tools', [
					'open tools',
					'show the tools',
					'what tools are there',
				]),
			}),
		session.kind === 'setup' &&
			// By name: that card's tools open sessions, so the two would import each other in a circle.
			action(
				CHECKS_ACTION,
				'Show the checks',
				{ name: TOOL.setupChecks },
				{
					placement: 'beside',
					suggest: false,
					hint: ONLY_ASKED('show the checks'),
				},
			),
		// Without a hint only its exact words press it: any others are for Crew.
		data.setupNext &&
			action('setup_next', data.setupNext.label, setupNext.with({ label: data.setupNext.label }), {
				suggest: false,
				exact: { words: data.setupNext.words, isOnly: data.setupNext.hint === null },
				...(data.setupNext.hint === null ? {} : { hint: data.setupNext.hint, said: NEXT_SAID }),
			}),
		// Set up on it, nothing said opens another session's card.
		!data.isAlone && needsAction(),
		isManaged(session) &&
			action('details', "Show this session's details", sessionDetails.with({ ref }), {
				placement: 'beside',
				suggest: false,
				hint: 'its name and whether it is active: “session details”',
			}),
		isManaged(session) &&
			action('rename', 'Rename this session', renameSession.with({ ref, label }), {
				params: { name: param.text('The new name') },
				suggest: false,
				hint: 'the session on screen: “rename it to billing”, “call this billing”',
			}),
		isManaged(session) &&
			action('color', 'Color this session', colorSession.with({ ref, label }), {
				params: { ...SHOWN, color: param.text('The color') },
				suggest: false,
				hint: 'a click on the card',
			}),
		isManaged(session) &&
			session.isActive &&
			action('deactivate', 'Deactivate this session', deactivateSession.with({ ref, label }), {
				suggest: false,
				confirm: `Deactivate ${label}? That stops Claude. The conversation is kept.`,
				hint: ONLY_ASKED('deactivate it or turn it off'),
			}),
		(cards || session.kind === 'setup') &&
			action('runs', 'Show the agents', runsView.with({ ref }), {
				placement: 'beside',
				hint: CARD_HINT('the sub-agents of this session, the running ones first', [
					'show the agents',
					'show the sub-agents',
					'what agents are running',
					'what ran',
				]),
			}),
		// A line in the stream opens its transcript: clicks only, the id comes with the click.
		action('open_run', 'Open a sub-agent transcript', runsView.with({ ref }), {
			placement: 'beside',
			params: { id: param.text('The run') },
			suggest: false,
			hint: 'a click on a line in the stream',
		}),
		action('open_peer_run', 'Open an exchange transcript', runsView.with({ other: true }), {
			placement: 'beside',
			params: { ref: param.text('The session asked'), id: param.text('The exchange') },
			suggest: false,
			hint: 'a click on a line in the stream',
		}),
		...openByRefActions(),
		action(SEND_ACTION, SEND_LABEL, sendWords.with({ ref, label }), {
			// Direct: what is said and is no other request is the message, sent as the sentence ends.
			// Dictated: "dictation" (alone or leading) opens the box, everything said goes in until
			// "send", "cancel" drops it.
			params: {
				text: param.text('The message', {
					dictate: { start: DICTATION_WORD, send: 'send', cancel: 'cancel' },
					direct: takesSpeech(session),
				}),
			},
			// Only words that would be sent may read as this: picked for any others, it would open the box
			// and lose them.
			hint: takesSpeech(session)
				? 'talking to this session: an instruction, an answer, a follow-up, or a question about its work or code (“run the tests”, “why did you do it that way”)'
				: ONLY_ASKED('write it a message'),
		}),
		isWorking(session) &&
			action('interrupt', 'Stop the session', interruptSession.with({ ref, label }), {
				hint: 'ends its turn: “stop it”, “stop”, “interrupt it”',
			}),
		data.crash !== null &&
			action('restart', 'Restart Claude', restartSession.with({ ref, label }), {
				hint: 'its Claude stopped by itself: “restart it”, “start it again”',
			}),
		canActivate(session) &&
			action('activate', 'Activate this session', activateSession.with({ ref, label }), {
				hint: ONLY_ASKED('activate it'),
			}),
		task !== null &&
			canStartTask(task) &&
			action('start_task', `${startLabelOf(task)} this task`, startTaskOf(task), {
				group: 'start_task',
				hint: ONLY_ASKED('start it'),
			}),
		task !== null &&
			canHandTask(task) &&
			action(
				'hand_task',
				'Hand this task over to the main session',
				taskVerb.with({ ref, title: label, verb: 'hand' }),
				{
					group: 'hand_task',
					confirm: `Hand ${label} over to the main session?`,
					hint: ONLY_ASKED('hand it over'),
				},
			),
		isOpenTask &&
			action(
				'close_task',
				'Close this task',
				taskVerb.with({
					ref,
					title: label,
					verb: 'close',
					...(parent ? { parent: parent.ref } : {}),
				}),
				{
					confirm: `Close task #${task.n} ${label}? Its copy goes to the trash; its branch is kept if unmerged.`,
					destructive: true,
					// "close this" closes the card (the workspace's own close), never the task.
					hint: 'only when the task itself is to be closed, e.g. “close the task”; “close this” closes the card',
				},
			),
		...(ask ? askActions(ask, label) : []),
		!ask &&
			denial &&
			action(
				'allow_denied',
				'Allow the blocked call once',
				decideDenial.with({ denialId: denial.id, label, verb: 'allow' }),
				{ params: SHOWN, hint: `the blocked ${denial.toolName} call` },
			),
		!ask &&
			denial &&
			action(
				'dismiss_denied',
				'Leave the call blocked',
				decideDenial.with({ denialId: denial.id, label, verb: 'dismiss' }),
				{ params: SHOWN, hint: `the blocked ${denial.toolName} call` },
			),
		...session.queue.flatMap((queued, index) => [
			action(
				`send_now:${queued.id}`,
				`Send the queued words now`,
				decideQueued.with({ ref, label, queuedId: queued.id, verb: 'send-now' }),
				{
					hint: `queued ${index + 1}`,
					suggest: index === 0,
				},
			),
			action(
				`take_back:${queued.id}`,
				`Take the queued words back`,
				decideQueued.with({ ref, label, queuedId: queued.id, verb: 'take-back' }),
				{
					hint: `queued ${index + 1}`,
					suggest: false,
				},
			),
		]),
	];
};

const loadSessionPane = async ({
	fields,
	api,
}: {
	fields: { ref: string };
	api: Parameters<typeof loadOverview>[0];
}) => {
	const [session, overview] = await Promise.all([
		api.load({ kind: 'session', ref: fields.ref }),
		loadOverview(api),
	]);

	return toSessionPaneData(session, overview);
};

export const sessionView = defineTool({
	name: TOOL.session,
	fields: sessionFields,
	load: loadSessionPane,
	describe: ({ data }) => describeSession(data),
	actions: ({ data }) => sessionActions(data),
	component: SessionCard,
});

// A task's session: the same card, said as a task. Its own view so news and lists can open a task
// by name, and a voice request can tell a task from its workstream.
export const taskView = defineTool({
	name: TOOL.task,
	fields: sessionFields,
	load: loadSessionPane,
	describe: ({ data }) => describeSession(data),
	actions: ({ data }) => sessionActions(data),
	component: SessionCard,
});

// The view a ref opens in, and that view for it.
export const viewOf = (ref: string) => (isTaskRef(ref) ? taskView : sessionView);

export const openRef = (ref: string) => viewOf(ref).with({ ref });

// Opening any session or task by its ref, from a click: a task card in the stream, and the address
// of a workspace whose own address root names another (a kept workspace, a later visit). Every big
// card offers them; never a chip, never said.
export const OPEN_BY_REF = { session: 'open_session', task: 'open_task' } as const;

export const openByRefActions = (): MaybeAction[] => [
	action(OPEN_BY_REF.session, 'Open a session card by its ref', sessionView, {
		placement: 'new',
		params: { ref: param.text('The session') },
		suggest: false,
		hint: 'a click on a card in the stream',
	}),
	action(OPEN_BY_REF.task, 'Open task #N', taskView, {
		placement: 'new',
		params: { ref: param.text('The task') },
		suggest: false,
		hint: 'a click on a task card in the stream',
	}),
];

export const openByRefActionOf = (ref: string): string =>
	isTaskRef(ref) ? OPEN_BY_REF.task : OPEN_BY_REF.session;
