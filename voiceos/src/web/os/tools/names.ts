// The tools' names on the wire. Voice OS's server names the session and task views too: its news
// opens them (genui/announce-feed.ts).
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
