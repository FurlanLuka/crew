// A session or a task in the big card, as generative-ui views: what the pane says (to the eye and to
// the voice models) and every action on it — its workstream's cards beside it, words to send, the
// ask it waits on, its queued words, a task's start, hand-over and close. The data is the session as
// the chat API reads it, with what the card needs from the shared lists; the card follows both live
// and reports them, so voice reads what the eye sees.
import { action, param } from '@furlanluka/gen-ui-react/define-tool';
import type { ActionOptions, MaybeAction } from '@furlanluka/gen-ui-react/define-tool';
import { z } from 'zod';
import type { ApiAsk, ApiSession, ApiTask, ApiWorkstream } from '../../../api/schema.js';
import { baseRef, isTaskRef } from '../../../shared/machine-ref.js';
import {
	ASK_KIND_WORDS,
	canActivate,
	canStartTask,
	isWorking,
	askTitle,
	describeSessionSub,
	isOffline,
	lookOfSession,
	stateOfTask,
	type Tone,
	toneOfTask,
} from '../look.js';
import type { Overview } from '../os-context.js';
import { SEND_ACTION } from '../composer.js';
import { SessionCard } from '../SessionCard.js';
import { defineTool } from './kit.js';
import {
	activateSession,
	answerAsk,
	decideDenial,
	decideQueued,
	interruptSession,
	sendWords,
	taskVerb,
} from './mutations.js';
import { TOOL } from '../../../shared/genui-tools.js';
import { MODE_LABELS } from '../../../shared/modes.js';
import { needsAction } from './list-tools.js';
import { loadOverview } from './overview.js';
import { devServers, runsView, toolsView, workstreamTasks } from './side-tools.js';

export interface SessionPaneData {
	session: ApiSession;
	task: ApiTask | null;
	workstream: ApiWorkstream | null;
	// A task's main session, by its label.
	parent: { ref: string; label: string } | null;
	sub: string;
	tone: Tone;
	isOffline: boolean;
	openTasks: number;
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
		openTasks: overview.tasks.filter((each) => each.workstream === baseRef(ref) && !each.isClosed)
			.length,
	};
};

export const titleOf = (data: SessionPaneData): string => data.task?.title ?? data.session.label;

export const hasWorkstreamCards = (data: SessionPaneData): boolean =>
	data.session.kind === 'main' || data.session.kind === 'chat' || data.session.kind === 'task';

export const hasServers = (data: SessionPaneData): boolean =>
	data.session.kind !== 'chat' && !data.workstream?.isChat;

// What a session or a task says about itself. Never its words or its asks' inputs: a session's text
// can carry anything, so the voice models read its state, not what it wrote.
export const describeSession = (data: SessionPaneData) => {
	const { session, task } = data;
	const title = titleOf(data);
	const [ask] = session.asks;

	return {
		title,
		spokenTitle: title,
		subtitle: data.sub,
		summary: data.sub,
		speech: ask ? `${title} waits on ${ASK_KIND_WORDS[ask.kind]}.` : `Here's ${title}.`,
		context: {
			pane: task ? 'a task: its own Claude Code session' : 'a Claude Code session',
			session: title,
			status: session.status,
			kind: session.kind,
			isActive: session.isActive,
			isOffline: data.isOffline,
			waitingOn: session.asks.map((each) => ASK_KIND_WORDS[each.kind]),
			blockedCalls: session.denials.length,
			queuedWords: session.queue.length,
			// What the card itself shows, so a question about it ("which branch?") is answered from it.
			...(session.branch ? { branch: session.branch } : {}),
			model: session.model,
			permissionMode: MODE_LABELS[session.mode],
			openTasks: data.openTasks,
			...(task ? { task: { status: task.status, isClosed: task.isClosed } } : {}),
			...(data.parent ? { workstream: data.parent.label } : {}),
		},
	};
};

// The id a button showed comes with its click: an answer meant for one ask never lands on the next.
// Voice leaves it empty, and the action's own id decides.
const SHOWN = { shown: param.text('Leave empty') };

// A reason is the person's own words, copied, never written by a model: a plain "deny" said alone
// is no reason, and the mutation drops it (reasonOf).
const reasonParam = (description: string) => ({
	message: param.text(`${description}, in the person's own words`, { verbatim: true }),
});

const askActions = (ask: ApiAsk, label: string): MaybeAction[] => {
	const base = { askId: ask.id, label, kind: ask.kind };
	const answer = (
		id: string,
		words: string,
		fields: Partial<z.input<typeof answerAsk.fields>>,
		options: ActionOptions = {},
	) =>
		action(id, words, answerAsk.with({ ...base, ...fields }), {
			...options,
			params: { ...SHOWN, ...options.params },
		});

	switch (ask.kind) {
		case 'permission':
			return [
				answer('allow', `Allow ${ask.toolName} for ${label} this once`, { decision: 'allow' }),
				answer(
					'always',
					`Always allow it for ${label}`,
					{ decision: 'always' },
					{
						hint: 'remembers the rule',
						confirm: `Always allow ${ask.toolName} like this for ${label}?`,
					},
				),
				answer(
					'deny',
					`Deny ${ask.toolName} for ${label}`,
					{ decision: 'deny', words: `Deny ${ask.toolName} for ${label}` },
					{ params: reasonParam('Why it was denied') },
				),
			];
		case 'plan':
			return [
				answer('approve_plan', `Approve ${label}'s plan`, { isApproved: true }),
				answer(
					'reject_plan',
					`Reject ${label}'s plan`,
					{ isApproved: false, words: `Reject ${label}'s plan` },
					{ params: reasonParam('What to change') },
				),
			];
		case 'question': {
			const open = ask.questions.find((each) => !(each.question in ask.answers));

			return [
				open &&
					answer(
						'answer',
						`Answer ${label}'s question`,
						{ question: open.question },
						{
							params: {
								shownQuestion: param.text('Leave empty'),
								answer: param.text(
									`The answer to "${open.question}": ${open.options.map((option) => option.label).join(', ')}, or your own words`,
								),
							},
							suggest: false,
						},
					),
				answer('decline', `Decline ${label}'s question`, { decline: true }),
			];
		}
		case 'command':
		case 'redirect':
		case 'secret':
			return [
				answer(
					'approve',
					`Say yes to ${label}`,
					{ isApproved: true },
					{
						hint: ASK_KIND_WORDS[ask.kind],
						...(ask.kind === 'redirect'
							? {}
							: {
									confirm:
										ask.kind === 'secret'
											? `Copy ${ask.what} to ${ask.fromLabel}?`
											: `${askTitle(ask)}`,
								}),
					},
				),
				answer(
					'refuse',
					`Say no to ${label}`,
					{ isApproved: false, words: `Say no to ${label}` },
					{
						hint: ASK_KIND_WORDS[ask.kind],
						...(ask.kind === 'redirect' ? { params: reasonParam('Why not') } : {}),
					},
				),
			];
	}
};

export const sessionActions = (data: SessionPaneData): MaybeAction[] => {
	const { session, task, parent } = data;
	const ref = session.ref;
	const label = titleOf(data);
	const workstream = baseRef(ref);
	const workstreamLabel = parent?.label ?? session.label;
	const [ask] = session.asks;
	const [denial] = session.denials;
	const isOpenTask = task !== null && !task.isClosed;
	const cards = hasWorkstreamCards(data);

	return [
		parent && action('parent', `Go to ${parent.label}`, sessionView.with({ ref: parent.ref })),
		cards &&
			hasServers(data) &&
			action('servers', `Show ${workstreamLabel}'s dev servers`, devServers.with({ workstream }), {
				placement: 'beside',
			}),
		cards &&
			action('tasks', `Show ${workstreamLabel}'s tasks`, workstreamTasks.with({ workstream }), {
				placement: 'beside',
				hint: "only this workstream's, beside this card",
			}),
		cards &&
			action('tools', 'Show the saved tools', toolsView.with({ workstream }), {
				placement: 'beside',
			}),
		needsAction(),
		cards &&
			action('runs', `Show what ran beside ${label}`, runsView.with({ ref }), {
				placement: 'beside',
				hint: 'sub-agents and other sessions asking it',
			}),
		// A line in the stream opens its transcript: clicks only, the id comes with the click.
		action('open_run', `Open a transcript of ${label}'s`, runsView.with({ ref }), {
			placement: 'beside',
			params: { id: param.text('The run') },
			suggest: false,
		}),
		action(
			'open_peer_run',
			'Open the exchange with another session',
			runsView.with({ other: true }),
			{
				placement: 'beside',
				params: { ref: param.text('The session asked'), id: param.text('The exchange') },
				suggest: false,
			},
		),
		...openByRefActions(),
		action(SEND_ACTION, `Send a message to ${label}`, sendWords.with({ ref, label }), {
			// Dictated: the action opens the box and everything said goes in until "send".
			params: { text: param.text('The message', { dictate: true }) },
		}),
		isWorking(session) &&
			action('interrupt', `Stop ${label}`, interruptSession.with({ ref, label })),
		canActivate(session) &&
			action('activate', `Activate ${label}`, activateSession.with({ ref, label })),
		task !== null &&
			canStartTask(task) &&
			action(
				'start_task',
				`Start the task ${label}`,
				taskVerb.with({ ref, title: label, verb: 'start' }),
			),
		isOpenTask &&
			action(
				'hand_task',
				`Hand ${label} over to the main session`,
				taskVerb.with({ ref, title: label, verb: 'hand' }),
			),
		isOpenTask &&
			action(
				'close_task',
				`Close the task ${label}`,
				taskVerb.with({
					ref,
					title: label,
					verb: 'close',
					...(parent ? { parent: parent.ref } : {}),
				}),
				{ confirm: `Close ${label}? Its copy of the repos goes.`, destructive: true },
			),
		...(ask ? askActions(ask, label) : []),
		!ask &&
			denial &&
			action(
				'allow_denied',
				`Allow the blocked ${denial.toolName} call once`,
				decideDenial.with({ denialId: denial.id, label, verb: 'allow' }),
				{ params: SHOWN },
			),
		!ask &&
			denial &&
			action(
				'dismiss_denied',
				`Leave the ${denial.toolName} call blocked`,
				decideDenial.with({ denialId: denial.id, label, verb: 'dismiss' }),
				{ params: SHOWN },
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
	action(OPEN_BY_REF.session, 'Open a session by its ref', sessionView, {
		placement: 'new',
		params: { ref: param.text('The session') },
		suggest: false,
	}),
	action(OPEN_BY_REF.task, 'Open a task by its ref', taskView, {
		placement: 'new',
		params: { ref: param.text('The task') },
		suggest: false,
	}),
];

export const openByRefActionOf = (ref: string): string =>
	isTaskRef(ref) ? OPEN_BY_REF.task : OPEN_BY_REF.session;
