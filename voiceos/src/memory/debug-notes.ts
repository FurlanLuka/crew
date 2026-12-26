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
	// The session the note is about; '' when it names none.
	view: string;
	sessions: SessionSnapshot[];
	asks: AskSnapshot[];
}

const toIsoString = (timestampMs: number) => new Date(timestampMs).toISOString();

interface CreateDebugNoteParams {
	state: State;
	text: string;
	now: number;
	// The session the note names itself.
	ref?: string;
}

export const createDebugNote = ({ state, text, now, ref }: CreateDebugNoteParams): DebugNote => {
	// The log around `at` tells what happened; the note says what the developer thought was wrong.
	return {
		at: toIsoString(now),
		text,
		view: ref ?? '',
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
	};
};

export const saveDebugNote = (file: string, note: DebugNote): void => {
	// One JSON line per note beside the log: `jq` lists them, `at` finds the log lines around each.
	mkdirSync(dirname(file), { recursive: true });
	appendFileSync(file, `${JSON.stringify(note)}\n`);
};
