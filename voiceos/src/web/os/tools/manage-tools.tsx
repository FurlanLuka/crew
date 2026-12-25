// The cards that manage sessions, beside whatever is open: one session (its name, its group, whether
// it runs), one group, starting one (the machine first), and a request that names its session, which
// asks before it does anything. Each follows the shared lists live.
import { action, type MaybeAction, param, root } from '../workspace/define-tool.js';
import type { ActionSpec } from '../../../shared/os-protocol.js';
import { z } from 'zod';
import { countOf } from '../../count.js';
import { GroupCard } from '../GroupCard.js';
import {
	type GroupDetails,
	MANAGE_VERBS,
	type ManageAnswer,
	type ManageMatch,
	type ManageRequest,
	type ManageVerb,
	type SessionDetails,
	type StartOptions,
	toGroupDetails,
	toManageAnswer,
	toSessionDetails,
	toStartOptions,
} from '../manage.js';
import { ManageCard } from '../ManageCard.js';
import { SessionDetailsCard } from '../SessionDetailsCard.js';
import { StartCard } from '../StartCard.js';
import { defineTool } from './kit.js';
import {
	activateAndOpen,
	createGroup,
	deactivateGroup,
	deactivateSession,
	joinGroup,
	leaveGroup,
	manageNamed,
	removeSession,
	renameGroup,
	renameSession,
	startPlain,
	ungroup,
} from './manage-mutations.js';
import { activateSession } from './mutations.js';
import { loadOverview } from './overview.js';
import { SIDE, TOOL } from '../../../shared/os-tools.js';

// --- One session ---

export interface SessionDetailsData {
	// null: it is gone.
	details: SessionDetails | null;
}

// A group is two or more: one taken out of two ends it, which its yes says.
const lastPairConfirm = (label: string, held: { name: string; size: number } | null) =>
	held && held.size <= 2
		? {
				confirm: `Take ${label} out of ${held.name}? A group needs two sessions, so ${held.name} ends.`,
			}
		: {};

export const sessionDetailsActions = ({ details }: SessionDetailsData): MaybeAction[] => {
	if (!details) {
		return [];
	}

	const { ref, label, group } = details;
	const session = { ref, label };

	return [
		action('rename', 'Rename this session', renameSession.with(session), {
			params: { name: param.text('The new name') },
			suggest: false,
			hint: 'the session this card is about: “call it billing”, “rename it to …”',
		}),
		...(details.isActive
			? details.groups
					.filter((each) => each.id !== group?.id)
					.map((each) =>
						action(
							`join:${each.id}`,
							`Move it to the ${each.name} group`,
							joinGroup.with({ ...session, groupId: each.id, groupName: each.name }),
							{ suggest: false, ...lastPairConfirm(label, group) },
						),
					)
			: []),
		group &&
			action(
				'leave',
				'Take it out of its group',
				leaveGroup.with({ ...session, groupId: group.id, groupName: group.name }),
				{ suggest: false, ...lastPairConfirm(label, group) },
			),
		details.isActive &&
			details.others.length > 0 &&
			// The second session comes from the card's list.
			action('new_group', 'Make a new group with it', createGroup.with(session), {
				params: { name: param.text('The group'), other: param.text('The other session') },
				suggest: false,
				hint: 'a click on the card',
				...lastPairConfirm(label, group),
			}),
		details.isActive
			? action('deactivate', 'Deactivate this session', deactivateSession.with(session), {
					suggest: false,
					hint: 'stops its Claude: “deactivate it”, “turn it off”',
					...(details.isWorking
						? {
								confirm: `Deactivate ${label}? It is working: that stops Claude. The conversation is kept.`,
							}
						: {}),
				})
			: action('activate', 'Activate this session', activateSession.with(session), {
					hint: '“activate it”, “start it”',
				}),
		details.crash !== null &&
			action('restart', 'Restart its Claude', activateSession.with(session)),
		details.isPlain &&
			action('remove', 'Remove this session', removeSession.with(session), {
				confirm: `Remove ${label}? Its conversation leaves crew. Its folder stays.`,
				destructive: true,
				suggest: false,
				hint: 'only when asked to remove or delete the session itself',
			}),
	];
};

export const sessionDetails = defineTool({
	name: TOOL.sessionDetails,
	fields: z.object({ ref: z.string().min(1) }),
	...SIDE,
	load: async ({ fields, api }): Promise<SessionDetailsData> => ({
		details: toSessionDetails(await loadOverview(api), fields.ref),
	}),
	describe: ({ data: { details }, fields }) => ({
		title: details?.label ?? fields.ref,
		spokenTitle: details ? `${details.label}'s details` : 'a session that is gone',
		subtitle: details
			? [details.group?.name, details.machine, details.state.toLowerCase()]
					.filter(Boolean)
					.join(' · ')
			: 'This session is gone.',
		context: details
			? {
					pane: "one session's details: its name, its group and whether it is active",
					session: details.label,
					machine: details.machine,
					isActive: details.isActive,
					state: details.state,
					group: details.group?.name ?? 'none',
				}
			: { pane: 'a session that is gone' },
	}),
	actions: ({ data }) => sessionDetailsActions(data),
	component: SessionDetailsCard,
});

// --- One group ---

export interface GroupDetailsData {
	details: GroupDetails | null;
}

export const groupDetailsActions = ({ details }: GroupDetailsData): MaybeAction[] => {
	if (!details) {
		return [];
	}

	const { id, name, members } = details;
	const group = { groupId: id, groupName: name };

	return [
		action('rename', 'Rename this group', renameGroup.with(group), {
			params: { name: param.text('The new name') },
			suggest: false,
			hint: 'the group this card is about: “call it work”',
		}),
		...members.map(({ ref, label }) =>
			action(
				`take_out:${ref}`,
				`Take ${label} out of ${name}`,
				leaveGroup.with({ ...group, ref, label }),
				{ suggest: false, ...lastPairConfirm(label, { name, size: members.length }) },
			),
		),
		members.length > 0 &&
			action(
				'deactivate_all',
				'Deactivate every session in this group',
				deactivateGroup.with({
					groupName: name,
					members: members.map(({ ref, label }) => ({ ref, label })),
				}),
				{
					suggest: false,
					confirm: `Deactivate ${countOf(members.length, 'session')} in ${name}? That stops Claude${members.some((each) => each.isWorking) ? ', and some are working' : ''}. The conversations are kept.`,
				},
			),
		action('ungroup', 'Ungroup these sessions', ungroup.with(group), {
			suggest: false,
			hint: 'the group goes, its sessions stay active',
		}),
	];
};

export const groupDetails = defineTool({
	name: TOOL.groupDetails,
	fields: z.object({ group: z.string().min(1) }),
	...SIDE,
	load: async ({ fields, api }): Promise<GroupDetailsData> => ({
		details: toGroupDetails(await loadOverview(api), fields.group),
	}),
	describe: ({ data: { details } }) => ({
		title: details?.name ?? 'Group',
		spokenTitle: details ? `the ${details.name} group` : 'a group that is gone',
		subtitle: details
			? `Group · ${countOf(details.members.length, 'session')}`
			: 'This group is gone.',
		context: details
			? {
					pane: "one group's details",
					group: details.name,
					sessions: details.members.map((each) => `${each.label} on ${each.machine}`),
				}
			: { pane: 'a group that is gone' },
	}),
	actions: ({ data }) => groupDetailsActions(data),
	component: GroupCard,
});

// --- Starting one ---

const startFields = z.object({
	// Picked by its id, or named as said.
	machine: z.string().optional(),
	name: z.string().optional(),
});

export const startActions = (data: StartOptions): MaybeAction[] => {
	const { machines, machine, inactive, name } = data;
	const kept = name ? { name } : {};

	if (!machine) {
		return machines
			.filter((each) => !each.isOffline)
			.map((each) =>
				action(
					`pick:${each.id}`,
					`Start on ${each.name}`,
					startSession.with({ machine: each.id, ...kept }),
				),
			);
	}

	return [
		machines.length > 1 &&
			action('machines', 'Pick another machine', startSession.with(kept), { suggest: false }),
		...(machine.isOffline
			? []
			: [
					...inactive.map((each) =>
						action(
							`activate:${each.ref}`,
							`Activate ${each.label}`,
							activateAndOpen.with({ ref: each.ref, label: each.label }),
							{ suggest: false },
						),
					),
					action(
						'start_plain',
						'Start a new plain session',
						startPlain.with({ machine: machine.id, machineName: machine.name, ...kept }),
						{
							params: {
								dir: param.text('Its folder, only when one is said'),
								...(name ? {} : { name: param.text('Its name, only when one is said') }),
							},
							hint: `on ${machine.name}: “start it”, “a new one called research”`,
						},
					),
				]),
	];
};

export const startSession = defineTool({
	name: TOOL.startSession,
	fields: startFields,
	...SIDE,
	load: async ({ fields, api }): Promise<StartOptions> =>
		toStartOptions(await loadOverview(api), fields),
	describe: ({ data: { machine, machines, missing, inactive, name } }) => ({
		title: machine ? `Start on ${machine.name}` : 'Start a session',
		spokenTitle: machine ? `what to start on ${machine.name}` : 'the machines to start on',
		subtitle: machine
			? machine.isOffline
				? 'Offline: start one once it is back'
				: 'Its Claude starts right away'
			: 'Pick a machine first',
		speech: missing
			? `No machine is called ${missing}. Which one?`
			: machine
				? `${name ? `${name}, on` : 'On'} ${machine.name}. Start it?`
				: 'On which machine?',
		context: {
			pane: machine ? `what to start on ${machine.name}` : 'pick a machine to start a session on',
			machines: machines.map((each) => `${each.name}${each.isOffline ? ' (offline)' : ''}`),
			inactiveSessions: inactive.map((each) => each.label),
			...(name ? { newSessionName: name } : {}),
		},
	}),
	actions: ({ data }) => startActions(data),
	component: StartCard,
});

// --- By name ---

const manageFields = z.object({
	verb: z.enum(MANAGE_VERBS),
	named: z.string(),
	machine: z.string().optional(),
	to: z.string().optional(),
});

export interface ManageData {
	request: ManageRequest;
	answer: ManageAnswer;
}

// "Rename signals on studio-mini to billing?"
export const questionOf = (request: ManageRequest, answer: ManageAnswer): string => {
	const [match, ...others] = answer.matches;
	const who = match && others.length === 0 ? `${match.label} on ${match.machine}` : request.named;

	switch (request.verb) {
		case 'activate':
			return `Activate ${who}?`;
		case 'deactivate':
			return `Deactivate ${who}? The conversation is kept.`;
		case 'rename':
			return `Rename ${who} to ${request.to?.trim() ?? ''}?`;
		case 'group':
			return `Put ${who} in ${answer.group?.name ?? ''}?`;
	}
};

const doneBy = (match: ManageMatch, { request, answer }: ManageData) =>
	manageNamed.with({
		ref: match.ref,
		label: match.label,
		verb: request.verb,
		...(request.verb === 'rename' ? { to: request.to?.trim() ?? '' } : {}),
		...(answer.group ? { to: answer.group.name, groupId: answer.group.id } : {}),
	});

export const manageActions = (data: ManageData): MaybeAction[] => {
	const { matches } = data.answer;
	const [only] = matches;

	return [
		...(matches.length === 1 && only
			? [
					action('do_it', 'Yes, do it', doneBy(only, data), {
						hint: `only a yes to this card's question: “yes”, “do it”; ${questionOf(data.request, data.answer)}`,
					}),
				]
			: matches.map((match, index) =>
					action(
						`pick:${match.ref}`,
						`The one on ${match.machine}: ${match.label}`,
						doneBy(match, data),
						{ hint: `match ${index + 1}` },
					),
				)),
		action('keep', 'No, leave it', 'close', {
			hint: "a no to this card's question: “no”, “cancel”",
		}),
	];
};

export const manageSession = defineTool({
	name: TOOL.manageSession,
	fields: manageFields,
	...SIDE,
	load: async ({ fields, api }): Promise<ManageData> => ({
		request: fields,
		answer: toManageAnswer(await loadOverview(api), fields),
	}),
	describe: ({ data }) => {
		const { answer, request } = data;
		const count = answer.matches.length;

		return {
			title: `“${request.named}”`,
			spokenTitle: 'the question',
			subtitle: count > 1 ? 'More than one matches: pick one' : '',
			summary: answer.problem ?? questionOf(request, answer),
			speech:
				answer.problem ??
				(count > 1
					? `${countOf(count, 'session')} match: which one?`
					: questionOf(request, answer)),
			context: {
				pane: 'a question about one session: nothing changes until yes, or one is picked',
				question: answer.problem ?? questionOf(request, answer),
				sessions: answer.matches.map((each) => `${each.label} on ${each.machine}`),
			},
		};
	},
	actions: ({ data }) => manageActions(data),
	component: ManageCard,
});

const NAMED = {
	named: param.text('The session named, without its machine, e.g. "checkout api"'),
	machine: param.text('The machine named, e.g. "studio-mini"; only when one is named'),
};

const manageRoot = (
	verb: ManageVerb,
	label: string,
	hint: string,
	to: Record<string, ReturnType<typeof param.text>> = {},
): ActionSpec =>
	root(`${verb}_named`, label, manageSession.with({ verb }), {
		placement: 'beside',
		params: { ...NAMED, ...to },
		suggest: false,
		hint,
	});

export const startAction = (): MaybeAction =>
	action('start', 'Start a session', startSession, {
		placement: 'beside',
		hint: 'activate one or make a new one: “start a session”',
	});

// From anywhere, the session named in the words; each opens its card beside what is open.
export const MANAGE_ROOTS: ActionSpec[] = [
	root('start_session', 'Start a session', startSession, {
		placement: 'beside',
		params: {
			name: param.text('The new session\'s name, e.g. "research"; only when one is said'),
			machine: NAMED.machine,
		},
		suggest: false,
		hint: 'a new plain session, or a pick of what to activate: “start a session”, “start a session called research on studio-mini”',
	}),
	manageRoot(
		'activate',
		'Activate a session by its name',
		'only when a session is named: “activate checkout api on studio-mini”',
	),
	manageRoot(
		'deactivate',
		'Deactivate a session by its name',
		'stops its Claude, only when a session is named: “deactivate signals”',
	),
	manageRoot(
		'rename',
		'Rename a session by its name',
		'only when a session and its new name are said: “rename signals to billing”',
		{ to: param.text('The new name') },
	),
	manageRoot(
		'group',
		'Put a session in a group',
		'only when a session and a group are named: “put signals in work”, “move notes to the ops group”',
		{ to: param.text("The group's name") },
	),
];
