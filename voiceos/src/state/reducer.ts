import { followSends } from './sends.js';
import { sayAck, sayRef } from './helpers.js';
import { isTargetInput, reduceTargetAsk } from './target-ask.js';
import { addMeanwhile, dropMeanwhileFor, playMeanwhile, settleMeanwhile } from './meanwhile.js';
import {
	decideGoBack,
	describeGoBack,
	describeSwitching,
	isSameView,
	pruneViewHistory,
	pushViewHistory,
} from './view-history.js';
import {
	HOME_SCREEN,
	VOICE_LOG_ENTRIES_KEPT,
	type Attachment,
	type SdkMode,
	type PendingAsk,
	type Session,
	type Stamped,
	type State,
	type ToldAsk,
	type View,
	type VoiceEntry,
	type WorktreeInfo,
	type CrewTaskNext,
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
import { hasBackgroundWork, isSubagentInput, reduceSubagent } from './subagents.js';
import { isDevInput, reduceDev } from './dev.js';
import {
	createStreamItem,
	dispatchQueueHead,
	pushNotice,
	markSelfStarted,
	pushStreamItem,
	readLabel,
	STREAM_ITEMS_KEPT,
	truncateText,
	updateSession,
	withoutEffects,
	isShownAlready,
	createSession,
} from './helpers.js';
import { hasFollowUpWaiting, promoteAllQueued, promoteQueued } from './delivery.js';
import { reduceTakeBack } from './take-back.js';
import { reduceSessionCommand } from './session-commands.js';
import { giveBack, reduceAttachment } from './attachments.js';
import { reduceSend } from './send.js';
import type { SpeechPriority } from '../speech/queue.js';
import type { FollowUpFacts } from '../shared/follow-up.js';
import { readSpokenTag, type SpokenTag } from '../shared/spoken-tags.js';
import { speakNewTag } from './spoken-lines.js';
import { cleanSessionLine } from '../shared/spoken.js';
import { clearHeldLine, holdLine, isOnScreen, markHeard, replayHeldLine } from './held-lines.js';
import { describeSwitch, guardUnreachable, isMachineInput, reduceMachine } from './machines.js';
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

export const SPOKEN_LINES_KEPT = 20;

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
	// reason: 'follow-up' when the developer's own spoken follow-up cut the reply.
	| { type: 'worker_interrupt'; ref: string; reason?: 'follow-up' }
	| { type: 'worker_set_mode'; ref: string; mode: SdkMode }
	| { type: 'resolve_ask'; ref: string; askId: string; result: AskResult }
	// spoken: the session's own line for the turn's final message; null sends it to the narrator.
	| {
			type: 'narrate';
			ref: string;
			text: string;
			asked: string | null;
			isOwed: boolean;
			spoken: SpokenTag | null;
			isSpokenAlready: boolean;
			// Its final line was held while the developer looked elsewhere.
			isHeld: boolean;
			// Background sub-agents still work: the turn ended, the work did not.
			hasBackgroundAgents: boolean;
			// A remote session's commit, read there: git never runs here on another machine's path.
			head?: string | null;
			// Reported while its machine came back: recorded and held, not said (the recap says it).
			isQuiet?: boolean;
	  }
	// A side question to run in a fork of the session, and its answer to say.
	| { type: 'side_answer'; ref: string; itemId: string; question: string; note?: string }
	| {
			type: 'narrate_aside';
			ref: string;
			question: string;
			answer: string;
			askedOnScreen?: true;
	  }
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
	// reply: the answer to what the developer just said (no chime before it).
	| {
			type: 'speak';
			text: string;
			source: 'kernel' | 'narrator' | 'alert';
			isReply?: boolean;
			ref?: string;
			isAsking?: boolean;
			// The ask the line says, and which of its questions: the line stops once that is answered.
			askId?: string;
			askQuestion?: number;
			// Other sessions' updates (see SpokenLine.isUpdate); refs: the sessions it named.
			isUpdate?: boolean;
			refs?: string[];
			toldAsks?: ToldAsk[];
			// Said with the session's name in front unless it is on screen.
			isNamed?: boolean;
			// Default: alert for alerts, normal otherwise.
			priority?: SpeechPriority;
			// A line the developer is waiting for: nothing newer replaces it before it plays.
			isOwed?: boolean;
			// Voice OS saying it passed words on: it replaces nothing still waiting to be said.
			isAck?: boolean;
			// A session that needs the developer: its own rising chime.
			chime?: 'needs';
			// Held instead if its session is off screen when it plays (a long line).
			isHoldable?: boolean;
			// The session's own answer: heard to the end, it keeps the conversation with it going.
			isAnswer?: boolean;
			// Another session's permission or question: it waits for a short gap, never cutting in.
			waitsForGap?: boolean;
			// Voice OS's own filler (an instant "Okay."): never a question, never held.
			isFiller?: boolean;
			// What the line says Voice OS did, so it can be worded instead of said as fixed text.
			facts?: FollowUpFacts;
	  }
	// The developer spoke to this session again: its lines still waiting to be said (older than
	// before) are out of date. They stay on the page.
	| { type: 'drop_speech'; ref: string; before: number }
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
	viewHistory: [],
	targetAsk: null,
	meanwhile: [],
	asks: [],
	denials: [],
	transcript: null,
	spoken: [],
	limits: { fiveHour: null, sevenDay: null, resetsAt: null },
	setup: { missing: [] },
	devServers: {},
	devStarting: [],
	devOffer: null,
	switchOffer: null,
	voiceLog: {},
	lastSpokenSend: null,
	notes: {},
	machines: {},
	active: [],
	names: {},
	groups: [],
	openGroup: null,
	modes: {},
	attachments: {},
	voiceOff: false,
	speechOff: false,
	onboarded: false,
	discord: null,
	pendingActivations: [],
	tasks: {},
	tools: [],
	reportsInFlight: [],
	handsDelivered: null,
	upgradeNotice: null,
});

// Made in helpers.ts (task sessions are made outside the reducer too); kept here for its readers.
export { createSession } from './helpers.js';

// The tools that open a question or a plan: they follow the line that announced them.
const ASK_TOOLS = new Set(['AskUserQuestion', 'ExitPlanMode']);

const describeUnfinished = (ref: string): Effect => ({
	type: 'speak',
	text: 'Stopped before it finished.',
	source: 'kernel',
	ref,
	isNamed: true,
	priority: 'high',
	isOwed: true,
});

// A crash with the developer's words still waiting (most often at start: no claude, no login) is said:
// on the page it shows, but in a voice channel nothing else would tell them.
const describeCrashWithWords = (ref: string): Effect => ({
	type: 'speak',
	text: "Couldn't run; your words are kept for the next start.",
	source: 'kernel',
	ref,
	isNamed: true,
	priority: 'high',
});

const findAskKind = (state: State, askId: string): PendingAsk['kind'] | null =>
	state.asks.find((ask) => ask.id === askId)?.kind ?? null;

const moveHeldRedirectAhead = (state: State, ref: string, stamped: Stamped): State => {
	const ask = findRedirectAsk(state, ref);

	return ask ? queueHeldRedirect({ state, ask, at: stamped.at, isFirst: true }) : state;
};

const MAX_LOGGED_CHARS = 500;

const capEntry = (entry: VoiceEntry): VoiceEntry => {
	// Typed text can be 20k characters; the log and the kernel's memory need the gist.
	return {
		...entry,
		utterance: truncateText(entry.utterance, MAX_LOGGED_CHARS),
		reply: truncateText(entry.reply, MAX_LOGGED_CHARS),
	};
};

const findLastUserText = (session: Session): string | null => {
	for (let i = session.stream.length - 1; i >= 0; i--) {
		const item = session.stream[i];

		if (item?.kind === 'user') {
			return item.text;
		}
	}

	return null;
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
	const voiceLog = Object.fromEntries(
		Object.entries(state.voiceLog).filter(([screen]) => screen === HOME_SCREEN || sessions[screen]),
	);

	const isKept = (ref: string) => Boolean(sessions[ref]);
	const viewHistory = pruneViewHistory(state.viewHistory, isKept);
	const meanwhile = state.meanwhile.filter((item) => isKept(item.ref));
	// A question about a session that is gone: its answer would go nowhere, or say a gone name.
	const targetAsk =
		state.targetAsk && isKept(state.targetAsk.ref) && isKept(state.targetAsk.screen)
			? state.targetAsk
			: null;
	const switchOffer = state.switchOffer && isKept(state.switchOffer.ref) ? state.switchOffer : null;

	return {
		...state,
		sessions,
		tasks: listed.tasks,
		order,
		view,
		focus,
		viewHistory,
		meanwhile,
		targetAsk,
		switchOffer,
		voiceLog,
	};
};

const describeCompactingAloud = (state: State, ref: string): string =>
	isOnScreen(state, ref)
		? 'Compacting the context; this takes a minute.'
		: `${readLabel(state, ref)} is compacting its context; this takes a minute.`;

// A session that is gone cannot be shown, nor a setup session (it lives in Set up's chat): null
// leaves the screen where it is. The view left goes on the history, for "go back", unless this is a
// restore or a step back itself.
const showView = (state: State, view: View, { isRemembered = true } = {}): State | null => {
	if (view.kind === 'session' && (!state.sessions[view.ref] || isSetupRef(view.ref))) {
		return null;
	}

	const shown = toShownView(state, view);

	return {
		...state,
		view: shown,
		focus: view.kind === 'session' ? view.ref : state.focus,
		viewHistory: isRemembered ? pushViewHistory(state, shown) : state.viewHistory,
	};
};

const goBack = (state: State): ReducerResult => {
	const decision = decideGoBack(state);

	if (decision.kind === 'empty') {
		return { state, effects: [describeGoBack(state, decision)] };
	}

	const shown = showView({ ...state, viewHistory: decision.rest }, decision.view, {
		isRemembered: false,
	});

	if (!shown) {
		return {
			state,
			effects: [describeGoBack(state, { kind: 'empty', skipped: decision.skipped })],
		};
	}

	const restored = { ...shown, switchOffer: null };
	const said = describeGoBack(state, decision);

	if (decision.view.kind !== 'session') {
		return { state: restored, effects: [said] };
	}

	const replayed = replayHeldLine(restored, decision.view.ref);

	return { state: replayed.state, effects: [said, ...replayed.effects] };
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

	if (isTargetInput(input)) {
		return reduceTargetAsk(state, input, stamped);
	}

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

	// Answering what a session asks is not a message a continuation could extend.
	const answered = input.type.startsWith('answer_') ? { ...state, lastSpokenSend: null } : state;

	if (isAskInput(input)) {
		return reduceAsk(answered, input, stamped);
	}

	if (isDevInput(input)) {
		return reduceDev(state, input, stamped);
	}

	if (isRedirectInput(input)) {
		return reduceRedirect(answered, input, stamped);
	}

	// A held switch lapses on the same timer as a held command.
	if (input.type === 'command_expired' && findAskKind(state, input.askId) === 'redirect') {
		return reduceRedirect(state, input, stamped);
	}

	if (isCommandInput(input)) {
		return reduceCommand(answered, input, stamped);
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
			return reduceAnswerPeer(answered, input, stamped);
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

		case 'take_back':
			return reduceTakeBack(state, input);

		case 'promote_queued':
			return promoteQueued({ state, ref: input.ref, queuedId: input.queuedId, stamped });
		case 'promote_all_queued':
			return promoteAllQueued({ state, ref: input.ref, stamped });

		case 'switch_view': {
			const { view } = input;
			const shown = showView(state, view);

			if (!shown) {
				return withoutEffects(state);
			}

			const switched =
				view.kind !== 'session'
					? { state: shown, effects: describeSwitch(state, view) }
					: input.skipHeld
						? withoutEffects(shown)
						: replayHeldLine(shown, view.ref);

			// Said first: whatever plays there next is heard as coming from there.
			return input.announce && !isSameView(state.view, shown.view)
				? { ...switched, effects: [describeSwitching(state, shown.view), ...switched.effects] }
				: switched;
		}

		case 'go_back':
			return goBack(state);

		case 'restore_view':
			return withoutEffects(showView(state, input.view, { isRemembered: false }) ?? state);

		case 'interrupt': {
			const session = state.sessions[input.ref];

			if (!session || (session.status !== 'running' && session.status !== 'blocked')) {
				return withoutEffects(state);
			}

			const settled = settleAsksForSession(state, input.ref, 'The user interrupted.');

			return {
				state: updateSession(settled.state, input.ref, (current) => ({
					...current,
					queue: [],
					voiceTurnAt: null,
					// The developer stopped the work: there is nothing to report, nor to replay, nor to
					// send back to a session that asked for it.
					reportOwed: false,
					replyOwed: null,
					compactingSince: null,
					allowOnce: null,
					currentSendId: null,
					heldLine: null,
					lineBeforeAsk: null,
					askedByLine: null,
				})),
				effects: [
					...settled.effects,
					...(input.isCorrection ? [sayAck(`Stopped ${sayRef(state, input.ref)}.`)] : []),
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

			const draft = session.draft + input.text;
			// A reply the developer's follow-up is cutting says nothing more: they are already past it.
			const { spokenInTurn, effects, held } = hasFollowUpWaiting(session)
				? { spokenInTurn: session.spokenInTurn, effects: [], held: null }
				: speakNewTag(session, draft, isOnScreen(state, input.ref));
			const drafted = updateSession(state, input.ref, (current) => ({
				...markSelfStarted(current),
				draft,
				spokenInTurn,
				...(spokenInTurn.length > current.spokenInTurn.length
					? { lineBeforeAsk: { at: stamped.at, text: cleanSessionLine(spokenInTurn.at(-1) ?? '') } }
					: {}),
			}));

			return {
				state: held
					? holdLine({ state: drafted, ref: input.ref, content: held, stamped })
					: drafted,
				effects,
			};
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

			// A message that never streamed says its lines now; streamed ones were said already.
			const spoken =
				isText && !hasFollowUpWaiting(session)
					? speakNewTag(session, input.text, isOnScreen(state, input.ref))
					: null;
			// Text and a tool call end the streamed draft; results and diffs follow the tool line.
			const shouldClearDraft = isText || input.type === 'tool';

			const isNewLine = spoken !== null && spoken.spokenInTurn.length > session.spokenInTurn.length;
			// Anything the session did after its line, but opening the question or plan it announced,
			// means the line was not that ask.
			const isOtherTool = input.type === 'tool' && !ASK_TOOLS.has(input.name);
			const isActivity = input.type === 'assistant_text' || input.type === 'tool';
			const pushed = updateSession(state, input.ref, (current) =>
				pushStreamItem(
					{
						...(isActivity ? markSelfStarted(current) : current),
						...(shouldClearDraft ? { draft: '' } : {}),
						...(spoken ? { spokenInTurn: spoken.spokenInTurn } : {}),
						...(isNewLine
							? {
									lineBeforeAsk: {
										at: stamped.at,
										text: cleanSessionLine(spoken.spokenInTurn.at(-1) ?? ''),
									},
								}
							: {}),
						...(isOtherTool ? { lineBeforeAsk: null } : {}),
					},
					item,
				),
			);

			return {
				state: spoken?.held
					? holdLine({ state: pushed, ref: input.ref, content: spoken.held, stamped })
					: pushed,
				effects: spoken?.effects ?? [],
			};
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

			// A reply cut off by the developer's follow-up is not narrated: they are already past it.
			const isCutOff = hasFollowUpWaiting(session);

			// The final message's own line, when the session wrote one: the narrator only fills a gap.
			const spoken = readSpokenTag(input.text);
			const isHeld =
				spoken !== null &&
				session.heldLine?.kind === 'line' &&
				session.heldLine.text === spoken.text;

			// A turn nobody sent (a background agent reporting back) speaks only through its own tag: its
			// untagged "still waiting" lines, narrated one after another, were noise.
			const isSelfStarted = session.currentSendId === null && !session.reportOwed;
			const isSilent = isSelfStarted && spoken === null;

			// A promised report is given even for a turn that wrote nothing.
			if ((input.text.trim() || session.reportOwed) && !isCutOff && !isSilent) {
				effects.push({
					type: 'narrate',
					ref: input.ref,
					text: input.text,
					asked: findLastUserText(session),
					isOwed: session.reportOwed,
					spoken,
					// Held while the developer looked elsewhere: streamed, but never said.
					isHeld,
					isSpokenAlready: spoken !== null && session.spokenInTurn.includes(spoken.text) && !isHeld,
					hasBackgroundAgents: hasBackgroundWork(session),
					...(input.head !== undefined ? { head: input.head } : {}),
				});
			}

			// Cleared here, before the queue head is sent: that next turn owes its own report.
			const ended = updateSession(state, input.ref, (current) => ({
				...current,
				status: 'idle',
				draft: '',
				allowOnce: null,
				voiceTurnAt: null,
				reportOwed: false,
				peerRequestsInTurn: 0,
				spokenInTurn: [],
				lineBeforeAsk: null,
				askedByLine: null,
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
			const owed = state.sessions[input.ref]?.reportOwed;
			const stopped = updateSession(settled, input.ref, (session) => ({
				...session,
				status: 'stopped',
				draft: '',
				error: input.error,
				voiceTurnAt: null,
				queue: input.error ? session.queue : [],
				allowOnce: null,
				subagents: [],
				compactingSince: null,
				reportOwed: false,
				turnFrom: null,
				replyOwed: null,
				peerRequestsInTurn: 0,
				currentSendId: null,
				heldLine: null,
				lineBeforeAsk: null,
				askedByLine: null,
			}));
			const kept = heldRedirect
				? queueHeldRedirect({ state: stopped, ask: heldRedirect, at: stamped.at, isFirst: false })
				: stopped;

			// Read after the held switch is queued: its words wait for the next start too.
			const hasWaitingWords = (kept.sessions[input.ref]?.queue.length ?? 0) > 0;

			// A report was owed: a crash before it is the report.
			if (input.error && owed) {
				return { state: kept, effects: [describeUnfinished(input.ref)] };
			}

			return input.error && hasWaitingWords
				? { state: kept, effects: [describeCrashWithWords(input.ref)] }
				: withoutEffects(kept);
		}

		case 'notes':
			return withoutEffects({
				...state,
				notes: { ...state.notes, [input.workspace]: input.lines },
			});

		case 'limits':
			return withoutEffects({ ...state, limits: input.limits });

		case 'narration':
			return withoutEffects(
				updateSession(state, input.ref, (session) => ({
					...session,
					needsUser: input.needsUser ? { text: input.text, at: stamped.at } : null,
				})),
			);

		case 'line_held': {
			// A line that asked the question now open is held as that question: switching there reads the
			// question itself, not "— still working".
			const openAsk = state.asks.find(
				(ask) => ask.ref === input.ref && (ask.kind === 'question' || ask.kind === 'plan'),
			);

			// Its alert told that question (the line was never heard): nothing more to keep.
			if (openAsk && state.sessions[input.ref]?.askedByLine !== openAsk.id) {
				return withoutEffects(state);
			}

			return withoutEffects(
				holdLine({
					state,
					ref: input.ref,
					content: openAsk
						? { kind: 'ask', askId: openAsk.id }
						: { kind: 'line', text: input.text, isAsking: input.isAsking },
					stamped,
				}),
			);
		}

		case 'held_line_announced':
			return withoutEffects(
				state.sessions[input.ref]?.heldLine?.id === input.id
					? updateSession(state, input.ref, (session) => ({
							...session,
							heldLine: session.heldLine ? { ...session.heldLine, isAnnounced: true } : null,
						}))
					: state,
			);

		case 'held_line_heard':
			return withoutEffects(
				state.sessions[input.ref]?.heldLine?.id === input.id
					? clearHeldLine(state, input.ref)
					: state,
			);

		case 'spoken_ended': {
			const ended = {
				...state,
				spoken: state.spoken.map((line) =>
					line.id === input.lineId
						? {
								...line,
								endedAt: stamped.at,
								...(input.isCut ? { isCut: true as const } : {}),
								...(input.isUnplayed ? { isUnplayed: true as const } : {}),
							}
						: line,
				),
			};
			const line = state.spoken.find((spoken) => spoken.id === input.lineId);

			return withoutEffects(
				line && !input.isUnplayed ? markHeard(ended, line, stamped.at, input.isCut) : ended,
			);
		}

		case 'spoken':
			return withoutEffects({
				...state,
				spoken: [
					...state.spoken,
					{
						id: stamped.id,
						text: input.text,
						source: input.source,
						at: stamped.at,
						...(input.ref ? { ref: input.ref } : {}),
						...(input.isAsking ? { isAsking: true as const } : {}),
						...(input.isAnswer ? { isAnswer: true as const } : {}),
						...(input.isUpdate ? { isUpdate: true as const } : {}),
						...(input.refs?.length ? { refs: input.refs } : {}),
						...(input.toldAsks?.length ? { toldAsks: input.toldAsks } : {}),
						...(input.isFiller ? { isFiller: true as const } : {}),
					},
				].slice(-SPOKEN_LINES_KEPT),
			});

		case 'voice_logged': {
			if (input.screen !== HOME_SCREEN && !state.sessions[input.screen]) {
				return withoutEffects(state);
			}

			const entry = capEntry(input.entry);
			const screenLog = [...(state.voiceLog[input.screen] ?? []), entry].slice(
				-VOICE_LOG_ENTRIES_KEPT,
			);

			return withoutEffects({
				...state,
				voiceLog: { ...state.voiceLog, [input.screen]: screenLog },
			});
		}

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

		case 'compacting': {
			const isStarting = input.isCompacting && state.sessions[input.ref]?.compactingSince === null;
			const next = updateSession(state, input.ref, (session) => ({
				...session,
				// A second "compacting" keeps the time it began.
				compactingSince: input.isCompacting ? (session.compactingSince ?? stamped.at) : null,
			}));

			// Compaction leaves a session silent for a minute or more: said once when it starts, where its
			// lines would be heard; elsewhere the tile shows it.
			return isStarting && isOnScreen(state, input.ref)
				? {
						state: next,
						effects: [
							{
								type: 'speak',
								text: describeCompactingAloud(state, input.ref),
								source: 'alert',
								ref: input.ref,
							},
						],
					}
				: withoutEffects(next);
		}

		case 'session_notice':
			return withoutEffects(
				pushNotice({ state, ref: input.ref, text: input.text, stamped, suffix: 'notice' }),
			);

		case 'transcript':
			return withoutEffects({ ...state, transcript: input.transcript });

		case 'setup':
			return withoutEffects({ ...state, setup: { missing: input.missing } });

		case 'meanwhile_added':
			return withoutEffects(addMeanwhile(state, input, stamped.at));

		case 'play_meanwhile':
			return playMeanwhile(state, stamped.at);

		case 'recap_heard':
			return withoutEffects(input.refs.reduce((heard, ref) => dropMeanwhileFor(heard, ref), state));

		case 'discord_presence':
			return withoutEffects({ ...state, discord: input.presence });

		case 'set_voice_off':
			if (input.voiceOff === state.voiceOff) {
				return withoutEffects(state);
			}

			// Back on, the updates that waited are not read out: the page showed them while it was off.
			return withoutEffects({
				...state,
				voiceOff: input.voiceOff,
				...(input.voiceOff ? {} : { meanwhile: [] }),
			});

		case 'set_speech_off':
			if (input.speechOff === state.speechOff) {
				return withoutEffects(state);
			}

			// Back on, the updates that waited are not read out: the page showed them meanwhile.
			return withoutEffects({
				...state,
				speechOff: input.speechOff,
				...(input.speechOff ? {} : { meanwhile: [] }),
			});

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

		// followSends (sends.ts) owns these.
		case 'offer_switch':
		case 'switch_offer_closed':
			return withoutEffects(state);
	}

	// A browser tab left open across an upgrade runs older code than the server: it must reload, not guess.
	const unknownInput: never = input;
	throw new Error(`unknown input: ${(unknownInput as { type: string }).type}`);
};

export const reduce = (state: State, stamped: Stamped): ReducerResult => {
	const before = { ...state, seq: stamped.seq };

	const result = followSends(before, reduceInput(before, stamped), stamped);

	return {
		...result,
		state: reconcileGroups(before, settleMeanwhile(before, result.state, stamped.input)),
	};
};
