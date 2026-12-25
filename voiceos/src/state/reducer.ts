import type {
	Attachment,
	SdkMode,
	PendingAsk,
	Session,
	Stamped,
	State,
	View,
	WorktreeInfo,
	CrewTaskNext,
} from '../shared/protocol.js';
import { isAskInput, reduceAsk, restoreModeEffects, settleAsksForSession } from './asks.js';
import { isAsideInput, reduceAside } from './aside.js';
import { isCommandInput, reduceCommand } from './commands.js';
import { isPeerAsk } from '../shared/protocol.js';
import {
	reduceAnswerPeer,
	reducePeerRequestExpired,
	reduceSecretTransferred,
	reduceSessionAskRequested,
	reduceSessionForkSettled,
} from './session-asks.js';
import {
	deliverListedHands,
	deliverReports,
	reduceHandsLoaded,
	readListedTasks,
	reduceCrewTaskDone,
	reduceTaskAction,
	reduceTaskStartRefused,
	reduceTaskReleased,
} from './tasks.js';
import type { SetupCommand } from '../crew/commands.js';
import { findRedirectAsk, isRedirectInput, queueHeldRedirect, reduceRedirect } from './redirect.js';
import { isSubagentInput, reduceSubagent } from './subagents.js';
import { isDevInput, reduceDev } from './dev.js';
import {
	createStreamItem,
	dispatchQueueHead,
	pushNotice,
	markSelfStarted,
	pushStreamItem,
	STREAM_ITEMS_KEPT,
	updateSession,
	withoutEffects,
	isShownAlready,
	createSession,
	truncateText,
} from './helpers.js';
import { promoteAllQueued, promoteQueued } from './delivery.js';
import { reduceSessionCommand } from './session-commands.js';
import { giveBack, reduceAttachment } from './attachments.js';
import { reduceSend } from './send.js';
import { readSpokenTag, stripSpokenTag } from '../shared/spoken-tags.js';
import { endsInQuestion, stripTags } from '../shared/spoken.js';
import { guardUnreachable, isMachineInput, reduceMachine } from './machines.js';
import { HOME_VIEW } from '../shared/machines.js';
import { baseRef, isSetupRef, isTaskRef, machineOf } from '../shared/machine-ref.js';
import {
	PENDING_ACTIVATION_MS,
	isActiveInput,
	reduceActive,
	startAppeared,
	toShownView,
} from './active.js';
import { isNameInput, reduceName } from './names.js';
import { isGroupInput, reconcileGroups, reduceGroup } from './groups.js';
import { reduceForkItem } from './peer-runs.js';
import { isModeInput, reduceSessionMode } from './session-modes.js';
import { isActive } from '../shared/active.js';

export type AskResult =
	| {
			behavior: 'allow';
			updatedInput: Record<string, unknown>;
			updatedPermissions?: Record<string, unknown>[];
	  }
	| { behavior: 'deny'; message: string };

export type Effect =
	// isIdle: a task started with no words to send: its claim waits for the first words.
	| { type: 'worker_start'; ref: string; mode: SdkMode; isIdle?: true }
	| { type: 'worker_send'; ref: string; text: string; note?: string; attachments?: Attachment[] }
	// One piece of an attached file for a session on another machine, ahead of its worker_send: the
	// link's outbox keeps them in order and resends them, the remote reassembles the file.
	| {
			type: 'attachment_chunk';
			ref: string;
			id: string;
			index: number;
			total: number;
			base64: string;
	  }
	| { type: 'worker_stop'; ref: string }
	| { type: 'worker_reload'; ref: string; kind: 'plugins' | 'skills'; force?: true }
	| { type: 'worker_set_model'; ref: string; model: string }
	| { type: 'worker_interrupt'; ref: string }
	| { type: 'worker_set_mode'; ref: string; mode: SdkMode }
	| { type: 'resolve_ask'; ref: string; askId: string; result: AskResult }
	// A side question to run in a fork of the session; its answer comes back as aside_settled.
	| { type: 'side_answer'; ref: string; itemId: string; question: string; note?: string }
	// Run a read-only copy of the asked session (ref) to answer another session.
	| { type: 'session_fork'; ref: string; id: string; fromLabel: string; question: string }
	// The answer to a session's ask, tell or secret request (ref: the asker): its waiting tool call returns.
	| { type: 'session_ask_answered'; ref: string; id: string; text: string; files: Attachment[] }
	// Read a secret from the target session's folders (ref) and copy it to the asker's machine. The
	// value never passes through state: it moves machine to machine beside it.
	| { type: 'secret_transfer'; ref: string; id: string; what: string; toRef: string }
	// Comes back as peer_expired after ms: a request between sessions, or its Allow, lapses.
	| { type: 'expire_peer'; key: string; ms: number }
	// Lets a held command lapse: command_expired comes back after COMMAND_TTL_MS.
	| { type: 'expire_command'; askId: string }
	// The page's debug note, saved with what Voice OS showed then (memory/debug-notes.ts).
	| { type: 'save_debug_note'; text: string; ref?: string }
	| { type: 'dev'; ref: string; action: 'start' | 'stop' | 'restart' }
	| { type: 'fix_dev'; ref: string; servers: string[] }
	// crew server machines writes it to machines.json (crew is the one writer, under its lock).
	| { type: 'machines_changed'; change: MachineChange }
	// Read crew's worktrees now rather than at the next poll: an activation waits for one.
	| { type: 'refresh_worktrees' }
	// This machine's tools changed: list them again.
	| { type: 'refresh_tools' }
	// A task or tool command (state/tasks.ts), run on the machine of ref (a task's, a workstream's,
	// or '' for this machine's tools); its result comes back as crew_task_done.
	| { type: 'crew_task'; id: string; ref: string; command: SetupCommand; next: CrewTaskNext };

export type MachineChange =
	| { kind: 'add'; host: string; name: string }
	| { kind: 'rename'; id: string; name: string }
	| { kind: 'remove'; id: string };

export interface ReducerResult {
	state: State;
	effects: Effect[];
}

export const createInitialState = (): State => ({
	seq: 0,
	peerRequests: [],
	sessions: {},
	order: [],
	view: HOME_VIEW,
	focus: null,
	asks: [],
	denials: [],
	limits: { fiveHour: null, sevenDay: null, resetsAt: null },
	setup: { missing: [] },
	devServers: {},
	devStarting: [],
	devOffer: null,
	machines: {},
	machineNotice: null,
	active: [],
	names: {},
	groups: [],
	openGroup: null,
	modes: {},
	attachments: {},
	onboarded: false,
	pendingActivations: [],
	tasks: {},
	tools: [],
	reportsInFlight: [],
	handsDelivered: null,
	upgradeNotice: null,
});

// Made in helpers.ts (task sessions are made outside the reducer too); kept here for its readers.
export { createSession } from './helpers.js';

// How long a closing question may be on the page's "needs you" line: a sentence, not a paragraph.
const MAX_QUESTION_CHARS = 300;

// A reply without a <spoken> tag that ends on a question waits on the developer for that question:
// its last sentence.
const readClosingQuestion = (text: string): string | null => {
	const body = stripSpokenTag(text);

	if (!endsInQuestion(body)) {
		return null;
	}

	const last = stripTags(body)
		.split(/\n+|(?<=[.!?])\s+/)
		.filter(Boolean)
		.at(-1)
		?.trim();

	return last ? truncateText(last, MAX_QUESTION_CHARS) : null;
};

const findAskKind = (state: State, askId: string): PendingAsk['kind'] | null =>
	state.asks.find((ask) => ask.id === askId)?.kind ?? null;

const moveHeldRedirectAhead = (state: State, ref: string, stamped: Stamped): State => {
	const ask = findRedirectAsk(state, ref);

	return ask ? queueHeldRedirect({ state, ask, at: stamped.at, isFirst: true }) : state;
};

const reconcileWorktrees = (state: State, worktrees: WorktreeInfo[]): State => {
	const sessions: Record<string, Session> = {};
	const listed = readListedTasks(worktrees);

	// A task's session joins the sessions, never the list: the list's tasks live in state.tasks.
	for (const { tasks: _tasks, ...info } of [...worktrees, ...listed.sessions]) {
		const existing = state.sessions[info.ref];

		sessions[info.ref] = existing ? { ...existing, ...info } : createSession(info);
	}

	// A worktree removed from crew while its worker runs stays until the worker exits.
	for (const [ref, session] of Object.entries(state.sessions)) {
		if (!sessions[ref] && session.status !== 'stopped') {
			sessions[ref] = session;
		}
	}

	// This Mac's sessions first, then each machine's; within one, the setup session leads. Tasks are
	// their workstream's, never the list's.
	const order = Object.values(sessions)
		.filter((session) => !isTaskRef(session.ref))
		.sort(
			(left, right) =>
				Number(machineOf(left.ref) !== null) - Number(machineOf(right.ref) !== null) ||
				(machineOf(left.ref) ?? '').localeCompare(machineOf(right.ref) ?? '') ||
				Number(right.isPinned) - Number(left.isPinned) ||
				left.ref.localeCompare(right.ref),
		)
		.map((session) => session.ref);
	const gone = state.view.kind === 'session' && !sessions[state.view.ref] ? state.view : null;
	// A session that is gone falls back to Active, where an active one stays as a "gone" tile; a task
	// that is gone (closed) to its workstream's main session, where its work goes on.
	const workstream = gone && isTaskRef(gone.ref) ? baseRef(gone.ref) : null;
	const view: View = !gone
		? state.view
		: workstream && sessions[workstream]
			? { kind: 'session', ref: workstream, from: 'active' }
			: { kind: 'active' };
	const focus = state.focus && sessions[state.focus] ? state.focus : null;

	return { ...state, sessions, tasks: listed.tasks, order, view, focus };
};

// A session that is gone cannot be shown, nor a setup session (it lives in Set up's chat): null
// leaves the screen where it is.
const showView = (state: State, view: View): State | null => {
	if (view.kind === 'session' && (!state.sessions[view.ref] || isSetupRef(view.ref))) {
		return null;
	}

	return {
		...state,
		view: toShownView(state, view),
		focus: view.kind === 'session' ? view.ref : state.focus,
	};
};

const chain = (first: ReducerResult, next: (state: State) => ReducerResult): ReducerResult => {
	const second = next(first.state);

	return { state: second.state, effects: [...first.effects, ...second.effects] };
};

// "Open Voice OS": once the session is active, it is also shown.
const openActivated = (
	result: ReducerResult,
	input: Parameters<typeof reduceActive>[1],
	stamped: Stamped,
): ReducerResult =>
	input.type === 'activate' && input.open && isActive(result.state, input.ref)
		? chain(result, (state) =>
				reduceInput(state, {
					...stamped,
					input: { type: 'switch_view', view: { kind: 'session', ref: input.ref } },
				}),
			)
		: result;

// A worktrees list arrived: each held activation whose session it has is applied now (and shown,
// when it was opened); one older than PENDING_ACTIVATION_MS is let go.
const applyPendingActivations = (result: ReducerResult, stamped: Stamped): ReducerResult => {
	const { pendingActivations } = result.state;

	if (pendingActivations.length === 0) {
		return result;
	}

	const due = pendingActivations.filter((pending) => result.state.sessions[pending.ref]);
	const kept = pendingActivations.filter(
		(pending) =>
			!result.state.sessions[pending.ref] && stamped.at - pending.at < PENDING_ACTIVATION_MS,
	);

	return due.reduce<ReducerResult>(
		(sum, pending) =>
			chain(sum, (state) =>
				reduceInput(state, {
					...stamped,
					input: {
						type: 'activate',
						ref: pending.ref,
						...(pending.isOpening ? { open: true } : {}),
					},
				}),
			),
		{ state: { ...result.state, pendingActivations: kept }, effects: result.effects },
	);
};

const reduceInput = (state: State, stamped: Stamped): ReducerResult => {
	const { input } = stamped;

	if (isMachineInput(input)) {
		return reduceMachine(state, input, stamped, reduceInput);
	}

	// The active set is this Voice OS's own: changing it is never refused for a machine out of reach.
	if (isActiveInput(input)) {
		return openActivated(reduceActive(state, input, stamped.at), input, stamped);
	}

	// Names are this Voice OS's own too: a session out of reach is renamed like any other.
	if (isNameInput(input)) {
		return reduceName(state, input);
	}

	// Groups are the page's own arrangement: a member out of reach is grouped like any other.
	if (isGroupInput(input)) {
		return reduceGroup(state, input);
	}

	// A mode is kept for a session out of reach too: its start, or the resync, applies it when it is back.
	if (isModeInput(input)) {
		return reduceSessionMode(state, input, stamped);
	}

	const unreachable = guardUnreachable(state, input, stamped);

	if (unreachable) {
		return unreachable;
	}

	if (isAskInput(input)) {
		return reduceAsk(state, input, stamped);
	}

	if (isDevInput(input)) {
		return reduceDev(state, input, stamped);
	}

	if (isRedirectInput(input)) {
		return reduceRedirect(state, input, stamped);
	}

	// A held switch lapses on the same timer as a held command.
	if (input.type === 'command_expired' && findAskKind(state, input.askId) === 'redirect') {
		return reduceRedirect(state, input, stamped);
	}

	if (isCommandInput(input)) {
		return reduceCommand(state, input, stamped);
	}

	if (isAsideInput(input)) {
		return reduceAside(state, input, stamped);
	}

	switch (input.type) {
		case 'session_ask_requested':
			return reduceSessionAskRequested(state, input, stamped);
		case 'session_fork_settled':
			return reduceSessionForkSettled(state, input, stamped);
		case 'secret_transferred':
			return reduceSecretTransferred(state, input, stamped);
		case 'answer_peer':
			return reduceAnswerPeer(state, input, stamped);
		case 'peer_expired':
			return reducePeerRequestExpired(state, input.key, stamped);
		case 'session_fork_item':
			return withoutEffects(reduceForkItem(state, input, stamped));
	}

	if (isSubagentInput(input)) {
		return reduceSubagent(state, input, stamped);
	}

	switch (input.type) {
		case 'worktrees': {
			const listed = applyPendingActivations(
				startAppeared(state, reconcileWorktrees(state, input.worktrees)),
				stamped,
			);
			// Read from the list just applied: a closed task's report owed elsewhere goes now, and a
			// hand-over not yet given to its main session.
			const reported = deliverReports(listed.state, stamped.at);
			const handed = deliverListedHands(reported.state, stamped);

			return {
				state: handed.state,
				effects: [...listed.effects, ...reported.effects, ...handed.effects],
			};
		}

		case 'send':
			return reduceSend(state, input, stamped);

		case 'cancel_queued': {
			// Its files wait again for the next words.
			const cancelled = state.sessions[input.ref]?.queue.find(
				(message) => message.id === input.queuedId,
			);

			return withoutEffects(
				giveBack(
					updateSession(state, input.ref, (session) => ({
						...session,
						queue: session.queue.filter((message) => message.id !== input.queuedId),
					})),
					input.ref,
					cancelled?.attachments,
				),
			);
		}

		case 'attachment_added':
		case 'attachment_removed':
			return reduceAttachment(state, input);

		case 'commands_listed':
		case 'models_listed':
		case 'reload_session':
		case 'set_model':
			return reduceSessionCommand(state, input, stamped);

		case 'promote_queued':
			return promoteQueued({ state, ref: input.ref, queuedId: input.queuedId, stamped });
		case 'promote_all_queued':
			return promoteAllQueued({ state, ref: input.ref, stamped });

		case 'switch_view':
		case 'restore_view':
			return withoutEffects(showView(state, input.view) ?? state);

		case 'interrupt': {
			const session = state.sessions[input.ref];

			if (!session || (session.status !== 'running' && session.status !== 'blocked')) {
				return withoutEffects(state);
			}

			const settled = settleAsksForSession(state, input.ref, 'The user interrupted.');
			const stopped = updateSession(settled.state, input.ref, (current) => ({
				...current,
				queue: [],
				compactingSince: null,
				allowOnce: null,
				currentSendId: null,
			}));
			const dropped = session.queue.length;

			return {
				// A stop drops the queue with the work; saying so keeps the words from vanishing unseen.
				state:
					dropped > 0
						? pushNotice({
								state: stopped,
								ref: input.ref,
								text: describeDroppedQueue(dropped),
								stamped,
								suffix: 'queue-dropped',
							})
						: stopped,
				effects: [
					...settled.effects,
					{ type: 'worker_interrupt', ref: input.ref },
					// An allowance still waiting goes with the work it was for.
					...restoreModeEffects(state, session),
				],
			};
		}

		case 'session_started': {
			if (!state.sessions[input.ref]) {
				return withoutEffects(state);
			}

			// Sub-agents belong to a process: a new one starts with none.
			const ready = updateSession(state, input.ref, (session) => ({
				...session,
				status: 'idle',
				error: null,
				subagents: [],
				compactingSince: null,
			}));

			return dispatchQueueHead(ready, input.ref, stamped);
		}

		case 'turn_started':
			return withoutEffects(
				updateSession(state, input.ref, (session) =>
					session.status === 'blocked' ? session : { ...session, status: 'running' },
				),
			);

		case 'text_delta': {
			const session = state.sessions[input.ref];

			if (!session) {
				return withoutEffects(state);
			}

			return withoutEffects(
				updateSession(state, input.ref, (current) => ({
					...markSelfStarted(current),
					draft: current.draft + input.text,
				})),
			);
		}

		case 'assistant_text':
		case 'tool':
		case 'tool_result':
		case 'diff':
		case 'image':
		case 'doc': {
			const isText = input.type === 'assistant_text';
			const item = createStreamItem({ observation: input, id: stamped.id, at: stamped.at });
			const session = state.sessions[input.ref];

			if (!item || !session) {
				return withoutEffects(state);
			}

			// A doc linked again (every edit links it) or an image shown again is still the one line.
			if (isShownAlready(session.stream, input)) {
				return withoutEffects(state);
			}

			// Text and a tool call end the streamed draft; results and diffs follow the tool line.
			const shouldClearDraft = isText || input.type === 'tool';
			const isActivity = input.type === 'assistant_text' || input.type === 'tool';

			return withoutEffects(
				updateSession(state, input.ref, (current) =>
					pushStreamItem(
						{
							...(isActivity ? markSelfStarted(current) : current),
							...(shouldClearDraft ? { draft: '' } : {}),
						},
						item,
					),
				),
			);
		}

		case 'history_restored':
			// What came live before the history (another machine's reconnect notice, an ask) stays after
			// it; only history older than all of it is added, so nothing shows twice.
			return withoutEffects(
				updateSession(state, input.ref, (session) => {
					const firstAt = session.stream[0]?.at ?? Number.POSITIVE_INFINITY;
					const older = input.items.filter((item) => item.at < firstAt);

					return older.length === 0
						? session
						: { ...session, stream: [...older, ...session.stream].slice(-STREAM_ITEMS_KEPT) };
				}),
			);

		case 'turn_ended': {
			const session = state.sessions[input.ref];

			if (!session) {
				return withoutEffects(state);
			}

			// An allowance still waiting ends with the turn: the next one runs in its own mode again.
			const effects: Effect[] = restoreModeEffects(state, session);
			// The final message's own <spoken asks> line is what the session waits on the developer for;
			// with no tag, a reply to the developer's send that closes on a question is. Otherwise the flag
			// stands: the developer's own send already cleared it, and a turn the session started itself
			// answers nothing it asked.
			const spoken = readSpokenTag(input.text);
			const question = spoken
				? spoken.isAsking
					? stripTags(spoken.text)
					: null
				: session.currentSendId
					? readClosingQuestion(input.text)
					: null;
			const ended = updateSession(state, input.ref, (current) => ({
				...current,
				status: 'idle',
				draft: '',
				allowOnce: null,
				needsUser: question ? { text: question, at: stamped.at } : current.needsUser,
				peerRequestsInTurn: 0,
				currentSendId: null,
				// The SDK's running total, not this turn's cost: the latest is what the session cost. A
				// zeroed one (an interrupt, a crash) says nothing.
				costUsd: input.costUsd > 0 ? input.costUsd : current.costUsd,
				lastTurnId: input.turnId ?? current.lastTurnId,
				// A foreground sub-agent blocks the turn's tool call, so the turn's end is its end too.
				subagents: current.subagents.filter((subagent) => subagent.isBackground),
				compactingSince: null,
			}));
			// The work a held switch asked about is over: what it wanted goes next, ahead of the queue.
			const switched = moveHeldRedirectAhead(ended, input.ref, stamped);
			const dispatched = dispatchQueueHead(switched, input.ref, stamped);

			return {
				state: dispatched.state,
				effects: [...effects, ...dispatched.effects],
			};
		}

		case 'worker_exited': {
			// A held switch keeps its words: queued for the next start, not dropped with the asks.
			const heldRedirect = findRedirectAsk(state, input.ref);
			// Another session's request docked here waits for the developer, not for this worker.
			const settled = {
				...state,
				asks: state.asks.filter((ask) => ask.ref !== input.ref || isPeerAsk(ask)),
			};
			// A crash keeps the words waiting for the next start; the page shows its error.
			const stopped = updateSession(settled, input.ref, (session) => ({
				...session,
				status: 'stopped',
				draft: '',
				error: input.error,
				queue: input.error ? session.queue : [],
				allowOnce: null,
				subagents: [],
				compactingSince: null,
				peerRequestsInTurn: 0,
				currentSendId: null,
			}));

			return withoutEffects(
				heldRedirect
					? queueHeldRedirect({ state: stopped, ask: heldRedirect, at: stamped.at, isFirst: false })
					: stopped,
			);
		}

		case 'limits':
			return withoutEffects({ ...state, limits: input.limits });

		case 'conversation_reset': {
			// The next message is the new conversation's first, so it carries Voice OS's context again.
			const reset = updateSession(state, input.ref, (session) => ({
				...session,
				isFresh: true,
				subagents: [],
				subagentRuns: [],
				compactingSince: null,
				// Until the cleared session's first reading: the old number no longer holds.
				context: null,
			}));

			return withoutEffects(
				pushNotice({
					state: reset,
					ref: input.ref,
					text: 'Context cleared.',
					stamped,
					suffix: 'reset',
				}),
			);
		}

		case 'context_usage': {
			const { used, max, compactAt } = input;
			const current = state.sessions[input.ref]?.context;

			// A turn and the compaction inside it can each report the same reading: the page needn't redraw.
			if (current?.used === used && current.max === max && current.compactAt === compactAt) {
				return withoutEffects(state);
			}

			return withoutEffects(
				updateSession(state, input.ref, (session) => ({
					...session,
					context: { used, max, ...(compactAt === undefined ? {} : { compactAt }) },
				})),
			);
		}

		case 'session_model':
			return state.sessions[input.ref]?.model === input.model
				? withoutEffects(state)
				: withoutEffects(
						updateSession(state, input.ref, (session) => ({ ...session, model: input.model })),
					);

		case 'compacting':
			return withoutEffects(
				updateSession(state, input.ref, (session) => ({
					...session,
					// A second "compacting" keeps the time it began.
					compactingSince: input.isCompacting ? (session.compactingSince ?? stamped.at) : null,
				})),
			);

		case 'session_notice':
			return withoutEffects(
				pushNotice({ state, ref: input.ref, text: input.text, stamped, suffix: 'notice' }),
			);

		case 'setup':
			return withoutEffects({ ...state, setup: { missing: input.missing } });

		case 'save_debug_note':
			return {
				state,
				effects: [
					{
						type: 'save_debug_note',
						text: input.text,
						...(input.ref === undefined ? {} : { ref: input.ref }),
					},
				],
			};

		case 'set_onboarded':
			return input.onboarded === state.onboarded
				? withoutEffects(state)
				: withoutEffects({ ...state, onboarded: input.onboarded });

		case 'task_add':
		case 'task_start':
		case 'task_stop':
		case 'task_close':
		case 'task_hand':
		case 'task_reopen':
		case 'task_set_status':
		case 'tool_run':
		case 'tool_add':
		case 'tool_set':
		case 'tool_rm':
		case 'dismiss_upgrade_notice':
			return reduceTaskAction(state, input, stamped);
		case 'tools':
			return withoutEffects({ ...state, tools: input.tools });
		case 'upgrade_notice':
			return withoutEffects({ ...state, upgradeNotice: input.text });
		case 'crew_task_done':
			return reduceCrewTaskDone(state, input, stamped);
		// Delivered from the listing that shows it handed, as every hand-over is.
		case 'task_handed':
			return { state, effects: [{ type: 'refresh_worktrees' }] };
		case 'hands_loaded':
			return reduceHandsLoaded(state, input, stamped);
		case 'task_released':
			return reduceTaskReleased(state, input, stamped);
		case 'task_start_refused':
			return reduceTaskStartRefused(state, input, stamped);
	}

	// A browser tab left open across an upgrade runs older code than the server: it must reload, not guess.
	const unknownInput: never = input;
	throw new Error(`unknown input: ${(unknownInput as { type: string }).type}`);
};

export const reduce = (state: State, stamped: Stamped): ReducerResult => {
	const before = { ...state, seq: stamped.seq };

	const result = reduceInput(before, stamped);

	return { ...result, state: reconcileGroups(before, result.state) };
};

export const describeDroppedQueue = (count: number): string =>
	count === 1
		? 'Stopped. 1 queued message was dropped.'
		: `Stopped. ${count} queued messages were dropped.`;
