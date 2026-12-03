// What fills the Voice OS tab, pure: one screen in the big card (a session, a task, or a list), one
// side card beside it, the screens it replaced (miniatures on the left), and the steps Back and ⌘Z
// undo. Opening a screen is a step; a side card is not, it only sits beside the screen.
export type Screen =
	| { kind: 'session'; ref: string }
	| { kind: 'list'; list: 'tasks' | 'sessions' };

export type SessionScreen = Extract<Screen, { kind: 'session' }>;

export type Side =
	| { kind: 'servers' }
	| { kind: 'logs'; server: string }
	| { kind: 'tasks' }
	| { kind: 'tools' }
	| { kind: 'needs' }
	// Sub-agents and other sessions' asks; id: the one open (a task id, a request id or the Agent
	// call's tool use id); ref: another session's runs (an exchange this one started), else its own.
	| { kind: 'runs'; id: string | null; ref?: string };

interface Snapshot {
	screen: Screen | null;
	side: Side | null;
	recent: Screen[];
}

export interface Nav extends Snapshot {
	history: Snapshot[];
}

export const MAX_RECENT = 5;
const MAX_HISTORY = 30;

export const EMPTY_NAV: Nav = { screen: null, side: null, recent: [], history: [] };

export const screenId = (screen: Screen): string =>
	screen.kind === 'session' ? `session:${screen.ref}` : `list:${screen.list}`;

const isSame = (a: Screen | null, b: Screen | null): boolean =>
	a !== null && b !== null && screenId(a) === screenId(b);

// The workstream's cards (servers, tasks, tools) stay beside a session as another one opens; a list
// takes the room alone, and Needs you closes once one of its rows is opened.
const keepsSide = (side: Side | null, next: Screen): Side | null => {
	if (!side || next.kind === 'list' || side.kind === 'needs' || side.kind === 'runs') {
		return null;
	}

	return side;
};

const snapshotOf = ({ screen, side, recent }: Nav): Snapshot => ({ screen, side, recent });

// The first screen once data is in: no step to undo.
export const startAt = (nav: Nav, screen: Screen): Nav => (nav.screen ? nav : { ...nav, screen });

export const openScreen = (nav: Nav, screen: Screen, side?: Side): Nav => {
	if (isSame(nav.screen, screen)) {
		return side ? { ...nav, side } : nav;
	}

	const recent = [...(nav.screen ? [nav.screen] : []), ...nav.recent]
		.filter((each) => !isSame(each, screen))
		.filter((each, index, all) => all.findIndex((other) => isSame(other, each)) === index)
		.slice(0, MAX_RECENT);

	return {
		screen,
		side: side ?? keepsSide(nav.side, screen),
		recent,
		history: [...nav.history, snapshotOf(nav)].slice(-MAX_HISTORY),
	};
};

// Logs are the servers' card turned to one server: one group, one pressed button.
export const sideGroupOf = (side: Side): string => (side.kind === 'logs' ? 'servers' : side.kind);

// The same card again closes it; logs are the servers' card turned to one server.
export const toggleSide = (nav: Nav, side: Side): Nav =>
	nav.side &&
	sideGroupOf(nav.side) === sideGroupOf(side) &&
	side.kind !== 'logs' &&
	nav.side.kind !== 'logs'
		? { ...nav, side: null }
		: { ...nav, side };

export const setSide = (nav: Nav, side: Side | null): Nav => ({ ...nav, side });

export const canGoBack = (nav: Nav): boolean => nav.history.length > 0;

export const goBack = (nav: Nav): Nav => {
	const previous = nav.history.at(-1);

	return previous ? { ...previous, history: nav.history.slice(0, -1) } : nav;
};

const isSameStep = (a: Snapshot, b: Snapshot | Nav | undefined): boolean =>
	b !== undefined &&
	(a.screen === null ? b.screen === null : isSame(a.screen, b.screen)) &&
	(a.side?.kind ?? null) === (b.side?.kind ?? null);

// A screen that is gone (a session removed, a task closed and swept) leaves the miniatures, and
// every step Back could land on: a step whose screen is gone is dropped, the others lose it too,
// and steps that now say the same (side by side, or the screen already shown) become one, so Back
// always moves.
export const forgetScreen = (nav: Nav, isGone: (screen: Screen) => boolean): Nav => {
	const prune = (snapshot: Snapshot): Snapshot => ({
		...snapshot,
		recent: snapshot.recent.filter((screen) => !isGone(screen)),
	});
	const pruned = nav.history
		.filter((snapshot) => !snapshot.screen || !isGone(snapshot.screen))
		.map(prune);
	const collapsed = pruned.filter((snapshot, index) => !isSameStep(snapshot, pruned[index + 1]));

	while (collapsed.length > 0 && isSameStep(collapsed[collapsed.length - 1] as Snapshot, nav)) {
		collapsed.pop();
	}

	const recent = nav.recent.filter((screen) => !isGone(screen));
	const isSameHistory =
		collapsed.length === nav.history.length &&
		collapsed.every(
			(snapshot, index) => snapshot.recent.length === nav.history[index]?.recent.length,
		);

	return recent.length === nav.recent.length && isSameHistory
		? nav
		: { ...nav, recent, history: collapsed };
};

// The address follows the screen: a reload lands where it was.
export const screenPath = (screen: Screen | null): string => {
	if (!screen) {
		return '/os';
	}

	return screen.kind === 'list'
		? `/os/${screen.list}`
		: `/os/session/${screen.ref
				.split('/')
				.map((part) => encodeURIComponent(part))
				.join('/')}`;
};

export const matchScreen = (parts: string[]): Screen | null => {
	const [kind, ...rest] = parts;

	if (kind === 'tasks' || kind === 'sessions') {
		return { kind: 'list', list: kind };
	}

	return kind === 'session' && rest.length > 0 ? { kind: 'session', ref: rest.join('/') } : null;
};
