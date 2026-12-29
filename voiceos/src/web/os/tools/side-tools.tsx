// The cards beside the big one, as views in one side slot: a workstream's dev servers
// and one server's log, its tasks, the saved tools, and what ran beside a session. Opening one
// replaces the one beside, as the tab always did.
import { isServerFailing } from '../../crew/derive.js';
import { action, type MaybeAction } from '../workspace/define-tool.js';
import { z } from 'zod';
import type { ApiDevServer, ApiDevServers, ApiTask, ApiTool } from '../../../api/schema.js';
import { countOf } from '../../count.js';
import { areServersRunning, stateOfTask } from '../look.js';
import { LogsCard } from '../LogsCard.js';
import { RunsCard } from '../RunsCard.js';
import { type Run, findRun, listRuns, describeRunCount } from '../runs.js';
import { ServersCard } from '../ServersCard.js';
import { TasksCard } from '../TasksCard.js';
import { ToolsCard } from '../ToolsCard.js';
import type { OsClient } from '../client.js';
import { defineCollection, defineTool } from './kit.js';
import {
	fixServer,
	openServerPage,
	removeSavedTool,
	runSavedTool,
	serversLifecycle,
} from './mutations.js';
import { SIDE, TOOL } from '../../../shared/os-tools.js';
import { openByRefActions, openRef } from './session-tools.js';
import { closeNowActions, closeTasksAction, newTaskAction } from './task-tools.js';
import { closedTasksAction } from './task-views.js';

const workstreamFields = z.object({ workstream: z.string().min(1) });

const labelOf = async (api: OsClient, workstream: string): Promise<string> =>
	(await api.load({ kind: 'sessions' })).sessions.find((each) => each.ref === workstream)?.label ??
	workstream;

export interface ServersPaneData {
	label: string;
	servers: ApiDevServers;
}

export const describeServers = ({ label, servers }: ServersPaneData) => {
	const failing = servers.servers.filter(isServerFailing);
	const starting = servers.servers.filter((server) => server.state === 'starting');

	return {
		title: 'Dev servers',
		spokenTitle: `${label}'s dev servers`,
		subtitle: `${label} · run them here, ask Setup to change them`,
		summary: failing.length > 0 ? `${failing.length} failing` : `${servers.servers.length} running`,
		speech:
			servers.servers.length === 0
				? `${label}'s dev servers are not running.`
				: failing.length > 0
					? `${failing.map((server) => server.name).join(' and ')} ${failing.length === 1 ? 'is' : 'are'} failing.`
					: starting.length > 0
						? `${starting.map((server) => server.name).join(' and ')} ${starting.length === 1 ? 'is' : 'are'} still starting.`
						: `${label}'s dev servers are running.`,
		context: {
			pane: "a workstream's dev servers",
			workstream: label,
			isStarting: servers.isStarting,
			servers: servers.servers.map((server) => ({
				name: server.name,
				state: server.state,
				port: server.port,
			})),
		},
		entities: servers.servers.map((server) => ({
			id: server.name,
			label: `${server.name} (dev server)`,
			spoken: server.name,
		})),
	};
};

export const serversActions = (
	{ label, servers }: ServersPaneData,
	workstream: string,
): MaybeAction[] => {
	const lifecycle = (verb: 'start' | 'stop' | 'restart') =>
		serversLifecycle.with({ workstream, label, verb });
	const isRunning = areServersRunning(servers);

	return [
		// The workstream's name stays out of the labels: words about it are no command (SEND_LABEL).
		!isRunning &&
			action('start', 'Start the dev servers', lifecycle('start'), {
				hint: 'only when asked to start them',
			}),
		isRunning &&
			action('restart', 'Restart the dev servers', lifecycle('restart'), {
				confirm: `Restart ${label}'s dev servers?`,
				hint: 'only when asked to restart them',
			}),
		isRunning &&
			action('stop', 'Stop the dev servers', lifecycle('stop'), {
				confirm: `Stop ${label}'s dev servers?`,
				destructive: true,
				hint: 'only when asked to stop them',
			}),
		...servers.servers.flatMap((server): MaybeAction[] => [
			action(
				`logs:${server.name}`,
				`Show the ${server.name} log`,
				serverLogs.with({ workstream, server: server.name }),
				{
					suggest: isServerFailing(server),
				},
			),
			isServerFailing(server) &&
				action(
					`fix:${server.name}`,
					`Ask the session to fix ${server.name}`,
					fixServer.with({ workstream, label, server: server.name }),
				),
		]),
		...openPageActions(workstream, servers.servers),
	];
};

// Each its own group: asked for "the page" where several have one, the doubt is asked about.
export const openPageActions = (workstream: string, servers: ApiDevServer[]): MaybeAction[] =>
	servers.map(
		(server) =>
			server.url !== null &&
			server.state === 'running' &&
			action(
				`open_page:${server.name}`,
				`Open the ${server.name} page`,
				openServerPage.with({ workstream, name: server.name, url: server.url }),
				{
					group: `open_page:${server.name}`,
					suggest: false,
					hint: `the running app of the ${server.name} dev server, in a new browser tab: “open ${server.name}”, “open this dev server”, “open the page”, “open the website”`,
				},
			),
	);

export const devServers = defineTool({
	name: TOOL.devServers,
	fields: workstreamFields,
	...SIDE,
	load: async ({ fields, api }): Promise<ServersPaneData> => {
		const [label, servers] = await Promise.all([
			labelOf(api, fields.workstream),
			api.load({ kind: 'servers', workstream: fields.workstream }),
		]);

		return { label, servers };
	},
	describe: ({ data }) => describeServers(data),
	actions: ({ data, fields }) => serversActions(data, fields.workstream),
	component: ServersCard,
});

export interface LogsPaneData {
	label: string;
	servers: ApiDevServers;
}

// A log grows without an event: the card reads and follows its lines itself, so it opens before they
// are here and a slow read holds up nothing else that is asked; the pane says which server.
export const serverLogs = defineTool({
	name: TOOL.serverLogs,
	fields: z.object({ workstream: z.string().min(1), server: z.string().min(1) }),
	...SIDE,
	load: async ({ fields, api }): Promise<LogsPaneData> => {
		const [label, servers] = await Promise.all([
			labelOf(api, fields.workstream),
			api.load({ kind: 'servers', workstream: fields.workstream }),
		]);

		return { label, servers };
	},
	describe: ({ data, fields }) => {
		const shown = data.servers.servers.find((server) => server.name === fields.server);

		return {
			title: `${fields.server} log`,
			spokenTitle: `the ${fields.server} log`,
			subtitle: `${data.label} · ${shown?.state ?? 'stopped'}`,
			context: {
				pane: "one dev server's log",
				server: fields.server,
				state: shown?.state ?? 'stopped',
			},
		};
	},
	actions: ({ data, fields }): MaybeAction[] => [
		action(
			'servers',
			'Back to the Dev servers card',
			devServers.with({ workstream: fields.workstream }),
		),
		action(
			'restart',
			'Restart the dev servers',
			serversLifecycle.with({ workstream: fields.workstream, label: data.label, verb: 'restart' }),
			{ confirm: `Restart ${data.label}'s dev servers?`, hint: 'only when asked to restart them' },
		),
		...data.servers.servers
			.filter((server) => server.name !== fields.server)
			.map((server) =>
				action(
					`logs:${server.name}`,
					`Show the ${server.name} log`,
					serverLogs.with({ workstream: fields.workstream, server: server.name }),
					{
						suggest: false,
					},
				),
			),
	],
	component: LogsCard,
});

export interface TasksPaneData {
	label: string;
	tasks: ApiTask[];
}

export const openTasksOf = (tasks: ApiTask[], workstream: string): ApiTask[] =>
	tasks.filter((task) => task.workstream === workstream && !task.isClosed);

export const workstreamTasks = defineCollection({
	name: TOOL.workstreamTasks,
	fields: workstreamFields,
	...SIDE,
	load: async ({ fields, api }): Promise<TasksPaneData> => {
		const [label, tasks] = await Promise.all([
			labelOf(api, fields.workstream),
			api.load({ kind: 'tasks' }),
		]);

		return { label, tasks: openTasksOf(tasks.tasks, fields.workstream) };
	},
	describe: ({ data }) => ({
		title: 'Tasks',
		spokenTitle: `${data.label}'s tasks`,
		subtitle: `${data.label} · opening one takes the big card`,
		summary: `${data.tasks.length} open`,
		speech:
			data.tasks.length === 0
				? `${data.label} has no open tasks.`
				: `${countOf(data.tasks.length, 'open task')}.`,
		context: {
			pane: "a workstream's open tasks",
			workstream: data.label,
			total: data.tasks.length,
		},
	}),
	rows: {
		items: (data) => data.tasks,
		id: (task) => task.ref,
		label: (task) => task.title,
		// Its own number, never its place in the list: “task 4” is #4.
		hint: (task) => `task ${task.n}`,
		line: (task) => `${task.title} (#${task.n}, ${stateOfTask(task)})`,
		open: (task) => openRef(task.ref),
		placement: 'new',
	},
	actions: ({ data, fields }) => [
		newTaskAction(fields.workstream, data.label),
		closeTasksAction(fields.workstream),
		...closeNowActions(data.tasks),
		closedTasksAction(fields.workstream),
		// The big card once tasks were closed on the one that asks which.
		...openByRefActions(),
	],
	component: TasksCard,
});

export interface ToolsPaneData {
	// The workstream they run in.
	label: string;
	tools: ApiTool[];
}

export const toolsActions = ({ label, tools }: ToolsPaneData, workstream: string): MaybeAction[] =>
	tools.flatMap((tool) => {
		const runIn = (where: 'main' | 'task') =>
			runSavedTool.with({ toolId: tool.id, name: tool.name, workstream, label, where });

		return [
			action(`run:${tool.id}`, `Run the ${tool.name} tool as a task`, runIn('task'), {
				confirm: `Run ${tool.name}? It starts as its own task.`,
				hint: 'in a new task; also when nothing says where',
			}),
			action(
				`run_main:${tool.id}`,
				`Run the ${tool.name} tool in the main session`,
				runIn('main'),
				{
					confirm: `Send ${tool.name} to ${label}'s main session?`,
					suggest: false,
					hint: 'only when “here”, “in this session” or “in the main session” is said',
				},
			),
			action(
				`remove:${tool.id}`,
				`Delete the ${tool.name} tool`,
				removeSavedTool.with({ toolId: tool.id, name: tool.name }),
				{
					confirm: `Delete ${tool.name}? It can't be undone.`,
					destructive: true,
					suggest: false,
					hint: 'only when asked to delete or remove the tool',
				},
			),
		];
	});

export const toolsView = defineTool({
	name: TOOL.tools,
	fields: workstreamFields,
	...SIDE,
	load: async ({ fields, api }): Promise<ToolsPaneData> => {
		const [label, { tools }] = await Promise.all([
			labelOf(api, fields.workstream),
			api.load({ kind: 'tools' }),
		]);

		return { label, tools };
	},
	describe: ({ data }) => ({
		title: 'Tools',
		spokenTitle: 'the saved tools',
		subtitle: `Saved prompts · they run in ${data.label}`,
		speech:
			data.tools.length === 0
				? 'No saved tools yet.'
				: `${countOf(data.tools.length, 'saved tool')}.`,
		context: { pane: 'saved tools', tools: data.tools.map((tool) => tool.name) },
		entities: data.tools.map((tool) => ({
			id: tool.id,
			label: `${tool.name} (saved tool)`,
			spoken: tool.name,
		})),
	}),
	actions: ({ data, fields }) => toolsActions(data, fields.workstream),
	component: ToolsCard,
});

export interface RunsPaneData {
	runs: Run[];
}

// other: another session's runs (an exchange the one on screen started): no list of its own to go
// back to.
export const runsFields = z.object({
	ref: z.string().min(1),
	id: z.string().optional(),
	other: z.boolean().optional(),
});

export const runsView = defineTool({
	name: TOOL.runs,
	fields: runsFields,
	...SIDE,
	load: async ({ fields, api }): Promise<RunsPaneData> => ({
		runs: listRuns(await api.load({ kind: 'runs', ref: fields.ref })),
	}),
	describe: ({ data, fields }) => {
		const open = fields.id ? findRun(data.runs, fields.id) : undefined;

		return open
			? {
					title: open.title,
					spokenTitle: 'the transcript',
					subtitle: open.sub,
					context: { pane: 'one sub-agent transcript or ask', isRunning: open.isRunning },
				}
			: {
					title: 'Agents',
					spokenTitle: 'the agents',
					subtitle: 'What ran beside this session · open one for its steps',
					speech:
						data.runs.length === 0 ? 'Nothing ran beside it yet.' : describeRunCount(data.runs),
					context: { pane: 'what ran beside a session', total: data.runs.length },
					entities: data.runs.map((run) => ({ id: run.id, label: run.title })),
				};
	},
	actions: ({ data, fields, self }) =>
		fields.id
			? [!fields.other && action('list', 'Back to the agents', self.with({ ref: fields.ref }))]
			: data.runs.map((run, index) =>
					action(
						`open:${run.id}`,
						`Open ${run.title}`,
						self.with({ ref: fields.ref, id: run.id }),
						{
							hint: `run ${index + 1}`,
							suggest: index < 2,
						},
					),
				),
	component: RunsCard,
});
