// Every tool the session server may run, and the root actions that work from anywhere: what needs
// you, the sessions, a group of them, every task, a session by name. The address the tab opened on
// adds one root, so a link to a session opens it in a fresh workspace.
import { root } from '@furlanluka/gen-ui-react/define-tool';
import type { ActionSpec } from '@furlanluka/gen-ui-workspace/protocol';
import type { Screen } from '../nav.js';
import {
	allTasks,
	FIND_PARAMS,
	findSession,
	GROUP_PARAMS,
	needsYou,
	sessionsList,
} from './list-tools.js';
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
	group: 'group',
	tasks: 'tasks',
	find: 'find',
	address: 'address',
} as const;

export const rootsFor = (address: Screen | null): ActionSpec[] => [
	root(ROOT.needs, 'Open the Needs you list', needsYou, {
		hint: 'only when asked what needs me, or to open or show it',
	}),
	root(ROOT.sessions, 'Show all sessions', sessionsList, {
		hint: 'the active ones, by group: “show all sessions”, “my sessions”, “open the sessions”',
	}),
	// A group by its name, from anywhere: "open my work sessions" names a group, not one session.
	root(ROOT.group, 'Open a group of sessions by its name', sessionsList, {
		params: GROUP_PARAMS,
		suggest: false,
		hint: 'only when asked to open or show a group from Chat\'s top bar, e.g. "show the work group", "open my personal sessions"',
	}),
	// Hints keep the look-alikes apart: every workstream's tasks against one workstream's card, and a
	// name said against "go back to" a session opened before (both open it; the name is what was said).
	root(ROOT.tasks, 'Show all tasks', allTasks, {
		hint: "every workstream's tasks, when “all” is said: “show all tasks”, “all the tasks”",
	}),
	root(ROOT.find, 'Open a session or task by name', findSession, {
		params: FIND_PARAMS,
		suggest: false,
		hint: 'only when asked to open or go to one by name, e.g. "open store-front", "open the checkout task"',
	}),
	...(address?.kind === 'session'
		? [
				// A chip: the session server runs only a root it offers, and the tab clicks this one to
				// open where it starts. Its label names no session, so "open <name>" is never torn
				// between it and opening by name.
				root(
					ROOT.address,
					'Open the session in the address bar',
					viewOf(address.ref).with({ ref: address.ref }),
					{ hint: 'only when the address bar is said' },
				),
			]
		: []),
];

// The root a list's address opens.
export const rootOfScreen = (screen: Screen): string =>
	screen.kind === 'session' ? ROOT.address : screen.list === 'tasks' ? ROOT.tasks : ROOT.sessions;
