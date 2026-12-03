// The left of the Voice OS tab: what filled the big card before, each a live miniature of it, newest
// first; a click brings it back. Sessions and All tasks open their lists. On a phone it is a strip
// above the card.
import type { ApiSession } from '../../api/schema.js';
import { isTaskRef } from '../../shared/machine-ref.js';
import { groupSessions, groupTasks } from './lists.js';
import {
	type MiniLine,
	type Tone,
	askTitle,
	isOffline,
	lookOfSession,
	miniLines,
	screenTitle,
	stateOfTask,
	toneOfTask,
} from './look.js';
import { type Screen, screenId } from './nav.js';
import { useOsActions, useOverview } from './os-context.js';
import { useResource } from './use-os.js';

// A miniature shows its last few lines: its read is a page that small.
const MINI_LINES = 4;

interface MiniLook {
	title: string;
	tone: Tone;
	state: string;
	lines: MiniLine[];
	ask: string | null;
}

const useMiniLook = (screen: Screen): MiniLook => {
	const overview = useOverview();
	const entry = useResource(
		screen.kind === 'session' ? { kind: 'session', ref: screen.ref, limit: MINI_LINES } : null,
	);
	const title = screenTitle(screen, overview.sessions, overview.tasks);

	if (screen.kind === 'list') {
		const groups =
			screen.list === 'tasks'
				? groupTasks(overview.tasks, overview.machines)
				: groupSessions({ ...overview });
		const rows = groups.flatMap((group) => group.rows);
		const needs = rows.filter((row) => row.tone === 'needs').length;

		return {
			title,
			tone: needs > 0 ? 'needs' : 'off',
			state: needs > 0 ? `${rows.length} · ${needs} need you` : `${rows.length} listed`,
			lines: rows.slice(0, 4).map((row) => ({ kind: 'text', text: row.title })),
			ask: null,
		};
	}

	const session: ApiSession | null = entry?.data ?? null;
	const summary = overview.sessions.find((each) => each.ref === screen.ref);
	const task = isTaskRef(screen.ref)
		? overview.tasks.find((each) => each.ref === screen.ref)
		: undefined;
	const look = summary
		? lookOfSession({
				session: summary,
				asks: overview.asks,
				denials: overview.denials.filter((denial) => denial.ref === screen.ref).length,
				isOffline: isOffline(overview.machines, summary.machine),
			})
		: { tone: 'off' as const, state: 'Gone' };
	const firstAsk = session?.asks[0];
	// A task's own words say more than "Idle": its status from crew.
	const state = task && look.tone !== 'needs' ? stateOfTask(task) : look.state;

	return {
		title,
		tone: task && look.tone !== 'needs' ? toneOfTask(task) : look.tone,
		state,
		lines: miniLines(session, MINI_LINES),
		ask: firstAsk ? askTitle(firstAsk) : session?.denials[0] ? 'A call was blocked' : null,
	};
};

const MiniPane = ({ screen }: { screen: Screen }) => {
	const { open } = useOsActions();
	const look = useMiniLook(screen);

	return (
		<button
			type="button"
			className={`os-mini tone-${look.tone}`}
			aria-label={`Go back to ${look.title}`}
			onClick={() => open(screen)}
		>
			<div className="os-mini-frame">
				<div className="os-mini-page" aria-hidden="true">
					<div className="os-mini-head">
						<span>{look.title}</span>
						<span className={`dot ${look.tone}`} />
					</div>
					<div className="os-mini-lines">
						{look.lines.map((line, index) => (
							<div key={index} className={`os-mini-${line.kind}`}>
								{line.text}
							</div>
						))}
					</div>
					{look.ask && <div className="os-mini-ask">{look.ask}</div>}
				</div>
			</div>
			<div className="os-mini-title">
				<span className={`dot ${look.tone}`} />
				<b>{look.title}</b>
			</div>
			<small className={`os-mini-state tone-${look.tone}`}>{look.state}</small>
		</button>
	);
};

interface HistoryRailProps {
	recent: Screen[];
}

export const HistoryRail = ({ recent }: HistoryRailProps) => {
	const { open } = useOsActions();

	return (
		<nav className="os-rail" aria-label="Recently open">
			{recent.map((screen) => (
				<MiniPane key={screenId(screen)} screen={screen} />
			))}
			<div className="os-rail-lists">
				<button
					type="button"
					className="os-pane-btn"
					onClick={() => open({ kind: 'list', list: 'sessions' })}
				>
					Sessions
				</button>
				<button
					type="button"
					className="os-pane-btn"
					onClick={() => open({ kind: 'list', list: 'tasks' })}
				>
					All tasks
				</button>
			</div>
		</nav>
	);
};
