// Every tool the session server may run, and the root actions that work from anywhere: what needs
// you, every session, every task, a session by name. The address the tab opened on adds one root,
// so a link to a session opens it in a fresh workspace.
import { root } from '@furlanluka/gen-ui-react/define-tool';
import type { ActionSpec } from '@furlanluka/gen-ui-workspace/protocol';
import type { Screen } from '../nav.js';
import { allTasks, FIND_PARAMS, findSession, needsYou, sessionsList } from './list-tools.js';
import { MUTATIONS } from './mutations.js';
import { sessionView, taskView, viewOf } from './session-tools.js';
import { devServers, runsView, serverLogs, toolsView, workstreamTasks } from './side-tools.js';

export const TOOLS = [
	sessionView,
	taskView,
	allTasks,
	sessionsList,
	needsYou,
	findSession,
	devServers,
	serverLogs,
	workstreamTasks,
	toolsView,
	runsView,
	...MUTATIONS,
];

export const ROOT = {
	needs: 'needs',
	sessions: 'sessions',
	tasks: 'tasks',
	find: 'find',
	address: 'address',
} as const;

export const rootsFor = (address: Screen | null): ActionSpec[] => [
	root(ROOT.needs, 'Show what needs me', needsYou),
	root(ROOT.sessions, 'Show all the sessions', sessionsList),
	root(ROOT.tasks, 'Show all the tasks', allTasks),
	root(ROOT.find, 'Open a session or task by name', findSession, {
		params: FIND_PARAMS,
		suggest: false,
	}),
	...(address?.kind === 'session'
		? [
				// A chip: the session server runs only a root it offers, and the tab clicks this one to
				// open where it starts.
				root(
					ROOT.address,
					`Open ${address.ref}, the session in the address bar`,
					viewOf(address.ref).with({ ref: address.ref }),
				),
			]
		: []),
];

// The root a list's address opens.
export const rootOfScreen = (screen: Screen): string =>
	screen.kind === 'session' ? ROOT.address : screen.list === 'tasks' ? ROOT.tasks : ROOT.sessions;
