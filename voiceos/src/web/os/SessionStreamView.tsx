// A session's stream in the big card, drawn by the page's own SessionStream: the chat API's newest
// page, earlier pages on request (mergePages keeps what slid out), and a Show earlier button. An
// Agent call opens its transcript in the side card; an exchange with another session shows the
// copy's live step and opens its steps there.
import { useEffect, useState } from 'react';
import {
	type ApiSession,
	type ApiSessionRuns,
	type ApiStreamItem,
	sessionSchema,
} from '../../api/schema.js';
import type { StreamItem } from '../../shared/protocol.js';
import { SessionStream } from '../components/SessionStream.js';
import { CrewHello, SetupClaude } from './crew/CrewHello.js';
import { listRecordedLines } from '../crew/recorded.js';
import { sessionPath, toPeerRun, toStreamItem, toStreamView } from './adapt.js';
import { useOverview, usePane } from './os-context.js';
import { SessionHello } from './SessionHello.js';
import { placeTaskCards } from './task-cards.js';
import { stateOfTask, toneOfTask } from './look.js';
import type { ApiTask } from '../../api/schema.js';
import { mergePages } from './pages.js';
import { useJumpHere } from './changelog/use-jump-here.js';
import { useIsDictatingHere } from './use-dictating.js';
import { useOsClient, useResource } from './use-os.js';

const EARLIER_PAGE = 50;

// Calls whose transcript a session keeps: their line opens it.
const AGENT_TOOLS = new Set(['Agent', 'Task']);

interface PeerWatchProps {
	sessionRef: string;
	onRuns: (ref: string, runs: ApiSessionRuns) => void;
}

// Keeps one asked session's runs read while an exchange with it is still asking.
const PeerWatch = ({ sessionRef, onRuns }: PeerWatchProps) => {
	const entry = useResource({ kind: 'runs', ref: sessionRef });

	useEffect(() => {
		if (entry?.data) {
			onRuns(sessionRef, entry.data);
		}
	}, [entry?.data, sessionRef]);

	return null;
};

// A task the session opened, in its stream: what it is and how it is doing; it opens as the big card.
const TaskCard = ({ task, onOpen }: { task: ApiTask; onOpen: () => void }) => (
	<button type="button" className="task-card" onClick={onOpen}>
		<span className={`dot ${toneOfTask(task)}`} />
		<span className="task-card-text">
			<b>
				{task.title} · task #{task.n}
			</b>
			<small>
				{stateOfTask(task)}
				{task.summary ? ` · ${task.summary}` : ''}
			</small>
		</span>
		<span className="task-card-open">open ›</span>
	</button>
);

interface SessionStreamViewProps {
	session: ApiSession;
	// A task's record: until it runs, its card shows what it is about.
	task: ApiTask | null;
}

export const SessionStreamView = ({ session, task }: SessionStreamViewProps) => {
	const client = useOsClient();
	const { run } = usePane();
	const isDictating = useIsDictatingHere();
	const overview = useOverview();
	// The tasks this session opened, each shown where it was opened.
	const opened = overview.tasks.filter((task) => task.from === session.ref && !task.isClosed);
	// Every line shown once Show earlier was used; null: the newest page alone.
	const [kept, setKept] = useState<{ items: ApiStreamItem[]; before: string | null } | null>(null);
	const [isLoadingEarlier, setIsLoadingEarlier] = useState(false);
	const [peerRuns, setPeerRuns] = useState<Record<string, ApiSessionRuns>>({});
	const newest = session.stream.items;
	const merged = kept ? mergePages(kept.items, newest) : null;
	const items = merged ?? newest;
	const before = kept && merged ? kept.before : session.stream.before;
	const asking = [
		...new Set(
			newest.flatMap((item) =>
				item.kind === 'session_ask' && item.peerRef && item.status === 'asking'
					? [item.peerRef]
					: [],
			),
		),
	];

	useEffect(() => {
		setKept(null);
		setPeerRuns({});
	}, [session.ref]);

	// As the newest page slides, what slid out stays kept.
	useEffect(() => {
		setKept((current) => {
			const items = current ? mergePages(current.items, newest) : null;

			// A jump past everything kept: back to the newest page, its own cursor loads the rest.
			return current && items ? { ...current, items } : null;
		});
	}, [newest]);

	// Whether an earlier page came.
	const loadEarlier = async (): Promise<boolean> => {
		if (!before) {
			return false;
		}

		setIsLoadingEarlier(true);

		try {
			const page = await client.read(
				`${sessionPath(session.ref)}?before=${encodeURIComponent(before)}&limit=${EARLIER_PAGE}`,
				sessionSchema,
			);

			setKept((current) => ({
				items: [...page.stream.items, ...(current?.items ?? newest)],
				before: page.stream.before,
			}));

			return true;
		} catch {
			// The button stays: another try may reach it.
			return false;
		} finally {
			setIsLoadingEarlier(false);
		}
	};

	const markedId = useJumpHere({
		sessionRef: session.ref,
		items: items.map(toStreamItem),
		canLoadEarlier: before !== null,
		isLoading: isLoadingEarlier,
		loadEarlier,
	});

	const peerRunFor = (item: StreamItem) => {
		if (item.kind !== 'session_ask' || !item.peerRef) {
			return null;
		}

		const run = peerRuns[item.peerRef]?.peers.find((peer) => peer.requestId === item.requestId);

		return run ? toPeerRun(run) : null;
	};

	const openFor = (item: StreamItem) => {
		// A transcript opens beside, which would end the dictation in the box.
		if (isDictating) {
			return null;
		}

		if (item.kind === 'tool' && item.toolUseId && AGENT_TOOLS.has(item.name)) {
			const id = item.toolUseId;

			return () => run('open_run', { id });
		}

		if (item.kind === 'session_ask' && item.peerRef && item.request === 'ask') {
			const ref = item.peerRef;
			const id = item.requestId;

			return () => run('open_peer_run', { ref, id });
		}

		return null;
	};

	const cardsAfter = placeTaskCards(items, opened);
	const isCrew = session.kind === 'setup';
	// A workstream's main session; a folder's or a plain one has no copy of a repo to speak of.
	const hasOwnRepos =
		session.kind === 'main' &&
		overview.workstreams.some((each) => each.ref === session.ref && !each.isRepoless);
	// What Crew recorded, under the command that did it.
	const recorded = new Map(
		(isCrew ? listRecordedLines(items.map(toStreamItem)) : []).map((line) => [
			line.afterId,
			line.text,
		]),
	);

	const renderAfter = (item: StreamItem) => {
		const cards = cardsAfter.get(item.id) ?? [];
		const line = recorded.get(item.id);

		return line || cards.length > 0 ? (
			<>
				{line && <div className="rec-line">✓ recorded · {line}</div>}
				{cards.map((task) => (
					<TaskCard key={task.ref} task={task} onOpen={() => run('open_task', { ref: task.ref })} />
				))}
			</>
		) : null;
	};

	return (
		<>
			{asking.map((ref) => (
				<PeerWatch
					key={ref}
					sessionRef={ref}
					onRuns={(peerRef, runs) => setPeerRuns((current) => ({ ...current, [peerRef]: runs }))}
				/>
			))}
			<SessionStream
				sessionRef={session.ref}
				stream={{ ...toStreamView(session), items: items.map(toStreamItem) }}
				className="session-stream os-stream"
				openFor={openFor}
				peerRunFor={peerRunFor}
				renderAfter={renderAfter}
				markedId={markedId}
				leading={
					before ? (
						<button
							type="button"
							className="btn sm ghost os-earlier"
							disabled={isLoadingEarlier}
							onClick={() => void loadEarlier()}
						>
							{isLoadingEarlier ? 'Loading…' : 'Show earlier'}
						</button>
					) : null
				}
			>
				{isCrew && (newest.length === 0 && !session.draft ? <CrewHello /> : <SetupClaude />)}
				{hasOwnRepos && newest.length === 0 && !session.draft && <SessionHello session={session} />}
				{!isCrew && !hasOwnRepos && newest.length === 0 && !session.draft && (
					<div className="os-empty-stream c-dim">
						{task?.body ? (
							<>
								<span className="os-lbl">What it is about</span>
								<p className="os-body-text">{task.body}</p>
							</>
						) : (
							'Nothing said here yet. Write below to start.'
						)}
					</div>
				)}
			</SessionStream>
		</>
	);
};
