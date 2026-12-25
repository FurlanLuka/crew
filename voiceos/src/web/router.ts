// The page's halves from location.pathname: Home (/), Chat (/chat…) and Set up (/setup…). matchRoute
// and buildPath are pure; useRoute is the pushState glue.
import { useCallback, useEffect, useState } from 'react';
import { LOCAL_MACHINE } from '../shared/machine-ref.js';
import { isPhonePath } from './phone.js';
import { type Screen, matchScreen, screenPath } from './os/nav.js';

export type BoardTab = 'repos' | 'workstreams';

// A workstream's pages are under its ref; a repo's under its name. A project is only the name its
// workstreams are grouped under: it has no page of its own.
export type SetupPage =
	| { page: 'board'; tab: BoardTab }
	| { page: 'chat' }
	| { page: 'repo'; name: string }
	| { page: 'repo-new' }
	| { page: 'repo-edit'; name: string }
	| { page: 'check'; name: string }
	| { page: 'workstream'; ref: string }
	// project: the project it opens in, when it was started from one.
	| { page: 'workstream-new'; project?: string }
	| { page: 'rename'; ref: string }
	| { page: 'duplicate'; ref: string }
	| { page: 'machine' }
	| { page: 'machine-new' }
	| { page: 'settings' }
	| { page: 'import' }
	| { page: 'export' };

// machine: the machine Set up configures; LOCAL_MACHINE for this Mac.
export type Route =
	| { half: 'home' }
	// screen: what Chat's big card shows; null: whatever it opens on.
	| { half: 'chat'; screen: Screen | null }
	| { half: 'setup'; machine: string; page: SetupPage };

export const HOME_ROUTE: Route = { half: 'home' };
// Workstreams are where the work is: the board opens on them.
export const BOARD: SetupPage = { page: 'board', tab: 'workstreams' };
export const REPOS_BOARD: SetupPage = { page: 'board', tab: 'repos' };

const decode = (segment: string): string => {
	try {
		return decodeURIComponent(segment);
	} catch {
		return segment;
	}
};

const encode = (segment: string): string =>
	encodeURIComponent(segment).replace(/%3A/gi, ':').replace(/%40/g, '@');

// A ref keeps its slash as a path separator: each side is encoded on its own.
const encodeRef = (ref: string): string => ref.split('/').map(encode).join('/');

const toNewWorkstream = (project: string | undefined): SetupPage =>
	project ? { page: 'workstream-new', project } : { page: 'workstream-new' };

// A workstream's page and the ones under it, from the path after its ref.
const matchWorkstream = (
	project: string | undefined,
	name: string | undefined,
	below?: string,
): SetupPage => {
	if (!project || !name) {
		return BOARD;
	}

	const ref = `${project}/${name}`;

	// Its progress and its logs were pages of their own: both are on the workstream's page now.
	return below === 'rename' || below === 'duplicate'
		? { page: below, ref }
		: { page: 'workstream', ref };
};

const matchRepo = (name: string | undefined, below?: string): SetupPage => {
	if (!name) {
		return REPOS_BOARD;
	}

	return below === 'edit'
		? { page: 'repo-edit', name }
		: below === 'check'
			? { page: 'check', name }
			: { page: 'repo', name };
};

// Old addresses (before 8.0: workspaces, worktrees and projects) still land where they meant; the
// page then shows its new address (useRoute replaces it).
const matchSetup = (parts: string[]): SetupPage => {
	const [first, second, third, fourth] = parts;

	switch (first) {
		case undefined:
		// The first run moved to Home; an old link to it lands on the board, which sends a first run
		// there.
		case 'welcome':
			return BOARD;
		case 'workstreams':
		case 'workspaces':
			return second === 'new' ? toNewWorkstream(third) : BOARD;
		case 'repos':
		case 'projects':
			return second === 'new' ? { page: 'repo-new' } : REPOS_BOARD;
		case 'chat':
		case 'machine':
		case 'settings':
		case 'import':
		case 'export':
			return { page: first };
		case 'machines':
			return second === 'new' ? { page: 'machine-new' } : { page: 'machine' };
		case 'repo':
		case 'project':
			return matchRepo(second, third);
		// A workspace was a project: its page was the board, its new worktree a new workstream in it.
		case 'workspace':
			return second && third === 'new-worktree' ? toNewWorkstream(second) : BOARD;
		case 'workstream':
		case 'worktree':
			return matchWorkstream(second, third, fourth);
		default:
			return BOARD;
	}
};

// Chat's addresses before it was one page: /voice was the old Chat's, /os the Voice OS tab's.
const CHAT_HALVES = new Set(['chat', 'voice', 'os']);

// search: location.search, which carries the machine Set up is on (?on=vm1).
export const matchRoute = (pathname: string, search = ''): Route => {
	const parts = pathname.split('/').filter(Boolean).map(decode);
	const [first, ...rest] = parts;

	// A phone's link (/phone/<key>) is Chat, sized for its screen; its key is not a screen.
	if (first === 'phone') {
		return { half: 'chat', screen: null };
	}

	if (first && CHAT_HALVES.has(first)) {
		return { half: 'chat', screen: matchScreen(rest) };
	}

	if (first === 'setup') {
		const machine = new URLSearchParams(search).get('on') || LOCAL_MACHINE;

		return { half: 'setup', machine, page: matchSetup(rest) };
	}

	return HOME_ROUTE;
};

const setupPath = (page: SetupPage): string => {
	switch (page.page) {
		case 'board':
			return page.tab === 'repos' ? '/setup/repos' : '/setup';
		case 'chat':
		case 'machine':
		case 'settings':
		case 'import':
		case 'export':
			return `/setup/${page.page}`;
		case 'machine-new':
			return '/setup/machines/new';
		case 'repo-new':
			return '/setup/repos/new';
		case 'workstream-new':
			return page.project
				? `/setup/workstreams/new/${encode(page.project)}`
				: '/setup/workstreams/new';
		case 'repo':
			return `/setup/repo/${encode(page.name)}`;
		case 'repo-edit':
			return `/setup/repo/${encode(page.name)}/edit`;
		case 'check':
			return `/setup/repo/${encode(page.name)}/check`;
		case 'workstream':
			return `/setup/workstream/${encodeRef(page.ref)}`;
		case 'rename':
		case 'duplicate':
			return `/setup/workstream/${encodeRef(page.ref)}/${page.page}`;
	}
};

export const buildPath = (route: Route): string => {
	switch (route.half) {
		case 'home':
			return '/';
		case 'chat':
			return screenPath(route.screen);
		case 'setup': {
			const path = setupPath(route.page);

			return route.machine === LOCAL_MACHINE
				? path
				: `${path}?on=${encodeURIComponent(route.machine)}`;
		}
	}
};

export type Navigate = (route: Route, options?: { replace?: boolean }) => void;

// The route the address names; an old address (/voice, /os, a pre-8.0 Set up page) is replaced by the
// new one in place, so a bookmark keeps working and the bar shows the words the page uses. Never a
// phone's link: it is the saved app's start address, key and all.
const readLocation = (): Route => {
	const route = matchRoute(location.pathname, location.search);
	const path = buildPath(route);

	if (
		route.half !== 'home' &&
		!isPhonePath(location.pathname) &&
		path !== `${location.pathname}${location.search}`
	) {
		history.replaceState(null, '', path);
	}

	return route;
};

export const useRoute = (): { route: Route; navigate: Navigate } => {
	const [route, setRoute] = useState<Route>(readLocation);

	useEffect(() => {
		const handlePop = () => setRoute(readLocation());

		window.addEventListener('popstate', handlePop);

		return () => window.removeEventListener('popstate', handlePop);
	}, []);

	const navigate = useCallback<Navigate>((next, options = {}) => {
		const path = buildPath(next);

		if (path !== `${location.pathname}${location.search}`) {
			if (options.replace) {
				history.replaceState(null, '', path);
			} else {
				history.pushState(null, '', path);
			}
		}

		setRoute(next);
	}, []);

	return { route, navigate };
};
