// The changes to sessions, as mutations: a click and the same words take one path.
import type { MutationResult } from '../../../shared/os-protocol.js';
import { z } from 'zod';
import { readMachine, toLocalRef } from '../../../shared/machine-ref.js';
import { activateRequest, type ApiRequest, describeRefusal, sessionPath } from '../adapt.js';
import { MANAGE_VERBS } from '../manage.js';
import { beginStart, holdPlain, isMakingPlain, releasePlain } from '../started.js';
import { isOk, readCrewLine, runCrew } from '../../crew/api.js';
import { defineMutation } from './kit.js';
import { isClicked, outcomeOf, run } from './mutations.js';
import { TOOL } from '../../../shared/os-tools.js';

const ref = z.string().min(1);
const session = { ref, label: z.string() };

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

export const colorSession = defineMutation({
	name: 'color-session',
	// An empty color clears it. A click only: said aloud it is refused, with where to click.
	fields: z.object({ ...session, color: z.string(), shown: z.string().optional() }),
	run: async ({ fields, api }) => {
		if (!isClicked(fields.shown)) {
			return { status: 'conflict', speech: 'Pick a color with the Color button.' };
		}

		return outcomeOf(
			await run(api, {
				method: 'POST',
				path: `${sessionPath(fields.ref)}/color`,
				body: { color: fields.color || null },
			}),
			fields.color ? `Colored ${fields.label}.` : `${fields.label} has no color.`,
			// Saved as its menu is left, often by a press on another button of the card.
			{ keepsScreen: true },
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
	}),
	run: async ({ fields, api }) => {
		const { verb, ref: sessionRef, label, to } = fields;
		const [request, done] = ((): [ApiRequest, string] => {
			switch (verb) {
				case 'activate':
					return [activateRequest(sessionRef), `Activated ${label}.`];
				case 'deactivate':
					return [deactivateRequest(sessionRef), `Deactivated ${label}. The conversation is kept.`];
				case 'rename':
					return [renameRequest(sessionRef, to), `Renamed ${label} to ${to}.`];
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
	colorSession,
	deactivateSession,
	activateAndOpen,
	startPlain,
	removeSession,
];
