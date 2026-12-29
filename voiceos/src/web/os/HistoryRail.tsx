// The left of Chat: Crew first, whenever it is not the big card, then the parked groups, each three
// lines of text about the screen its main pane shows (its title, its state, what it waits on or last
// said), newest first; a click brings that group back into play. Sessions and All tasks run their root
// actions, at the rail's foot, or in the top bar while there is no rail (Crew alone, or Home). On a phone the
// rail is a strip above the card, its list buttons at the strip's end.
import { useSessionClient } from './workspace/use-workspace.js';
import type { WorkspaceView } from '../../shared/os-protocol.js';
import type { ApiSession, ApiTask } from '../../api/schema.js';
import { isTaskRef, SETUP_REF } from '../../shared/machine-ref.js';
import { countOf } from '../count.js';
import { groupSessions, groupTasks } from './lists.js';
import { isOffline } from '../../api/needs.js';
import {
	type Tone,
	lookOfSession,
	machineTitle,
	screenTitle,
	skipNote,
	stateOfTask,
	subLineOf,
	toneOfTask,
} from './look.js';
import { CREW_SCREEN, type Screen } from './nav.js';
import { TOOL } from '../../shared/os-tools.js';
import { useOverview } from './os-context.js';
import { ROOT } from './tools/registry.js';
import { screenOfPane } from './tools/screens.js';
import { useRootChip } from './use-root-chip.js';
import { useResource } from './use-os.js';

// An entry's last line is the session's latest narration: a page this small nearly always holds it.
const ENTRY_ITEMS = 6;

interface EntryLook {
	title: string;
	tone: Tone;
	state: string;
	sub: string | null;
}

// Settings and crew's own pages have no state to show: an entry is the title and one line, as any
// other pane's.
type ParkedScreen = Exclude<Screen, { kind: 'home' | 'settings' | 'page' }>;

const isParkedScreen = (screen: Screen | null): screen is ParkedScreen =>
	screen?.kind === 'session' || screen?.kind === 'list';

interface ListEntryParams {
	isTasks: boolean;
	rows: { tone: Tone; isActive?: boolean }[];
	// Sessions: Chat's groups the list shows.
	groups: number;
}

// A list's entry, in the board's words: "4 tasks · 1 needs you", "4 tasks · 2 working",
// "5 active · 2 groups", "3 active".
export const describeListEntry = ({ isTasks, rows, groups }: ListEntryParams): string => {
	const needs = rows.filter((row) => row.tone === 'needs').length;
	const working = rows.filter((row) => row.tone === 'running').length;

	if (!isTasks) {
		return groups > 0
			? `${rows.length} active · ${countOf(groups, 'group')}`
			: `${rows.length} active`;
	}

	return needs > 0
		? `${countOf(rows.length, 'task')} · ${countOf(needs, 'needs', 'need')} you`
		: `${countOf(rows.length, 'task')} · ${working} working`;
};

// A task's status from crew, with the summary it keeps current: "Working · 7 of 12 tests".
const stateOfTaskLine = (task: ApiTask): string =>
	[stateOfTask(task), task.summary].filter(Boolean).join(' · ');

const useEntryLook = (screen: ParkedScreen): EntryLook => {
	const overview = useOverview();
	const entry = useResource(
		screen.kind === 'session' ? { kind: 'session', ref: screen.ref, limit: ENTRY_ITEMS } : null,
	);
	const title = screenTitle(screen, overview.sessions, overview.tasks);

	if (screen.kind === 'list') {
		const isTasks = screen.list === 'tasks';
		const sessions = isTasks ? null : groupSessions({ ...overview });
		const groups = sessions
			? sessions.groups.filter((group) => !group.isCrew)
			: groupTasks(overview.tasks, overview.machines);
		const rows = groups.flatMap((group) => group.rows);
		// Its top row: a task's names its ref, a session's its group.
		const [top] = groups.flatMap((group) =>
			group.rows.map((row) =>
				isTasks ? `${row.title} · ${row.sub.split(' · ')[0]}` : `${row.title} · ${group.head}`,
			),
		);
		const needs = rows.filter((row) => row.tone === 'needs').length;

		return {
			title,
			tone: needs > 0 ? 'needs' : 'off',
			state: describeListEntry({ isTasks, rows, groups: sessions?.named.length ?? 0 }),
			sub: top ?? null,
		};
	}

	const session: ApiSession | null = entry?.data ?? null;
	const summary = overview.sessions.find((each) => each.ref === screen.ref);
	const task = isTaskRef(screen.ref)
		? overview.tasks.find((each) => each.ref === screen.ref)
		: undefined;
	const offline = summary ? isOffline(overview.machines, summary.machine) : false;
	const look = summary
		? lookOfSession({
				session: summary,
				asks: overview.asks,
				denials: overview.denials.filter((denial) => denial.ref === screen.ref).length,
				isOffline: offline,
			})
		: { tone: 'off' as const, state: 'Gone' };
	const isNeeds = look.tone === 'needs';
	// Needs you says it first; then the machine's name says which one is away, and a task's own
	// words say more than "Idle".
	const state =
		isNeeds || !summary
			? look.state
			: offline
				? `${machineTitle(overview.machines, summary.machine)} is offline`
				: task
					? stateOfTaskLine(task)
					: look.state;

	return {
		title,
		tone: task && !isNeeds && !offline ? toneOfTask(task) : look.tone,
		state: [state, summary ? skipNote(summary) : ''].filter(Boolean).join(' · '),
		sub: subLineOf(session),
	};
};

type Group = WorkspaceView['groups'][number];
type Pane = Group['panes'][number];

// A pane with no screen of its own (Needs you, a search): its own title and one line.
const lookOfPane = (pane: Pane): EntryLook => ({
	title: pane.title,
	tone: 'off',
	state: pane.summary || pane.subtitle,
	sub: null,
});

const ScreenEntry = ({ screen, onOpen }: { screen: ParkedScreen; onOpen: () => void }) => (
	<RailEntry look={useEntryLook(screen)} onOpen={onOpen} />
);

// Text only, each line cut to one with its whole text on hover.
const RailEntry = ({ look, onOpen }: { look: EntryLook; onOpen: () => void }) => (
	<button
		type="button"
		className={`os-entry tone-${look.tone}`}
		aria-label={`Go back to ${look.title}: ${[look.state, look.sub].filter(Boolean).join(', ')}`}
		onClick={onOpen}
	>
		<span className="os-entry-title">
			<span className={`dot ${look.tone}`} />
			<b title={look.title}>{look.title}</b>
		</span>
		<small className={`os-entry-state tone-${look.tone}`} title={look.state}>
			{look.state}
		</small>
		{look.sub && (
			<small className="os-entry-sub" title={look.sub}>
				{look.sub}
			</small>
		)}
	</button>
);

const isCrew = (screen: Screen | null): boolean =>
	screen?.kind === 'session' && screen.ref === SETUP_REF;

export const isCrewGroup = (group: Group): boolean => {
	const [main] = group.panes;

	return main !== undefined && isCrew(screenOfPane(main));
};

const isHomeGroup = (group: Group): boolean => group.panes[0]?.tool === TOOL.home;

// The groups the rail lists: Home is where nothing is open, never an entry.
export const withoutHome = (groups: Group[]): Group[] =>
	groups.filter((group) => !isHomeGroup(group));

interface RailParams {
	centre: Group | undefined;
	parked: Group[];
	isSmall: boolean;
}

// What the rail draws: Crew unless it is the big card, and every parked group with a pane. Home lists
// what matters itself, so it takes the width. A small screen gives up a strip only for something
// parked: Home has Crew's button.
export const hasRailEntries = ({ centre, parked, isSmall }: RailParams): boolean =>
	!(centre && isHomeGroup(centre)) &&
	(parked.some((group) => group.panes.length > 0) ||
		(!isSmall && centre !== undefined && !isCrewGroup(centre)));

// isDisabled: crew's server is out of reach, so a list would only fail to load.
export const ListButtons = ({
	className,
	isDisabled = false,
}: {
	className: string;
	isDisabled?: boolean;
}) => {
	const roots = useRootChip();

	return (
		<div className={`os-lists ${className}`}>
			<button
				type="button"
				className="os-pane-btn"
				disabled={isDisabled || !roots.has(ROOT.sessions)}
				onClick={() => roots.run(ROOT.sessions)}
			>
				Sessions
			</button>
			<button
				type="button"
				className="os-pane-btn"
				disabled={isDisabled || !roots.has(ROOT.tasks)}
				onClick={() => roots.run(ROOT.tasks)}
			>
				All tasks
			</button>
		</div>
	);
};

interface HistoryRailProps {
	// Crew is the big card: it has no entry then.
	isOnCrew: boolean;
	parked: Group[];
	isOffline: boolean;
}

export const HistoryRail = ({ isOnCrew, parked, isOffline }: HistoryRailProps) => {
	const client = useSessionClient();
	const roots = useRootChip();
	const crew = parked.find(isCrewGroup);
	const others = parked.filter((group) => group !== crew);

	return (
		<nav className="os-rail" aria-label="Recently open">
			<svg className="os-rail-line" aria-hidden="true">
				<line x1="10" y1="20" x2="10" y2="92%" />
			</svg>
			<div className="os-rail-entries">
				{!isOnCrew && (
					<ScreenEntry
						screen={CREW_SCREEN}
						onOpen={() => (crew ? client.focus(crew.id) : roots.run(ROOT.crew))}
					/>
				)}
				{others.map((group) => {
					const [main] = group.panes;
					const screen = main ? screenOfPane(main) : null;
					const onOpen = () => client.focus(group.id);

					return isParkedScreen(screen) ? (
						<ScreenEntry key={group.id} screen={screen} onOpen={onOpen} />
					) : main ? (
						<RailEntry key={group.id} look={lookOfPane(main)} onOpen={onOpen} />
					) : null;
				})}
			</div>
			<ListButtons className="os-rail-lists" isDisabled={isOffline} />
		</nav>
	);
};
