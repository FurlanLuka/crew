// What the cards that manage sessions show, pure: one session's details, one group's, what can be
// started on which machine, and which session a request by name means.
import type { ApiSessionSummary } from '../../api/schema.js';
import { LOCAL_MACHINE } from '../../shared/machine-ref.js';
import { findGroupNamed, groupTitle } from './lists.js';
import {
	canActivate,
	describeKind,
	isManaged,
	isOffline,
	isWorking,
	lookOfSession,
	machineTitle,
	type Tone,
} from './look.js';
import type { Overview } from './os-context.js';

const lookIn = (overview: Overview, session: ApiSessionSummary) =>
	lookOfSession({
		session,
		asks: overview.asks,
		denials: overview.denials.filter((denial) => denial.ref === session.ref).length,
		isOffline: isOffline(overview.machines, session.machine),
	});

export interface GroupChoice {
	id: string;
	name: string;
	size: number;
}

const groupsOf = (overview: Overview): GroupChoice[] =>
	overview.groups.map((group) => ({
		id: group.id,
		name: groupTitle(group),
		size: group.size,
	}));

// --- One session ---

export interface SessionDetails {
	ref: string;
	label: string;
	hasName: boolean;
	machine: string;
	isOffline: boolean;
	// Why its machine is out of reach, in crew's words.
	offlineDetail: string | null;
	isPlain: boolean;
	isActive: boolean;
	isWorking: boolean;
	// Its Claude stopped by itself: what it said last.
	crash: string | null;
	state: string;
	group: GroupChoice | null;
	groups: GroupChoice[];
	// The active sessions in no group: what a new group can start with. One in a group is moved from its
	// own details, where leaving a group of two is asked about.
	others: { ref: string; label: string }[];
}

// null: no such session any more.
export const toSessionDetails = (overview: Overview, ref: string): SessionDetails | null => {
	const session = overview.sessions.find((each) => each.ref === ref);

	if (!session || !isManaged(session)) {
		return null;
	}

	const groups = groupsOf(overview);
	const held = overview.groups.find((group) => group.members.includes(ref));
	const machine = overview.machines.find((each) => each.id === session.machine);

	return {
		ref,
		label: session.label,
		hasName: session.name !== null,
		machine: machineTitle(overview.machines, session.machine),
		isOffline: isOffline(overview.machines, session.machine),
		offlineDetail: machine?.detail ?? null,
		isPlain: session.kind === 'chat',
		isActive: session.isActive,
		isWorking: isWorking(session) || session.status === 'starting',
		crash: session.isActive && session.status === 'stopped' ? session.error : null,
		state: lookIn(overview, session).state,
		group: groups.find((group) => group.id === held?.id) ?? null,
		groups,
		others: overview.sessions
			.filter(
				(each) =>
					isManaged(each) &&
					each.isActive &&
					each.ref !== ref &&
					!overview.groups.some((group) => group.members.includes(each.ref)),
			)
			.map((each) => ({ ref: each.ref, label: labelIn(overview, each) })),
	};
};

// Two sessions can share a label on two machines: then the machine tells them apart.
const labelIn = (overview: Overview, session: ApiSessionSummary): string =>
	overview.sessions.some((each) => each.ref !== session.ref && each.label === session.label)
		? `${session.label} · ${machineTitle(overview.machines, session.machine)}`
		: session.label;

// --- One group ---

export interface GroupDetails {
	id: string;
	name: string;
	// Every member, one on a machine out of reach included: it is not in members.
	size: number;
	members: { ref: string; label: string; machine: string; state: string; isWorking: boolean }[];
}

export const toGroupDetails = (overview: Overview, id: string): GroupDetails | null => {
	const group = overview.groups.find((each) => each.id === id);

	return group
		? {
				id,
				name: groupTitle(group),
				size: group.size,
				members: group.members.flatMap((ref) => {
					const session = overview.sessions.find((each) => each.ref === ref);

					return session
						? [
								{
									ref,
									label: session.label,
									machine: machineTitle(overview.machines, session.machine),
									state: lookIn(overview, session).state,
									isWorking: isWorking(session),
								},
							]
						: [];
				}),
			}
		: null;
};

// --- Starting one ---

export interface StartMachine {
	// LOCAL_MACHINE for this Mac.
	id: string;
	name: string;
	isOffline: boolean;
	detail: string | null;
	inactive: number;
}

export interface StartOptions {
	machines: StartMachine[];
	// null: pick a machine first.
	machine: StartMachine | null;
	// Asked for by a name no machine has, as said.
	missing: string | null;
	inactive: { ref: string; label: string; sub: string }[];
	folders: string[];
	name: string;
}

const MAX_FOLDERS = 4;

const spoken = (text: string): string =>
	text
		.toLowerCase()
		.replace(/[^a-z0-9#]+/g, ' ')
		.trim();

const findMachine = (machines: StartMachine[], said: string): StartMachine | null => {
	const wanted = spoken(said);

	if (!wanted) {
		return null;
	}

	return (
		machines.find((machine) => machine.id === said || spoken(machine.name) === wanted) ??
		machines.find((machine) => spoken(machine.name).includes(wanted)) ??
		null
	);
};

const idOf = (session: ApiSessionSummary): string => session.machine ?? LOCAL_MACHINE;

const listMachines = (overview: Overview): StartMachine[] =>
	[null, ...overview.machines.map((machine) => machine.id)].map((id) => ({
		id: id ?? LOCAL_MACHINE,
		name: machineTitle(overview.machines, id),
		isOffline: isOffline(overview.machines, id),
		detail: overview.machines.find((machine) => machine.id === id)?.detail ?? null,
		inactive: overview.sessions.filter((each) => each.machine === id && canActivate(each)).length,
	}));

// machine: picked by id, or named as said. With only this Mac there is nothing to pick.
export const toStartOptions = (
	overview: Overview,
	{ machine: said = '', name = '' }: { machine?: string | undefined; name?: string | undefined },
): StartOptions => {
	const machines = listMachines(overview);
	const found = findMachine(machines, said);
	const machine = found ?? (machines.length === 1 ? (machines[0] ?? null) : null);
	const here = overview.sessions.filter((each) => idOf(each) === machine?.id);

	return {
		machines,
		machine,
		missing: said && !found ? said : null,
		inactive: here.filter(canActivate).map((each) => ({
			ref: each.ref,
			label: each.label,
			sub: [describeKind(each.kind), each.branch ? `branch ${each.branch}` : '']
				.filter(Boolean)
				.join(' · '),
		})),
		folders: [
			...new Set(here.filter((each) => each.kind === 'chat' && each.cwd).map((each) => each.cwd)),
		].slice(0, MAX_FOLDERS),
		name,
	};
};

// --- By name ---

export const MANAGE_VERBS = ['activate', 'deactivate', 'rename', 'group'] as const;

export type ManageVerb = (typeof MANAGE_VERBS)[number];

export interface ManageRequest {
	verb: ManageVerb;
	// The session, as said.
	named: string;
	machine?: string | undefined;
	// The new name, or the group.
	to?: string | undefined;
}

export interface ManageMatch {
	ref: string;
	label: string;
	machine: string;
	tone: Tone;
	state: string;
	isWorking: boolean;
}

export interface ManageAnswer {
	matches: ManageMatch[];
	group: GroupChoice | null;
	// Why nothing can be done, in words.
	problem: string | null;
}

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

const VERB_STATES: Record<ManageVerb, { wants: boolean | null; otherwise: string }> = {
	activate: { wants: false, otherwise: 'is already active' },
	deactivate: { wants: true, otherwise: 'is not active' },
	rename: { wants: null, otherwise: '' },
	group: { wants: true, otherwise: 'is not active: only active sessions are grouped' },
};

// The sessions a name means: the ones called exactly that, else the ones whose name or ref holds it.
const findNamed = (sessions: ApiSessionSummary[], said: string): ApiSessionSummary[] => {
	const wanted = spoken(said);

	if (!wanted) {
		return [];
	}

	const exact = sessions.filter((each) => spoken(each.label) === wanted);

	return exact.length > 0
		? exact
		: sessions.filter(
				(each) => spoken(each.label).includes(wanted) || spoken(each.ref).includes(wanted),
			);
};

export const toManageAnswer = (overview: Overview, request: ManageRequest): ManageAnswer => {
	const { verb, named, to = '' } = request;
	const nothing = (problem: string): ManageAnswer => ({ matches: [], group: null, problem });
	const machine = request.machine?.trim()
		? findMachine(listMachines(overview), request.machine)
		: null;

	if (request.machine?.trim() && !machine) {
		return nothing(`No machine is called ${request.machine}.`);
	}

	const called = findNamed(overview.sessions.filter(isManaged), named).filter(
		(each) => !machine || idOf(each) === machine.id,
	);

	if (called.length === 0) {
		return nothing(`No session is called ${named}${machine ? ` on ${machine.name}` : ''}.`);
	}

	const { wants, otherwise } = VERB_STATES[verb];
	const fitting = called.filter((each) => wants === null || each.isActive === wants);
	const [first] = called;

	if (fitting.length === 0 && first) {
		return nothing(`${first.label} ${otherwise}.`);
	}

	if (verb === 'rename' && !to.trim()) {
		return nothing('Say the new name too: “rename signals to billing”.');
	}

	const found = verb === 'group' ? findGroupNamed(overview.groups, to) : null;

	if (verb === 'group' && !found) {
		return nothing(
			to.trim()
				? `No group is called ${to}. A new one is made from a session's details.`
				: 'Say which group: “put signals in work”.',
		);
	}

	return {
		matches: fitting.map((each) => ({
			ref: each.ref,
			label: each.label,
			machine: machineTitle(overview.machines, each.machine),
			...lookIn(overview, each),
			isWorking: isWorking(each),
		})),
		group: groupsOf(overview).find((group) => group.id === found?.id) ?? null,
		problem: null,
	};
};
