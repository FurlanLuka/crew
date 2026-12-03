// The left of the Voice OS tab: the parked generative-ui groups, each a live miniature of the screen
// its main pane shows, newest first; a click brings that group back into play. Sessions and All tasks
// run their root actions, at the rail's foot, or in the top bar while there is no rail (nothing
// parked yet). On a phone it is a strip above the card, with no list buttons.
import { useSessionClient } from '@furlanluka/gen-ui-react/use-workspace';
import type { WorkspaceView } from '@furlanluka/gen-ui-workspace/protocol';
import type { ApiSession } from '../../api/schema.js';
import { isTaskRef } from '../../shared/machine-ref.js';
import { countOf } from '../count.js';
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
import type { Screen } from './nav.js';
import { useOverview } from './os-context.js';
import { ROOT } from './tools/registry.js';
import { screenOfPane } from './tools/screens.js';
import { useRootChip } from './use-root-chip.js';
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

interface ListMiniParams {
	isTasks: boolean;
	rows: { tone: Tone; isActive?: boolean }[];
	machines: number;
}

// A list's miniature, in the board's words: "4 tasks · 1 needs you", "4 tasks · 2 working",
// "4 active · 2 machines".
export const describeListMini = ({ isTasks, rows, machines }: ListMiniParams): string => {
	const needs = rows.filter((row) => row.tone === 'needs').length;
	const working = rows.filter((row) => row.tone === 'running').length;

	if (!isTasks) {
		return `${rows.length} active · ${countOf(machines, 'machine')}`;
	}

	return needs > 0
		? `${countOf(rows.length, 'task')} · ${countOf(needs, 'needs', 'need')} you`
		: `${countOf(rows.length, 'task')} · ${working} working`;
};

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
		// A task's row names its ref, a session's its machine, as the board's miniature does.
		const lines = groups
			.flatMap((group) =>
				group.rows.map((row) =>
					screen.list === 'tasks'
						? `${row.title} · ${row.sub.split(' · ')[0]}`
						: `${row.title} · ${group.head}`,
				),
			)
			.slice(0, MINI_LINES)
			.map((text): MiniLine => ({ kind: 'row', text }));
		const needs = rows.filter((row) => row.tone === 'needs').length;

		return {
			title,
			tone: needs > 0 ? 'needs' : 'off',
			state: describeListMini({
				isTasks: screen.list === 'tasks',
				rows,
				machines: overview.machines.length + 1,
			}),
			lines,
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

type Group = WorkspaceView['groups'][number];
type Pane = Group['panes'][number];

// A pane with no screen of its own (Needs you, a search): its own title and one line.
const lookOfPane = (pane: Pane): MiniLook => ({
	title: pane.title,
	tone: 'off',
	state: pane.summary || pane.subtitle,
	lines: [],
	ask: null,
});

const ScreenMini = ({ screen, onOpen }: { screen: Screen; onOpen: () => void }) => (
	<MiniPane look={useMiniLook(screen)} onOpen={onOpen} />
);

const MiniPane = ({ look, onOpen }: { look: MiniLook; onOpen: () => void }) => {
	return (
		<button
			type="button"
			className={`os-mini tone-${look.tone}`}
			aria-label={`Go back to ${look.title}`}
			onClick={onOpen}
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

// What the rail draws: a parked group with no pane draws nothing.
export const hasMiniatures = (parked: Group[]): boolean =>
	parked.some((group) => group.panes.length > 0);

export const ListButtons = ({ className }: { className: string }) => {
	const roots = useRootChip();

	return (
		<div className={`os-lists ${className}`}>
			<button
				type="button"
				className="os-pane-btn"
				disabled={!roots.has(ROOT.sessions)}
				onClick={() => roots.run(ROOT.sessions)}
			>
				Sessions
			</button>
			<button
				type="button"
				className="os-pane-btn"
				disabled={!roots.has(ROOT.tasks)}
				onClick={() => roots.run(ROOT.tasks)}
			>
				All tasks
			</button>
		</div>
	);
};

interface HistoryRailProps {
	parked: Group[];
}

export const HistoryRail = ({ parked }: HistoryRailProps) => {
	const client = useSessionClient();

	return (
		<nav className="os-rail" aria-label="Recently open">
			<svg className="os-rail-line" aria-hidden="true">
				<line x1="10" y1="20" x2="10" y2="92%" />
			</svg>
			<div className="os-rail-minis">
				{parked.map((group) => {
					const [main] = group.panes;
					const screen = main ? screenOfPane(main) : null;
					const onOpen = () => client.focus(group.id);

					return screen ? (
						<ScreenMini key={group.id} screen={screen} onOpen={onOpen} />
					) : main ? (
						<MiniPane key={group.id} look={lookOfPane(main)} onOpen={onOpen} />
					) : null;
				})}
			</div>
			<ListButtons className="os-rail-lists" />
		</nav>
	);
};
