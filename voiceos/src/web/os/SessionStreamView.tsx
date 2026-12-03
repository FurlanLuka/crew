// A session's stream in the big card, drawn by the page's own stream lines: its newest page from the
// chat API, earlier pages on request, the reply arriving with its caret, and the line that says it is
// at work. An Agent call whose transcript is kept opens it in the side card.
import { useEffect, useState } from 'react';
import {
	type ApiSession,
	type ApiSessionRuns,
	type ApiStreamItem,
	sessionSchema,
} from '../../api/schema.js';
import { CompactingLine } from '../components/CompactingLine.js';
import { Markdown } from '../components/Markdown.js';
import { StreamLine } from '../components/StreamLine.js';
import { ThinkingLine, WaitingLine } from '../components/WorkingLine.js';
import { useStickToBottom } from '../use-stick-to-bottom.js';
import { toStreamItem } from './adapt.js';
import { readApiWorking } from './derive.js';
import { useOsActions } from './os-context.js';
import { useOsClient } from './use-os.js';

interface Earlier {
	items: ApiStreamItem[];
	before: string | null;
}

interface SessionStreamViewProps {
	session: ApiSession;
	runs: ApiSessionRuns | null;
}

export const SessionStreamView = ({ session, runs }: SessionStreamViewProps) => {
	const client = useOsClient();
	const { toggleSide, setSide } = useOsActions();
	const scrollRef = useStickToBottom<HTMLElement>(session.ref);
	const [earlier, setEarlier] = useState<Earlier | null>(null);
	const [isLoadingEarlier, setIsLoadingEarlier] = useState(false);
	const working = readApiWorking(session);
	const runningToolId = working?.kind === 'tool' ? working.itemId : null;
	const shown = session.stream.items.map((item) => item.id);
	// The earlier pages, without what the newest page now holds.
	const older = (earlier?.items ?? []).filter((item) => !shown.includes(item.id));
	const before = earlier ? earlier.before : session.stream.before;
	const byToolUse = new Map(
		(runs?.subagents ?? []).flatMap((run) => (run.toolUseId ? [[run.toolUseId, run.taskId]] : [])),
	);

	useEffect(() => setEarlier(null), [session.ref]);

	const loadEarlier = async () => {
		if (!before) {
			return;
		}

		setIsLoadingEarlier(true);

		try {
			const page = await client.read(
				`/sessions/${encodeURIComponent(session.ref)}?before=${encodeURIComponent(before)}&limit=50`,
				sessionSchema,
			);

			setEarlier((current) => ({
				items: [...page.stream.items, ...(current?.items ?? [])],
				before: page.stream.before,
			}));
		} catch {
			// The button stays: another try may reach it.
		} finally {
			setIsLoadingEarlier(false);
		}
	};

	return (
		<section className="vo-stream os-stream" aria-label="stream" ref={scrollRef}>
			{before && (
				<button
					type="button"
					className="btn sm ghost os-earlier"
					disabled={isLoadingEarlier}
					onClick={() => void loadEarlier()}
				>
					{isLoadingEarlier ? 'Loading…' : 'Show earlier'}
				</button>
			)}
			{[...older, ...session.stream.items].map((item) => {
				const taskId =
					item.kind === 'tool' && item.toolUseId ? byToolUse.get(item.toolUseId) : undefined;
				const onOpen = taskId ? () => toggleSide({ kind: 'runs', id: taskId }) : undefined;
				const peer =
					item.kind === 'session_ask'
						? runs?.peers.find((run) => run.requestId === item.requestId)
						: undefined;

				return (
					<StreamLine
						key={item.id}
						item={toStreamItem(item)}
						{...(onOpen ? { onOpen } : {})}
						{...(peer ? { onOpen: () => setSide({ kind: 'runs', id: peer.requestId }) } : {})}
						{...(item.id === runningToolId && working?.kind === 'tool'
							? { runningSince: working.since }
							: {})}
					/>
				);
			})}
			{session.draft && (
				<div className="line text">
					<Markdown text={session.draft} />
					<span className="caret" />
				</div>
			)}
			{session.compactingSince !== null && <CompactingLine since={session.compactingSince} />}
			{working?.kind === 'thinking' && <ThinkingLine since={working.since} />}
			{working?.kind === 'waiting' && <WaitingLine />}
			{session.stream.items.length === 0 && !session.draft && (
				<div className="os-empty-stream c-dim">Nothing said here yet. Write below to start.</div>
			)}
		</section>
	);
};
