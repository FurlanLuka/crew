// A session's stream as every page draws it: its lines, the reply still arriving with its caret, the
// compaction bar and the working line, kept at the end as it grows. Chat's session, Set up's chat and
// the Voice OS tab all draw it; each maps its own session onto a StreamView, and what each adds (a
// line under an item, a note at the end) comes in through the slots.
import type { ReactNode } from 'react';
import type { PeerRun, Session, StreamItem } from '../../shared/protocol.js';
import { readShownDraft } from '../../shared/spoken-tags.js';
import { useStickToBottom } from '../use-stick-to-bottom.js';
import { type WorkingState, readWorkingState, toWorkingInput } from '../working-line.js';
import { CompactingLine } from './CompactingLine.js';
import { Markdown } from './Markdown.js';
import { StreamLine } from './StreamLine.js';
import { ThinkingLine, WaitingLine } from './WorkingLine.js';

export interface StreamView {
	items: StreamItem[];
	// The reply still arriving, as shown; empty between replies.
	draft: string;
	compactingSince: number | null;
	working: WorkingState;
	// The kind of ask it waits on, said on the waiting line.
	waitingOn?: string;
}

// The cockpit's Session as the stream draws it.
export const readSessionStream = (session: Session, hasAsk: boolean): StreamView => ({
	items: session.stream,
	draft: readShownDraft(session.draft),
	compactingSince: session.compactingSince,
	working: readWorkingState(toWorkingInput(session, hasAsk)),
});

interface SessionStreamProps {
	// Scrolls to the end when it changes: the session on screen.
	sessionRef: string;
	// Absent before the session exists: only the slots show.
	stream: StreamView | null;
	className: string;
	// Drawn right under an item: Set up's "✓ recorded" line.
	renderAfter?: (item: StreamItem) => ReactNode;
	// What clicking an item opens, if anything: an Agent call's row opens its sub-agent's transcript,
	// an exchange with another session its copy's steps.
	openFor?: (item: StreamItem) => (() => void) | null;
	// The asked session's row for an exchange with another session: its live step.
	peerRunFor?: (item: StreamItem) => PeerRun | null;
	// Drawn before the stream: a task's status block, or a button for earlier lines.
	leading?: ReactNode;
	// Drawn after the stream: a note about the session's state.
	children?: ReactNode;
}

export const SessionStream = ({
	sessionRef,
	stream,
	className,
	renderAfter,
	openFor,
	peerRunFor,
	leading,
	children,
}: SessionStreamProps) => {
	// The compaction bar is added at the end of the stream too: it comes into view like a line.
	const streamRef = useStickToBottom<HTMLElement>(sessionRef);
	const working = stream?.working ?? null;
	const runningToolId = working?.kind === 'tool' ? working.itemId : null;

	return (
		<section className={className} aria-label="stream" ref={streamRef}>
			{leading}
			{stream?.items.map((item) => {
				const after = renderAfter?.(item);
				const onOpen = openFor?.(item);
				const peerRun = peerRunFor?.(item);
				const opens = { ...(onOpen ? { onOpen } : {}), ...(peerRun ? { peerRun } : {}) };
				const running =
					item.id === runningToolId && working?.kind === 'tool'
						? { runningSince: working.since }
						: {};

				return after ? (
					<div key={item.id} className="stream-item">
						<StreamLine item={item} {...opens} {...running} />
						{after}
					</div>
				) : (
					<StreamLine key={item.id} item={item} {...opens} {...running} />
				);
			})}
			{stream?.draft && (
				<div className="line text">
					<Markdown text={stream.draft} />
					<span className="caret" />
				</div>
			)}
			{stream && stream.compactingSince !== null && (
				<CompactingLine since={stream.compactingSince} />
			)}
			{working?.kind === 'thinking' && <ThinkingLine since={working.since} />}
			{working?.kind === 'waiting' && (
				<WaitingLine {...(stream?.waitingOn ? { what: stream.waitingOn } : {})} />
			)}
			{children}
		</section>
	);
};
