// Jev picks: one call per turn answers which action, which record and which values a request means.
import { z } from 'zod';
import type { Json } from '../../shared/os-protocol.js';
import type { Candidate } from '../rules/candidates.js';
import { ANY, type ChoiceAnswer, NO_ENTITY, NOT_MENTIONED } from '../rules/decide.js';
import type { WorkspaceState } from '../rules/state.js';
import { centreOf } from '../rules/workspace-rules.js';
import { isKeyRefusal, ProviderKeyError } from './provider-key.js';

const JEV_URL = 'https://api.typesafe.ai/v1/systemone';
const JEV_TIMEOUT_MS = 8_000;

export interface JevQuestion {
	type: 'choice';
	instructions: string;
	criteria: Record<string, string | null>;
}

export type JevAnswers = Record<string, ChoiceAnswer>;

export interface JevClient {
	ask: (state: string, questions: Record<string, JevQuestion>) => Promise<JevAnswers>;
}

export const jevAnswersSchema = z.object({
	answers: z.record(
		z.string(),
		z.object({
			choice: z.string(),
			confidence: z.number(),
			probabilities: z.record(z.string(), z.number()),
		}),
	),
});

export class JevError extends Error {
	constructor(readonly status: number) {
		super(`Jev answered ${status}`);
	}
}

export const jevBodyOf = (state: string, questions: Record<string, JevQuestion>): string =>
	JSON.stringify({ model: 'jev-latest', state, questions });

interface CreateJevParams {
	// Read per call: a key saved while crew runs works without a restart.
	readKey: () => string | null;
	fetchFn?: typeof fetch;
}

export const createJev = ({ readKey, fetchFn = fetch }: CreateJevParams): JevClient => ({
	ask: async (state, questions) => {
		const key = readKey();

		if (!key) {
			throw new ProviderKeyError('Jev', 'missing');
		}

		const response = await fetchFn(JEV_URL, {
			method: 'POST',
			headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
			body: jevBodyOf(state, questions),
			signal: AbortSignal.timeout(JEV_TIMEOUT_MS),
		});

		if (isKeyRefusal(response.status)) {
			throw new ProviderKeyError('Jev', 'refused');
		}

		if (!response.ok) {
			throw new JevError(response.status);
		}

		return jevAnswersSchema.parse(await response.json()).answers;
	},
});

interface JevRequestParams {
	text: string;
	history: string[];
	screen: Json;
	state: WorkspaceState;
	candidates: Candidate[];
	/** The question the workspace asked in reply to the last request, when the latest one may be its answer */
	asked?: string | null;
}

/**
 * One Jev call per turn: which candidate, which entity on screen, and a value for every enum any candidate
 * takes. Entities come only from the centre panes, so Jev never sees a 2,000-name list.
 */
export const jevRequestOf = ({
	text,
	history,
	screen,
	state,
	candidates,
	asked = null,
}: JevRequestParams): { state: string; questions: Record<string, JevQuestion> } => {
	const entities = Object.fromEntries(
		centreOf(state).flatMap((p) => p.result.entities.map((e) => [e.id, e.label])),
	);
	const enumOptions = new Map<string, Set<string>>();

	for (const c of candidates) {
		if (c.kind !== 'action') {
			continue;
		}

		for (const [name, param] of Object.entries(c.action.params)) {
			if (param.type === 'enum') {
				const set = enumOptions.get(name) ?? new Set<string>();

				for (const option of param.options) {
					set.add(option);
				}

				enumOptions.set(name, set);
			}
		}
	}

	const questions: Record<string, JevQuestion> = {
		action: {
			type: 'choice',
			instructions:
				"Which option does the latest request ask for? Use earlier requests and the screen to resolve 'this', 'her', 'instead', 'the second one'.",
			criteria: Object.fromEntries(candidates.map((c) => [c.key, c.label])),
		},
		entity: {
			type: 'choice',
			instructions:
				"Which record on screen is named or pointed to in the latest request? A first name alone is enough; 'this/her/him' means the profile open on screen.",
			criteria: { ...entities, [NO_ENTITY]: 'No specific record' },
		},
	};

	for (const [name, options] of enumOptions) {
		questions[name] = {
			type: 'choice',
			instructions: `Which ${name} does the latest request ask for?`,
			criteria: {
				...Object.fromEntries([...options].map((o) => [o, null])),
				[ANY]: `All / any ${name}, or clear the ${name} filter`,
				[NOT_MENTIONED]: `The request doesn't mention a ${name}`,
			},
		};
	}

	const earlier = history.map((h) => `- ${h}`).join('\n') || '(none)';

	return {
		state: [
			`Earlier requests:\n${earlier}`,
			`Screen now: ${JSON.stringify(screen)}`,
			...(asked
				? [`The workspace just asked: ${asked} (the latest request may be the answer)`]
				: []),
			`Latest request (decide for this one): ${text}`,
		].join('\n\n'),
		questions,
	};
};
