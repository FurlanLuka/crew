// The left of Chat: every active session, always in the same place, and under each its open tasks. A
// click opens one as the big card; one still open behind it comes back with the card beside it. On a
// phone it is a strip of chips above the card, without the tasks.
import { useEffect, useMemo, useRef, useState } from 'react';
import type { ViewPane } from '../../shared/os-protocol.js';
import { SETUP_REF } from '../../shared/machine-ref.js';
import { ListButtons } from './ListButtons.js';
import { subLineOf } from './look.js';
import { useOsActions, useOverview } from './os-context.js';
import { listRail, type RailSession, type RailTask, toChip } from './rail.js';
import { colorStyle } from './session-color.js';
import { ROOT } from './tools/registry.js';
import { screenOfPane } from './tools/screens.js';
import { openByRefActionOf } from './tools/session-tools.js';
import { useResource } from './use-os.js';
import { useRootChip } from './use-root-chip.js';
import { useSessionClient } from './workspace/use-workspace.js';

// A row's last words are the session's latest narration: a page this small nearly always holds it.
const ROW_ITEMS = 6;

const TaskRow = ({ task, onOpen }: { task: RailTask; onOpen: (ref: string) => void }) => (
	<button
		type="button"
		className="os-rail-task"
		aria-current={task.isOpen ? 'page' : undefined}
		aria-label={`${task.title}, ${task.state}`}
		title={`${task.title} · ${task.state}`}
		onClick={() => onOpen(task.ref)}
	>
		<span className={`dot ${task.tone}`} />
		<span className="os-rail-cut">{task.title}</span>
	</button>
);

interface SessionRowProps {
	session: RailSession;
	onOpen: (ref: string) => void;
}

const SessionRow = ({ session, onOpen }: SessionRowProps) => {
	const [isUnfolded, setIsUnfolded] = useState(false);
	const entry = useResource({ kind: 'session', ref: session.ref, limit: ROW_ITEMS });
	const words = subLineOf(entry?.data ?? null);
	const toStart = session.tasks.filter((task) => task.isFolded).length;
	const tasks = session.tasks.filter((task) => isUnfolded || !task.isFolded);

	return (
		<div className="os-rail-session" style={colorStyle(session.color)}>
			<button
				type="button"
				className={`os-rail-row ${toStart > 0 ? 'has-count' : ''}`}
				aria-current={session.isOpen ? 'page' : undefined}
				title={[session.title, session.state, words].filter(Boolean).join(' · ')}
				onClick={() => onOpen(session.ref)}
			>
				<span className="os-rail-title">
					<span className={`dot ${session.tone}`} />
					<b className="os-rail-cut">{session.title}</b>
				</span>
				<small className="os-rail-state os-rail-cut">
					<span className={`tone-${session.tone}`}>{session.state}</span>
					{words && ` · ${words}`}
				</small>
			</button>
			{toStart > 0 && (
				<button
					type="button"
					className="os-rail-count"
					aria-expanded={isUnfolded}
					aria-label={
						isUnfolded
							? `Hide what is to start in ${session.title}`
							: `${toStart} to start in ${session.title}`
					}
					onClick={() => setIsUnfolded(!isUnfolded)}
				>
					{isUnfolded ? 'Hide' : `${toStart} to start`}
				</button>
			)}
			{tasks.length > 0 && (
				<div className="os-rail-tasks">
					{tasks.map((task) => (
						<TaskRow key={task.ref} task={task} onOpen={onOpen} />
					))}
				</div>
			)}
		</div>
	);
};

interface SessionRailProps {
	main: ViewPane | undefined;
	isOffline: boolean;
}

export const SessionRail = ({ main, isOffline }: SessionRailProps) => {
	const workspace = useSessionClient();
	const roots = useRootChip();
	const overview = useOverview();
	const { isSmall } = useOsActions();
	const listRef = useRef<HTMLDivElement | null>(null);
	const screen = main ? screenOfPane(main) : null;
	const openRef = screen?.kind === 'session' ? screen.ref : null;
	const sessions = useMemo(() => {
		const listed = listRail(overview, openRef);

		return isSmall ? listed.map(toChip) : listed;
	}, [overview, openRef, isSmall]);

	// Opened from elsewhere (a list, a notification), its row may be out of sight.
	useEffect(() => {
		listRef.current
			?.querySelector('[aria-current]')
			?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
	}, [openRef]);

	const open = (ref: string) => {
		if (ref === openRef) {
			return;
		}

		if (ref === SETUP_REF) {
			roots.run(ROOT.crew);
		} else if (main) {
			workspace.runAction(main.id, main.resultId, openByRefActionOf(ref), { ref });
		}
	};

	return (
		<nav className="os-rail" aria-label="Active sessions">
			<div className="os-rail-list" ref={listRef}>
				{sessions.map((session) => (
					<SessionRow key={session.ref} session={session} onOpen={open} />
				))}
				{overview.active.length === 0 && (
					<p className="os-rail-empty">The sessions you activate stay here.</p>
				)}
			</div>
			<ListButtons className="os-rail-lists" isDisabled={isOffline} />
		</nav>
	);
};
