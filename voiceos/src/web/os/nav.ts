// What Chat's address names, pure: the screen in its big card, so a link or a reload
// lands on it. The screens themselves are workspace panes now (tools/); this is only the address.
import { SETUP_REF } from '../../shared/machine-ref.js';

// What crew holds, on every machine: opened from Settings.
export type CrewPage = 'workstreams' | 'repos';

export type Screen =
	| { kind: 'session'; ref: string }
	| { kind: 'list'; list: 'tasks' | 'sessions' }
	| { kind: 'page'; page: CrewPage }
	| { kind: 'settings' };

// The Crew session: where Chat starts, and its first entry everywhere.
export const CREW_SCREEN = { kind: 'session', ref: SETUP_REF } satisfies Screen;

export type SessionScreen = Extract<Screen, { kind: 'session' }>;

// The address follows the screen: a reload lands where it was.
export const screenPath = (screen: Screen | null): string => {
	if (!screen) {
		return '/chat';
	}

	if (screen.kind === 'settings') {
		return '/chat/settings';
	}

	if (screen.kind === 'page') {
		return `/chat/${screen.page}`;
	}

	return screen.kind === 'list'
		? `/chat/${screen.list}`
		: `/chat/session/${screen.ref
				.split('/')
				.map((part) => encodeURIComponent(part))
				.join('/')}`;
};

export const matchScreen = (parts: string[]): Screen | null => {
	const [kind, ...rest] = parts;

	if (kind === 'tasks' || kind === 'sessions') {
		return { kind: 'list', list: kind };
	}

	// The old Chat's page of sessions to activate: they are in the Sessions list.
	if (kind === 'activate') {
		return { kind: 'list', list: 'sessions' };
	}

	if (kind === 'workstreams' || kind === 'repos') {
		return { kind: 'page', page: kind };
	}

	if (kind === 'settings') {
		return { kind: 'settings' };
	}

	return kind === 'session' && rest.length > 0 ? { kind: 'session', ref: rest.join('/') } : null;
};
