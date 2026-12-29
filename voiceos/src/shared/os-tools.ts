// Chat's tool names, on the wire. The server names the session and task
// views too (its news opens them: os/announce-feed.ts), so they live here, shared, not in web/.
export const TOOL = {
	home: 'home',
	session: 'session',
	task: 'task',
	allTasks: 'all-tasks',
	sessions: 'sessions',
	needsYou: 'needs-you',
	findSession: 'find-session',
	devServers: 'dev-servers',
	serverLogs: 'server-logs',
	workstreamTasks: 'workstream-tasks',
	closedTasks: 'closed-tasks',
	changelog: 'changelog',
	taskDetails: 'task-details',
	tools: 'tools',
	runs: 'runs',
	closeTasks: 'close-tasks',
	settings: 'settings',
	settingsSection: 'settings-section',
	sessionDetails: 'session-details',
	groupDetails: 'group-details',
	startSession: 'start-session',
	manageSession: 'manage-session',
	workstreams: 'workstreams',
	repos: 'repos',
	workstream: 'workstream',
	newWorkstream: 'new-workstream',
	repo: 'repo',
	addRepo: 'add-repo',
	setupChecks: 'setup-checks',
} as const;

// Every card beside the big one shares one place: opening another replaces it, as the tab did.
export const SIDE_SLOT = 'side';

// A card beside the big one: narrow, in the one side place.
export const SIDE = { size: 'narrow', slot: SIDE_SLOT } as const;

// Crew's news ids name the session they are about, so the tab can tell a toast's session is already
// open: `turn:<boot>:<ref>:<turn>`. A ref may carry its machine (`vm1:store-front/main`).
// crew's server takes an id of at most 200 characters: a ref too long for that is named by its
// hash (`~<hex>`), which still keeps one id per turn, and reads back as no ref, so its toast shows.
const MAX_NEWS_ID = 200;
const HASHED_REF_MARK = '~';

// FNV-1a: this runs in the browser too, and an id needs no cryptographic hash.
const hashOf = (text: string): string => {
	let hash = 0x811c9dc5;

	for (let index = 0; index < text.length; index += 1) {
		hash = Math.imul(hash ^ text.charCodeAt(index), 0x01000193);
	}

	return (hash >>> 0).toString(16).padStart(8, '0');
};

export const newsIdOf = (boot: string, ref: string, turn: string): string => {
	const id = `turn:${boot}:${ref}:${turn}`;

	return id.length <= MAX_NEWS_ID ? id : `turn:${boot}:${HASHED_REF_MARK}${hashOf(ref)}:${turn}`;
};

export const refOfNewsId = (id: string): string | null => {
	const parts = id.split(':');
	const ref = parts.slice(2, -1).join(':');

	return parts[0] === 'turn' && parts.length >= 4 && !ref.startsWith(HASHED_REF_MARK) ? ref : null;
};
