// One record per voice turn for crew's log (crew server logs --cat=os-turn): what was heard, what
// was picked and how sure it was, and what came of it: the one line that says why a request did what it
// did, where the server's own log names steps and never words. Pure: the
// turn frames, the screen and the tools that ran come in, the record goes out (use-turn-log.ts sends it).
//
// A dictation's words are the developer's message, and so are words said straight to a session: a turn
// that touched either keeps only their length.
import { SEND_ACTION, SEND_TOOL } from './composer.js';
import type { TurnCaption } from './workspace/session-client.js';

export interface TurnScreen {
	// The tool of the pane "this" refers to, null on an empty screen.
	pane: string | null;
	isDictating: boolean;
}

export interface TurnRecord {
	heard?: string;
	heardLength?: number;
	via: TurnCaption['via'];
	// What came of it: the tools that ran, "dictate", "dictation closed", "asked did you mean",
	// "refused <CODE>", a built-in ("builtin.back"), "answered", "unsupported", "clicked" or "nothing".
	outcome: string;
	pick: string | null;
	confidence: number | null;
	pane: string | null;
	dictating: boolean;
}

interface TurnDraft {
	heard: string;
	via: TurnCaption['via'];
	call: string;
	reply: string;
	// The screen when its words began: the record says where they were said.
	pane: string | null;
	sawDictation: boolean;
	// Other words were heard before it was over: what ran and what was picked may not be theirs.
	isMixed: boolean;
	isDictating: boolean;
	hasSpoken: boolean;
	tools: string[];
	lastAt: number;
}

export interface TurnLogState {
	draft: TurnDraft | null;
	// The screen as the words being heard began, before any turn took them.
	listeningScreen: TurnScreen | null;
	// Tools run while no turn was open: the fast path runs a tool before it says the turn.
	pendingTools: { tool: string; at: number }[];
}

export const EMPTY_TURN_LOG: TurnLogState = {
	draft: null,
	listeningScreen: null,
	pendingTools: [],
};

// A turn that spoke and has had no frame for this long is over.
export const TURN_QUIET_MS = 6000;

// A tool counts for the next turn only when it ran just before it.
const PENDING_TOOL_MS = 5000;

const DID_YOU_MEAN = /^did you mean\b/i;

// The turn's debug line: "p3.servers 0.83 · jev 145ms" for words, a refusal code ("MISSING_VALUE") for a
// click, empty when its fast path ran the request without the model.
export const parseCall = (
	call: string,
): { pick: string | null; confidence: number | null; code: string | null } => {
	const text = call.trim();

	if (/^[A-Z][A-Z_]+$/.test(text)) {
		return { pick: null, confidence: null, code: text };
	}

	const match = /^(\S+)\s+(\d+(?:\.\d+)?)/.exec(text);

	if (match?.[1] && match[2]) {
		return { pick: match[1], confidence: Number(match[2]), code: null };
	}

	return { pick: text ? (text.split(/\s/)[0] ?? null) : null, confidence: null, code: null };
};

const outcomeOf = (draft: TurnDraft, pick: string | null, code: string | null): string => {
	if (code) {
		return `refused ${code}`;
	}

	if (DID_YOU_MEAN.test(draft.reply.trim())) {
		return 'asked did you mean';
	}

	if (draft.tools.length > 0) {
		return draft.tools.join(', ');
	}

	if (draft.sawDictation) {
		return draft.isDictating ? 'dictate' : 'dictation closed';
	}

	if (pick === 'unsupported' || pick?.startsWith('builtin.')) {
		return pick;
	}

	if (pick) {
		return 'answered';
	}

	return draft.via === 'click' ? 'clicked' : 'nothing';
};

// Its words were for a session, whether they went or not. Heard and never settled (still on their way,
// or nothing could read them), they may have been.
const isMessage = (draft: TurnDraft, pick: string | null): boolean =>
	draft.isMixed ||
	draft.tools.includes(SEND_TOOL) ||
	pick?.endsWith(`.${SEND_ACTION}`) === true ||
	(!pick &&
		!draft.tools.length &&
		(draft.via === 'transcript' || draft.via === 'model_request'));

export const toTurnRecord = (draft: TurnDraft): TurnRecord => {
	const { pick, confidence, code } = parseCall(draft.call);
	const heard = draft.heard.trim();

	return {
		...(draft.sawDictation || isMessage(draft, pick) ? { heardLength: heard.length } : { heard }),
		via: draft.via,
		outcome: outcomeOf(draft, pick, code),
		pick,
		confidence,
		pane: draft.pane,
		dictating: draft.sawDictation,
	};
};

const startDraft = (state: TurnLogState, turn: TurnCaption, screen: TurnScreen, at: number) => {
	const before = state.listeningScreen ?? screen;
	const tools = state.pendingTools
		.filter((each) => at - each.at <= PENDING_TOOL_MS)
		.map((each) => each.tool);

	return {
		heard: turn.heard,
		via: turn.via,
		call: turn.call,
		reply: turn.reply,
		pane: before.pane,
		sawDictation: before.isDictating || screen.isDictating,
		isMixed: false,
		isDictating: screen.isDictating,
		hasSpoken: turn.phase === 'speaking',
		tools,
		lastAt: at,
	};
};

interface TurnLogStep {
	state: TurnLogState;
	// The turns that ended with this step, oldest first.
	done: TurnRecord[];
}

const closed = (state: TurnLogState, done: TurnRecord[]): TurnLogStep => ({
	state: { ...state, draft: null, listeningScreen: null, pendingTools: [] },
	done,
});

// A turn frame, as the snapshot holds it, with the screen at that moment.
export const foldTurn = (
	state: TurnLogState,
	turn: TurnCaption,
	screen: TurnScreen,
	at: number,
): TurnLogStep => {
	const { draft } = state;

	// An idle after speaking is the client's own, 2.4 s after the last line: a holding line ("One sec.")
	// may still have its answer coming, so a turn that spoke ends on new words or quiet instead.
	if (turn.phase === 'idle') {
		if (!draft) {
			return { state, done: [] };
		}

		return draft.hasSpoken
			? { state: foldScreen(state, screen), done: [] }
			: closed(state, [
					toTurnRecord({
						...draft,
						call: turn.call || draft.call,
						isDictating: screen.isDictating,
					}),
				]);
	}

	if (turn.phase === 'listening') {
		const heard = turn.heard.trim();

		// New words after a turn that already answered: that turn is over, and these words begin here.
		if (draft?.hasSpoken && heard && heard !== draft.heard.trim()) {
			const step = closed(state, [toTurnRecord(draft)]);

			return { state: { ...step.state, listeningScreen: screen }, done: step.done };
		}

		if (draft) {
			return {
				state: {
					...state,
					draft: { ...draft, sawDictation: draft.sawDictation || screen.isDictating },
				},
				done: [],
			};
		}

		return {
			state: heard && !state.listeningScreen ? { ...state, listeningScreen: screen } : state,
			done: [],
		};
	}

	// Other words after this turn answered: the next turn began without an idle between. The same words
	// are still this turn: crew's server may say its holding line before it thinks.
	const heard = turn.heard.trim();

	if (draft?.hasSpoken && heard && heard !== draft.heard.trim()) {
		return {
			state: { ...EMPTY_TURN_LOG, draft: startDraft(state, turn, screen, at) },
			done: [toTurnRecord(draft)],
		};
	}

	if (!draft) {
		return {
			state: { ...state, draft: startDraft(state, turn, screen, at), pendingTools: [] },
			done: [],
		};
	}

	return {
		state: {
			...state,
			draft: {
				...draft,
				heard: turn.heard || draft.heard,
				via: turn.via,
				isMixed: draft.isMixed || (heard !== '' && heard !== draft.heard.trim()),
				call: turn.call || draft.call,
				reply: turn.reply || draft.reply,
				sawDictation: draft.sawDictation || screen.isDictating,
				isDictating: screen.isDictating,
				hasSpoken: draft.hasSpoken || turn.phase === 'speaking',
				lastAt: at,
			},
		},
		done: [],
	};
};

// The screen changed without a turn frame: a dictation opening or closing is part of the open turn.
export const foldScreen = (state: TurnLogState, screen: TurnScreen): TurnLogState =>
	state.draft
		? {
				...state,
				draft: {
					...state.draft,
					sawDictation: state.draft.sawDictation || screen.isDictating,
					isDictating: screen.isDictating,
				},
			}
		: state;

// A turn that has spoken takes a tool only right after its last frame (its holding line, the answer
// still coming); later, the tool is the next turn's, a click's or words not yet said as a turn.
const TOOL_AFTER_SPEAKING_MS = 1500;

const takesTool = (draft: TurnDraft, at: number): boolean =>
	!draft.hasSpoken || (!draft.call && at - draft.lastAt <= TOOL_AFTER_SPEAKING_MS);

// A tool crew's server ran here, whether it worked or failed.
export const foldTool = (state: TurnLogState, tool: string, at: number): TurnLogState =>
	state.draft && takesTool(state.draft, at)
		? { ...state, draft: { ...state.draft, tools: [...state.draft.tools, tool] } }
		: { ...state, pendingTools: [...state.pendingTools, { tool, at }] };

// Quiet for TURN_QUIET_MS: the open turn ends.
export const foldQuiet = (state: TurnLogState, at: number): TurnLogStep =>
	state.draft && at - state.draft.lastAt >= TURN_QUIET_MS
		? closed(state, [toTurnRecord(state.draft)])
		: { state, done: [] };
