// What the Voice OS tab's address names, pure: the screen in its big card, so a link or a reload
// lands on it. The screens themselves are workspace panes now (tools/); this is only the address.
export type Screen =
	| { kind: 'session'; ref: string }
	| { kind: 'list'; list: 'tasks' | 'sessions' }
	| { kind: 'settings' };

export type SessionScreen = Extract<Screen, { kind: 'session' }>;

// The address follows the screen: a reload lands where it was.
export const screenPath = (screen: Screen | null): string => {
	if (!screen) {
		return '/os';
	}

	if (screen.kind === 'settings') {
		return '/os/settings';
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

	if (kind === 'settings') {
		return { kind: 'settings' };
	}

	return kind === 'session' && rest.length > 0 ? { kind: 'session', ref: rest.join('/') } : null;
};

// The page's other places the tab sends the developer.
export const CHAT_PATH = '/voice';

export const SETUP_PATH = '/setup';
