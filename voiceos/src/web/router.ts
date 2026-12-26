// The page's address: Chat's screens (/chat…), and what older addresses meant. matchRoute is pure;
// useScreen is the glue.
import { useState } from 'react';
import { CREW_SCREEN, matchScreen, type Screen, screenPath } from './os/nav.js';
import { isPhonePath } from './phone.js';

const decode = (segment: string): string => {
	try {
		return decodeURIComponent(segment);
	} catch {
		return segment;
	}
};

// Chat's addresses before it was one page: /voice was an earlier page's, /os this one's.
const CHAT_NAMES = new Set(['chat', 'voice', 'os']);

const WORKSTREAMS: Screen = { kind: 'page', page: 'workstreams' };
const REPOS: Screen = { kind: 'page', page: 'repos' };
const SETTINGS: Screen = { kind: 'settings' };

// Set up's pages, by the first part of the address, in its words before and after 8.0.
const SETUP_SCREENS: Record<string, Screen> = {
	workstreams: WORKSTREAMS,
	workstream: WORKSTREAMS,
	workspaces: WORKSTREAMS,
	workspace: WORKSTREAMS,
	worktree: WORKSTREAMS,
	repos: REPOS,
	repo: REPOS,
	projects: REPOS,
	project: REPOS,
	settings: SETTINGS,
	machine: SETTINGS,
	machines: SETTINGS,
	chat: CREW_SCREEN,
};

// null: whatever Chat opens on.
export const matchRoute = (pathname: string): Screen | null => {
	const [first, ...rest] = pathname.split('/').filter(Boolean).map(decode);

	if (first && CHAT_NAMES.has(first)) {
		return matchScreen(rest);
	}

	if (first === 'setup') {
		const page = rest[0] ?? '';

		return Object.hasOwn(SETUP_SCREENS, page) ? (SETUP_SCREENS[page] ?? null) : null;
	}

	return null;
};

// An old address is replaced by today's in place, so a bookmark keeps working. Never a phone's link: it
// is the saved app's start address, key and all.
const readLocation = (): Screen | null => {
	const screen = matchRoute(location.pathname);

	if (!isPhonePath(location.pathname)) {
		const path = screenPath(screen);

		if (path !== `${location.pathname}${location.search}`) {
			history.replaceState(null, '', path);
		}
	}

	return screen;
};

// Read once: nothing inside the page moves to another address, Chat only writes the one it shows.
export const useScreen = (): Screen | null => useState(readLocation)[0];
