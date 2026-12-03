// What the Voice OS tab's address names, pure: the screen in its big card, so a link or a reload
// lands on it. The screens themselves are generative-ui panes now (tools/); this is only the address.
export type Screen =
	| { kind: 'session'; ref: string }
	| { kind: 'list'; list: 'tasks' | 'sessions' };

export type SessionScreen = Extract<Screen, { kind: 'session' }>;

export const screenId = (screen: Screen): string =>
	screen.kind === 'session' ? `session:${screen.ref}` : `list:${screen.list}`;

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
