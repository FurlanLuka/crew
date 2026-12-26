import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import type { State } from '../shared/protocol.js';

interface SessionSnapshot {
	ref: string;
	status: string;
	queued: number;
	needsUser: string | null;
	lastAsked: string | null;
}

interface AskSnapshot {
	ref: string;
	kind: string;
}

export interface DebugNote {
	at: string;
	// The developer's words for what went wrong. Older notes also carry said, heardHere and spoken.
	text: string;
	// The session on screen, or the screen's kind.
	view: string;
	sessions: SessionSnapshot[];
	asks: AskSnapshot[];
	devOffer: string | null;
}

const toIsoString = (timestampMs: number) => new Date(timestampMs).toISOString();

interface CreateDebugNoteParams {
	state: State;
	text: string;
	now: number;
	// The session the note names itself; without it, what Chat shows.
	ref?: string;
}

export const createDebugNote = ({ state, text, now, ref }: CreateDebugNoteParams): DebugNote => {
	// The log around `at` tells what happened; the note says what the developer thought was wrong.
	const view = ref ?? (state.view.kind === 'session' ? state.view.ref : state.view.kind);

	return {
		at: toIsoString(now),
		text,
		view,
		sessions: state.order.flatMap((ref) => {
			const session = state.sessions[ref];

			return session
				? [
						{
							ref,
							status: session.status,
							queued: session.queue.length,
							needsUser: session.needsUser?.text ?? null,
							lastAsked: session.requests.at(-1)?.text ?? null,
						},
					]
				: [];
		}),
		asks: state.asks.map((ask) => ({ ref: ask.ref, kind: ask.kind })),
		devOffer: state.devOffer
			? `${state.devOffer.ref} (${state.devOffer.servers.join(', ')})`
			: null,
	};
};

export const saveDebugNote = (file: string, note: DebugNote): void => {
	// One JSON line per note beside the log: `jq` lists them, `at` finds the log lines around each.
	mkdirSync(dirname(file), { recursive: true });
	appendFileSync(file, `${JSON.stringify(note)}\n`);
};
