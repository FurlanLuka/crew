// The cards that manage sessions, beside whatever is open: one session (its name, whether it
// runs), starting one (the machine first), and a request that names its session, which
// asks before it does anything. Each follows the shared lists live.
import { action, type MaybeAction, param, root } from '../workspace/define-tool.js';
import type { ActionSpec } from '../../../shared/os-protocol.js';
import { z } from 'zod';
import { countOf } from '../../count.js';
import {
	MANAGE_VERBS,
	type ManageData,
	type ManageMatch,
	type ManageVerb,
	type SessionDetails,
	questionOf,
	type StartOptions,
	toManageAnswer,
	toSessionDetails,
	toStartOptions,
} from '../manage.js';
import { ManageCard } from '../ManageCard.js';
import { SessionDetailsCard } from '../SessionDetailsCard.js';
import { StartCard } from '../StartCard.js';
import { defineTool } from './kit.js';
import { openRef } from './session-tools.js';
import {
	activateAndOpen,
	deactivateSession,
	manageNamed,
	removeSession,
	renameSession,
	startPlain,
} from './manage-mutations.js';
import { activateSession, restartSession } from './mutations.js';
import { loadOverview } from './overview.js';
import { SIDE, TOOL } from '../../../shared/os-tools.js';

// --- One session ---

export interface SessionDetailsData {
	// null: it is gone.
	details: SessionDetails | null;
}

export const sessionDetailsActions = ({ details }: SessionDetailsData): MaybeAction[] => {
	if (!details) {
		return [];
	}

	const { ref, label } = details;
	const session = { ref, label };

	return [
		action('rename', 'Rename this session', renameSession.with(session), {
			params: { name: param.text('The new name') },
			suggest: false,
			hint: 'the session this card is about: “call it billing”, “rename it to …”',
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
		// Read without starting its Claude: an active one has Open on its row
		!details.isActive &&
			action('open', 'Open this session', openRef(ref), {
				placement: 'new',
				hint: '“open it”, “show me it”: read it without activating it',
			}),
		details.crash !== null && action('restart', 'Restart its Claude', restartSession.with(session)),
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
			? `${details.machine} · ${details.state.toLowerCase()}`
			: 'This session is gone.',
		context: details
			? {
					pane: "one session's details: its name and whether it is active",
					session: details.label,
					machine: details.machine,
					isActive: details.isActive,
					state: details.state,
				}
			: { pane: 'a session that is gone' },
	}),
	actions: ({ data }) => sessionDetailsActions(data),
	component: SessionDetailsCard,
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
								// Said on the way in it is filled in already: the card may still change or clear it.
								name: param.text('Its name, only when one is said'),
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

const doneBy = (match: ManageMatch, { request }: ManageData) =>
	manageNamed.with({
		ref: match.ref,
		label: match.label,
		verb: request.verb,
		...(request.verb === 'rename' ? { to: request.to?.trim() ?? '' } : {}),
	});

export const manageActions = (data: ManageData): MaybeAction[] => {
	const { matches } = data.answer;
	const [only] = matches;

	return [
		...(matches.length === 1 && only
			? [
					// Named by its session: a yes to one question is never a yes to another.
					action(`do_it:${only.ref}`, 'Yes, do it', doneBy(only, data), {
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
];
