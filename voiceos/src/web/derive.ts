import {
	isHeldAsk,
	type PeerRequestStatus,
	type StreamItem,
	type PendingAsk,
	type Session,
	type State,
	type SubagentItem,
	type SubagentRun,
} from '../shared/protocol.js';
import { hasBackgroundWork } from '../state/subagents.js';

export interface Badge {
	dot: string;
	label: string;
	isAlarm: boolean;
}

export const describeSessionBadge = (session: Session, asks: PendingAsk[]): Badge => {
	const sessionAsks = asks.filter((ask) => ask.ref === session.ref);

	if (sessionAsks.some((ask) => ask.kind === 'permission')) {
		return { dot: 'blocked', label: 'permission', isAlarm: true };
	}

	if (sessionAsks.some((ask) => ask.kind === 'question')) {
		return { dot: 'blocked', label: 'question', isAlarm: true };
	}

	if (sessionAsks.some((ask) => ask.kind === 'plan')) {
		return { dot: 'blocked', label: 'plan', isAlarm: true };
	}

	if (sessionAsks.some(isHeldAsk)) {
		return { dot: 'needs', label: 'confirm', isAlarm: true };
	}

	if (session.needsUser) {
		return { dot: 'needs', label: 'asked you', isAlarm: true };
	}

	if (session.compactingSince !== null) {
		return { dot: 'running', label: 'compacting', isAlarm: false };
	}

	// Its turn ended but its background sub-agents still work: not idle yet.
	if (session.status === 'idle' && hasBackgroundWork(session)) {
		return { dot: 'running', label: 'sub-agents', isAlarm: false };
	}

	if (session.isPinned && session.status !== 'running') {
		return { dot: 'setup', label: `setup · ${session.status}`, isAlarm: false };
	}

	switch (session.status) {
		case 'running':
			return { dot: 'running', label: 'running', isAlarm: false };
		case 'starting':
			return { dot: 'starting', label: 'starting', isAlarm: false };
		case 'idle':
			return { dot: 'idle', label: 'idle', isAlarm: false };
		case 'blocked':
			return { dot: 'blocked', label: 'waiting', isAlarm: true };
		default:
			return { dot: 'stopped', label: session.error ? 'crashed' : 'stopped', isAlarm: false };
	}
};

// A long diff shows this many lines until it is opened: cut at a line, never mid-line.
export const DIFF_FOLD_LINES = 12;

// What a diff shows: all of a short one, the first lines of a long one and how many wait.
export const foldDiff = (lines: string[], isOpen: boolean): { shown: string[]; hidden: number } => {
	// Folding off one line or two saves nothing: they show.
	if (isOpen || lines.length <= DIFF_FOLD_LINES + 2) {
		return { shown: lines, hidden: 0 };
	}

	return { shown: lines.slice(0, DIFF_FOLD_LINES), hidden: lines.length - DIFF_FOLD_LINES };
};

export const classifyDiffLine = (line: string): 'add' | 'del' | 'h' | 'ctx' => {
	if (line.startsWith('@@')) {
		return 'h';
	}

	if (line.startsWith('+')) {
		return 'add';
	}

	if (line.startsWith('-')) {
		return 'del';
	}

	return 'ctx';
};

// Its last words are what it hands back: once it has ended on text, that text is its report and is
// not shown again among its lines. One that ended on a call or a result (killed, failed) has none.
export const splitRunReport = (
	run: Pick<SubagentRun, 'items'>,
	isRunning: boolean,
): { lines: SubagentItem[]; report: string | null } => {
	const last = run.items.at(-1);

	return !isRunning && last?.kind === 'text'
		? { lines: run.items.slice(0, -1), report: last.text }
		: { lines: run.items, report: null };
};

// A session waiting on the developer: an ask, a confirm, a "needs you" line.
export const isWaiting = (state: State, ref: string): boolean => {
	const session = state.sessions[ref];

	return session ? describeSessionBadge(session, state.asks).isAlarm : false;
};

// ── Sessions asking sessions ──

type AskCard = Extract<StreamItem, { kind: 'session_ask' }>;

export type PeerTone = 'ok' | 'wait' | 'needs' | 'muted' | 'bad';

export interface PeerCardLook {
	// The words around the other session's name: "Asked" checkout "for a secret".
	verb: string;
	after: string;
	pill: { tone: PeerTone; label: string };
	isWaiting: boolean;
}

const secondsBetween = (from: number, to: number): string =>
	`${Math.max(1, Math.round((to - from) / 1000))}s`;

const ASK_PILLS: Partial<Record<PeerRequestStatus, PeerCardLook['pill']>> = {
	asking: { tone: 'wait', label: 'Waiting' },
	refused: { tone: 'bad', label: 'Not asked' },
	failed: { tone: 'bad', label: 'No answer' },
};

const TASK_PILLS: Partial<Record<PeerRequestStatus, PeerCardLook['pill']>> = {
	asking: { tone: 'wait', label: 'Opening' },
	answered: { tone: 'ok', label: 'Opened' },
	refused: { tone: 'bad', label: 'Not opened' },
	failed: { tone: 'bad', label: 'Not opened' },
};

const SECRET_PILLS: Partial<Record<PeerRequestStatus, PeerCardLook['pill']>> = {
	waiting_ok: { tone: 'needs', label: 'Needs your OK' },
	asking: { tone: 'wait', label: 'Copying' },
	answered: { tone: 'ok', label: 'Copied' },
	refused: { tone: 'bad', label: 'Refused' },
	failed: { tone: 'bad', label: 'Not copied' },
};

const FALLBACK_PILL: PeerCardLook['pill'] = { tone: 'muted', label: '…' };

// One exchange as the asking session's card shows it.
export const describePeerCard = (item: AskCard): PeerCardLook => {
	if (item.request === 'task') {
		return {
			verb: 'Opened a task for',
			after: '',
			pill: TASK_PILLS[item.status] ?? FALLBACK_PILL,
			isWaiting: item.status === 'asking',
		};
	}

	if (item.request === 'secret') {
		return {
			verb: 'Asked',
			after: 'for a secret',
			pill: SECRET_PILLS[item.status] ?? FALLBACK_PILL,
			isWaiting: item.status === 'asking',
		};
	}

	const answered =
		item.status === 'answered'
			? {
					tone: 'ok' as const,
					label: item.settledAt
						? `Answered · ${secondsBetween(item.at, item.settledAt)}`
						: 'Answered',
				}
			: null;

	return {
		verb: item.status === 'asking' ? 'Asking' : 'Asked',
		after: '',
		pill: answered ?? ASK_PILLS[item.status] ?? FALLBACK_PILL,
		isWaiting: item.status === 'asking',
	};
};

// Two letters for a session's badge: store-front/main → SF, checkout → CH.
export const readInitials = (label: string): string => {
	const words = (label.split('/')[0] ?? label).split(/[-_\s.]+/).filter(Boolean);
	const letters =
		words.length > 1 ? words.map((word) => word[0]).join('') : (words[0] ?? '?').slice(0, 2);

	return letters.slice(0, 2).toUpperCase();
};

// The palette sessions' avatars are drawn from (data-color in the CSS).
export const SESSION_COLORS = ['blue', 'violet', 'pink', 'teal', 'sand', 'slate'] as const;
export type SessionColor = (typeof SESSION_COLORS)[number];

// The same session always gets the same colour.
export const readSessionColor = (ref: string): SessionColor => {
	let hash = 0;

	for (const char of ref) {
		hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
	}

	return SESSION_COLORS[hash % SESSION_COLORS.length] ?? 'blue';
};
