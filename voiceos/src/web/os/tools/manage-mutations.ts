// The changes to sessions and their groups, as mutations: a click and the same words take one path.
import type { MutationResult } from '../../../shared/os-protocol.js';
import { z } from 'zod';
import { readMachine, toLocalRef } from '../../../shared/machine-ref.js';
import { activateRequest, type ApiRequest, describeRefusal, part, sessionPath } from '../adapt.js';
import { countOf } from '../../count.js';
import { MANAGE_VERBS } from '../manage.js';
import { beginStart, holdPlain, isMakingPlain, releasePlain } from '../started.js';
import { isOk, readCrewLine, runCrew } from '../../setup/api.js';
import { defineMutation } from './kit.js';
import { outcomeOf, run } from './mutations.js';
import { TOOL } from '../../../shared/os-tools.js';

const ref = z.string().min(1);
const group = { groupId: z.string().min(1), groupName: z.string() };
const session = { ref, label: z.string() };

const groupPath = (id: string): string => `/groups/${part(id)}`;

const memberRequest = (id: string, member: string, isIn: boolean): ApiRequest =>
	isIn
		? { method: 'POST', path: `${groupPath(id)}/members`, body: { ref: member } }
		: { method: 'DELETE', path: `${groupPath(id)}/members/${part(member)}` };

const deactivateRequest = (each: string): ApiRequest => ({
	method: 'POST',
	path: `${sessionPath(each)}/deactivate`,
});

const renameRequest = (each: string, name: string): ApiRequest => ({
	method: 'POST',
	path: `${sessionPath(each)}/name`,
	body: { name },
});

export const renameSession = defineMutation({
	name: 'rename-session',
	// An empty name goes back to crew's own.
	fields: z.object({ ...session, name: z.string().max(200).default('') }),
	run: async ({ fields, api }) => {
		const name = fields.name.trim();

		return outcomeOf(
			await run(api, renameRequest(fields.ref, name)),
			name ? `Renamed ${fields.label} to ${name}.` : `${fields.label} is back to crew's name.`,
		);
	},
});

export const deactivateSession = defineMutation({
	name: 'deactivate-session',
	fields: z.object(session),
	run: async ({ fields, api }) =>
		outcomeOf(
			await run(api, deactivateRequest(fields.ref)),
			`Deactivated ${fields.label}. The conversation is kept.`,
		),
});

export const joinGroup = defineMutation({
	name: 'join-group',
	fields: z.object({ ...session, ...group }),
	run: async ({ fields, api }) =>
		outcomeOf(
			await run(api, memberRequest(fields.groupId, fields.ref, true)),
			`Put ${fields.label} in ${fields.groupName}.`,
		),
});

export const leaveGroup = defineMutation({
	name: 'leave-group',
	fields: z.object({ ...session, ...group }),
	run: async ({ fields, api }) =>
		outcomeOf(
			await run(api, memberRequest(fields.groupId, fields.ref, false)),
			`Took ${fields.label} out of ${fields.groupName}.`,
		),
});

// other: the second session's ref, as the card lists it: a group is two or more.
export const createGroup = defineMutation({
	name: 'create-group',
	fields: z.object({ ...session, name: z.string().trim().min(1), other: z.string().min(1) }),
	run: async ({ fields, api }) =>
		outcomeOf(
			await run(api, {
				method: 'POST',
				path: '/groups',
				body: { name: fields.name, refs: [fields.ref, fields.other] },
			}),
			`Made the group ${fields.name}.`,
		),
});

export const renameGroup = defineMutation({
	name: 'rename-group',
	fields: z.object({ ...group, name: z.string().trim().min(1) }),
	run: async ({ fields, api }) =>
		outcomeOf(
			await run(api, {
				method: 'POST',
				path: groupPath(fields.groupId),
				body: { name: fields.name },
			}),
			`Renamed ${fields.groupName} to ${fields.name}.`,
		),
});

export const ungroup = defineMutation({
	name: 'ungroup',
	fields: z.object(group),
	run: async ({ fields, api }) =>
		outcomeOf(
			await run(api, { method: 'DELETE', path: groupPath(fields.groupId) }),
			`Ungrouped ${fields.groupName}. Its sessions stay active.`,
		),
});

// One after another: a refusal is said and the rest still stop.
export const deactivateGroup = defineMutation({
	name: 'deactivate-group',
	fields: z.object({
		groupName: z.string(),
		members: z.array(z.object(session)).min(1),
	}),
	run: async ({ fields, api }): Promise<MutationResult> => {
		const refusals: string[] = [];

		for (const member of fields.members) {
			const result = await run(api, deactivateRequest(member.ref));

			if (!result.ok) {
				refusals.push(`${member.label}: ${describeRefusal(result.code, result.message)}`);
			}
		}

		const count = fields.members.length - refusals.length;
		const speech = [
			count > 0
				? `Deactivated ${countOf(count, 'session')} of ${fields.groupName}. Their conversations are kept.`
				: '',
			...refusals,
		]
			.filter(Boolean)
			.join(' ');

		return count > 0 ? { status: 'done', speech, toast: speech } : { status: 'conflict', speech };
	},
});

// Activated from the Start card: it opens as well.
export const activateAndOpen = defineMutation({
	name: 'activate-and-open',
	fields: z.object(session),
	run: async ({ fields, api }) => {
		const { settle } = beginStart();
		const result = await run(api, activateRequest(fields.ref));

		settle(result.ok ? { kind: 'started', ref: fields.ref } : { kind: 'failed', text: null });

		return outcomeOf(result, `Activated ${fields.label}.`);
	},
});

// The tab does one thing at a time, and a click made meanwhile finds its card read anew and is refused:
// a crew slower than this is answered with "still starting", and the tab opens the session once made.
const ANSWER_WITHIN_MS = 500;
// Another machine lists what was made there on its own beat, about every ten seconds.
const LISTED_WITHIN_MS = 30_000;

export const startPlain = defineMutation({
	name: 'start-plain',
	fields: z.object({
		machine: z.string().min(1),
		machineName: z.string(),
		dir: z.string().optional(),
		name: z.string().optional(),
	}),
	run: async ({ fields, api }) => {
		// One at a time, however slow: words said twice must not make two.
		if (isMakingPlain()) {
			return { status: 'conflict', speech: 'The last one is still starting.' };
		}

		const dir = fields.dir?.trim();
		const name = fields.name?.trim();
		const title = name || 'a plain session';
		let isLate = false;

		const { id, settle } = beginStart();

		holdPlain(id);

		const starting = run(api, {
			method: 'POST',
			path: '/sessions',
			body: { machine: fields.machine, ...(dir ? { dir } : {}), ...(name ? { name } : {}) },
		}).then((result) => {
			if (result.ok && result.ref) {
				// Released as it opens (use-open-started.ts); a machine that never lists it holds nothing for long.
				setTimeout(() => releasePlain(id), LISTED_WITHIN_MS);
				settle({ kind: 'started', ref: result.ref });
			} else {
				releasePlain(id);
				settle({
					kind: 'failed',
					text: !result.ok && isLate ? describeRefusal(result.code, result.message) : null,
				});
			}

			return result;
		});
		const late = new Promise<null>((resolve) => {
			setTimeout(() => {
				isLate = true;
				resolve(null);
			}, ANSWER_WITHIN_MS);
		});
		const result = await Promise.race([starting, late]);
		const done = `Started ${title} on ${fields.machineName}.`;

		if (result) {
			return outcomeOf(result, done);
		}

		const waiting = `Still starting ${title} on ${fields.machineName}. It opens once it is ready.`;

		return { status: 'done', speech: waiting, toast: waiting };
	},
});

// A plain session gone for good: Claude stopped, crew's record of it removed, its name freed. Its
// folder is the developer's and stays.
export const removeSession = defineMutation({
	name: 'remove-session',
	fields: z.object(session),
	run: async ({ fields, api }): Promise<MutationResult> => {
		const stopped = await run(api, deactivateRequest(fields.ref));

		const reply = await runCrew(readMachine(fields.ref), {
			type: 'chat_rm',
			id: toLocalRef(fields.ref),
		});

		if (!isOk(reply)) {
			return {
				status: 'conflict',
				speech: [
					readCrewLine(reply) || `${fields.label} was not removed.`,
					stopped.ok ? 'It is deactivated.' : '',
				]
					.filter(Boolean)
					.join(' '),
			};
		}

		await run(api, renameRequest(fields.ref, ''));

		const done = `Removed ${fields.label}. Its folder is still there.`;

		return { status: 'done', speech: done, toast: done };
	},
});

// A request that named its session, once its card got a yes: done, and the card becomes that session's
// details, where the change shows.
export const manageNamed = defineMutation({
	name: 'manage-named',
	fields: z.object({
		...session,
		verb: z.enum(MANAGE_VERBS),
		to: z.string().default(''),
		groupId: z.string().default(''),
	}),
	run: async ({ fields, api }) => {
		const { verb, ref: sessionRef, label, to, groupId } = fields;
		const [request, done] = ((): [ApiRequest, string] => {
			switch (verb) {
				case 'activate':
					return [activateRequest(sessionRef), `Activated ${label}.`];
				case 'deactivate':
					return [deactivateRequest(sessionRef), `Deactivated ${label}. The conversation is kept.`];
				case 'rename':
					return [renameRequest(sessionRef, to), `Renamed ${label} to ${to}.`];
				case 'group':
					return [memberRequest(groupId, sessionRef, true), `Put ${label} in ${to}.`];
			}
		})();

		return outcomeOf(await run(api, request), done, {
			open: { tool: TOOL.sessionDetails, args: { ref: sessionRef } },
		});
	},
});

export const MANAGE_MUTATIONS = [
	manageNamed,
	renameSession,
	deactivateSession,
	joinGroup,
	leaveGroup,
	createGroup,
	renameGroup,
	ungroup,
	deactivateGroup,
	activateAndOpen,
	startPlain,
	removeSession,
];
