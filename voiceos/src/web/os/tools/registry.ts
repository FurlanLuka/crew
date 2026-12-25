// Every tool crew's server may run, and the root actions that work from anywhere: what needs
// you, the running agents, the sessions, a group of them, every task, a session by name (opened, started, managed) and
// the settings. The address the tab opened on
// adds one root, so a link to a session opens it in a fresh workspace.
import { param, root } from '../workspace/define-tool.js';
import type { ActionSpec } from '../../../shared/os-protocol.js';
import type { Screen } from '../nav.js';
import {
	allTasks,
	FIND_PARAMS,
	findSession,
	GROUP_PARAMS,
	needsYou,
	sessionsList,
} from './list-tools.js';
import { AGENTS_HINT, runningAgents } from './agents-tools.js';
import { MANAGE_MUTATIONS } from './manage-mutations.js';
import {
	groupDetails,
	MANAGE_ROOTS,
	manageSession,
	sessionDetails,
	startSession,
} from './manage-tools.js';
import { MUTATIONS } from './mutations.js';
import { settings, SETTINGS_ROOTS, settingsRoots, settingsSection } from './settings-tools.js';
import {
	closeTasksView,
	createTaskNamed,
	NAMED_CLOSE_PARAMS,
	TASK_MUTATIONS,
	TASK_PARAMS,
} from './task-tools.js';
import { sessionView, taskView, viewOf } from './session-tools.js';
import { devServers, runsView, serverLogs, toolsView, workstreamTasks } from './side-tools.js';

export const TOOLS = [
	sessionView,
	taskView,
	allTasks,
	sessionsList,
	needsYou,
	runningAgents,
	findSession,
	devServers,
	serverLogs,
	workstreamTasks,
	toolsView,
	runsView,
	closeTasksView,
	sessionDetails,
	groupDetails,
	startSession,
	manageSession,
	settings,
	settingsSection,
	...MUTATIONS,
	...MANAGE_MUTATIONS,
	...TASK_MUTATIONS,
];

export const ROOT = {
	needs: 'needs',
	agents: 'agents',
	sessions: 'sessions',
	group: 'group',
	tasks: 'tasks',
	find: 'find',
	newTask: 'new_task',
	closeTasks: 'close_tasks',
	address: 'address',
	...SETTINGS_ROOTS,
} as const;

export const rootsFor = (address: Screen | null): ActionSpec[] => [
	root(ROOT.needs, 'Open the Needs you list', needsYou, {
		hint: 'only when asked what needs me, or to open or show it',
	}),
	root(ROOT.agents, 'Show all running agents', runningAgents, { hint: AGENTS_HINT }),
	root(ROOT.sessions, 'Show all sessions', sessionsList, {
		hint: 'the active ones, by group: “show all sessions”, “my sessions”, “open the sessions”',
	}),
	// A group by its name, from anywhere: "open my work sessions" names a group, not one session.
	root(ROOT.group, 'Open a group of sessions by its name', sessionsList, {
		params: GROUP_PARAMS,
		suggest: false,
		hint: 'only when asked to open or show a group of sessions, e.g. "show the work group", "open my personal sessions"',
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
	// From anywhere, a workstream named: a card's own "Add a task" takes the one on screen.
	root(ROOT.newTask, 'Add a task to a workstream by its name', createTaskNamed, {
		params: { named: param.text('The workstream named, e.g. "store-front"'), ...TASK_PARAMS },
		suggest: false,
		hint: 'only when a workstream is named: “add a task to store-front to fix the cart totals”, “new task in store-api: …”',
	}),
	// Every workstream's, or one named: a card's own close takes the one on screen.
	root(ROOT.closeTasks, 'Close or delete tasks in every workstream', closeTasksView, {
		params: NAMED_CLOSE_PARAMS,
		suggest: false,
		hint: 'only when every workstream, all workstreams or a workstream by name is said: “close all done tasks everywhere”, “close all handed-over tasks in store-front”; a card asks before any closes',
	}),
	...MANAGE_ROOTS,
	...settingsRoots(),
	...(address?.kind === 'session'
		? [
				// A chip: crew's server runs only a root it offers, and the tab clicks this one to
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

// The root an address opens.
export const rootOfScreen = (screen: Screen): string => {
	if (screen.kind === 'session') {
		return ROOT.address;
	}

	if (screen.kind === 'settings') {
		return ROOT.settings;
	}

	return screen.list === 'tasks' ? ROOT.tasks : ROOT.sessions;
};
