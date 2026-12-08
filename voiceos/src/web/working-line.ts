// Where a running turn shows it is at work, pure. A tool call in progress shows it on its own line
// (dots and its clock), the reply arriving has its caret, and only quiet thinking and waiting on you
// get a line at the foot of the stream: nothing is said twice. Both tabs map their session onto one
// WorkingInput: the cockpit from its State, the Voice OS tab from the chat API.
import type { Session, SessionStatus } from '../shared/protocol.js';

export type WorkingState =
	| { kind: 'thinking'; since: number | null }
	| { kind: 'tool'; itemId: string; since: number }
	| { kind: 'waiting' }
	| null;

export interface WorkingInput {
	status: SessionStatus;
	// A question, a permission or another ask is open for it.
	hasAsk: boolean;
	isCompacting: boolean;
	hasDraft: boolean;
	// The stream's last line.
	last: { id: string; kind: string; at: number } | undefined;
	// When the words it is working on were sent; null when unknown.
	askedAt: number | null;
}

export const readWorkingState = ({
	status,
	hasAsk,
	isCompacting,
	hasDraft,
	last,
	askedAt,
}: WorkingInput): WorkingState => {
	if (status === 'blocked' || hasAsk) {
		return { kind: 'waiting' };
	}

	// Compaction has its own line, with its own clock; a reply arriving has its caret.
	if (status !== 'running' || isCompacting || hasDraft) {
		return null;
	}

	return last?.kind === 'tool'
		? { kind: 'tool', itemId: last.id, since: last.at }
		: { kind: 'thinking', since: askedAt };
};

export const toWorkingInput = (session: Session, hasAsk: boolean): WorkingInput => ({
	status: session.status,
	hasAsk,
	isCompacting: session.compactingSince !== null,
	hasDraft: session.draft !== '',
	last: session.stream.at(-1),
	askedAt: session.requests.at(-1)?.at ?? null,
});
