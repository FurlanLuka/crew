// The Voice OS tab's generative-ui tool names, on the wire. The server names the session and task
// views too (its news opens them: genui/announce-feed.ts), so they live here, shared, not in web/.
export const TOOL = {
	session: 'session',
	task: 'task',
	allTasks: 'all-tasks',
	sessions: 'sessions',
	needsYou: 'needs-you',
	findSession: 'find-session',
	devServers: 'dev-servers',
	serverLogs: 'server-logs',
	workstreamTasks: 'workstream-tasks',
	tools: 'tools',
	runs: 'runs',
} as const;

// Every card beside the big one shares one place: opening another replaces it, as the tab did.
export const SIDE_SLOT = 'side';

// A card beside the big one: narrow, in the one side place.
export const SIDE = { size: 'narrow', slot: SIDE_SLOT } as const;

// Crew's news ids name the session they are about, so the tab can tell a toast's session is already
// open: `turn:<boot>:<ref>:<turn>`. A ref may carry its machine (`vm1:store-front/main`).
export const newsIdOf = (boot: string, ref: string, turn: string): string =>
	`turn:${boot}:${ref}:${turn}`;

export const refOfNewsId = (id: string): string | null => {
	const parts = id.split(':');

	return parts[0] === 'turn' && parts.length >= 4 ? parts.slice(2, -1).join(':') : null;
};
