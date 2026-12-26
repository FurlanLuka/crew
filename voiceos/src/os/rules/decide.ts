import { type Candidate, confirmTextOf, sayable } from './candidates.js';
import {
	type ActionParam,
	type ActionSpec,
	type Args,
	isVerbatim,
	OPEN_BY_NAME,
	type ToolKind,
	type TurnSource,
	unboundVerbatimOf,
} from '../../shared/os-protocol.js';
import type { Pending, WorkspaceState } from './state.js';
import { centreOf, findPane, stillOffers } from './workspace-rules.js';

export interface ChoiceAnswer {
	choice: string;
	confidence: number;
	probabilities: Record<string, number>;
}

/** Extra options added to every enum question: clear the field, or the request doesn't say. */
export const ANY = 'any';
export const NOT_MENTIONED = 'not_mentioned';
export const NO_ENTITY = 'none';

export type AskReason = 'AMBIGUOUS_ACTION' | 'AMBIGUOUS_ENTITY' | 'MISSING_VALUE';

export type Decision =
	| {
			status: 'chosen';
			candidate: Candidate;
			/** Pre-bound args plus what Jev resolved */
			args: Args;
			/** Params Haiku must fill from the request */
			fill: Record<string, ActionParam>;
			/** Verbatim text params: set to the person's own words, never written by a model */
			copy: string[];
			merged: boolean;
	  }
	| {
			status: 'ask';
			question: string;
			reason: AskReason;
			options: string[];
			/** The action that was picked and now needs a value, when it got that far */
			candidate?: Extract<Candidate, { kind: 'action' }>;
			/** The one real option of the question, when the other was "something else": a yes means this */
			offer?: Candidate;
	  };

interface DecideParams {
	action: ChoiceAnswer;
	entity: ChoiceAnswer | undefined;
	enums: Record<string, ChoiceAnswer>;
	candidates: Candidate[];
	confMin: number;
}

/** What a candidate does, for merging near-ties: its explicit group, else an action's tool. */
const groupOf = (c: Candidate): string | null =>
	c.group ?? (c.kind === 'action' ? (c.action.group ?? c.action.tool) : null);

export const sharesGroup = (a: Candidate, b: Candidate): boolean =>
	groupOf(a) !== null && groupOf(a) === groupOf(b);

/** `b` opens the card `a` goes back to: named outright, or by an action that opens any card by its name. */
const isReachedBy = (a: Candidate, b: Candidate): boolean =>
	(b.reaches !== undefined && b.reaches === groupOf(a)) ||
	(a.kind === 'focus' && groupOf(b) === OPEN_BY_NAME);

/** Either way the same thing happens: one of them runs, and nobody is asked. */
export const isOneRequest = (a: Candidate, b: Candidate): boolean =>
	sharesGroup(a, b) || isReachedBy(a, b) || isReachedBy(b, a);

/** The candidates an answer weighed, the likeliest first. */
export const rankedOf = (action: ChoiceAnswer, candidates: Candidate[]): Candidate[] => {
	const byKey = new Map(candidates.map((c) => [c.key, c]));
	const ranked = Object.entries(action.probabilities)
		.sort(([, a], [, b]) => b - a)
		.flatMap(([key]) => byKey.get(key) ?? []);
	const chosen = byKey.get(action.choice);

	return ranked.length || !chosen ? ranked : [chosen];
};

/** The spoken head of a label: no pane prefix, no "(hint)", nothing after a colon. */
export const shortLabel = (c: Candidate): string => {
	if (c.kind === 'meta') {
		return 'something else';
	}

	const withoutPane = c.label.split('] ').at(-1) ?? c.label;

	return (withoutPane.split(' (')[0] ?? withoutPane).split(': ')[0] ?? withoutPane;
};

/** Picks the candidate, or asks: low confidence asks unless the top two are the same tool or both meta. */
export const decide = ({ action, entity, enums, candidates, confMin }: DecideParams): Decision => {
	const byKey = new Map(candidates.map((c) => [c.key, c]));
	const [top, second] = rankedOf(action, candidates);

	if (!top) {
		return {
			status: 'ask',
			question: 'Sorry, what would you like to do?',
			reason: 'AMBIGUOUS_ACTION',
			options: [],
		};
	}

	let chosen = top;
	let merged = false;

	if (action.confidence < confMin && second) {
		const sameGroup = isOneRequest(top, second);
		const bothMeta = top.kind === 'meta' && second.kind === 'meta';

		if (sameGroup) {
			merged = true;
			// The name said settles which card it is; the one in orbit may be another
			chosen = top.kind === 'focus' && groupOf(second) === OPEN_BY_NAME ? second : top;
		} else if (bothMeta) {
			merged = true;
			chosen =
				top.key === 'unsupported' || second.key === 'unsupported'
					? (byKey.get('unsupported') ?? top)
					: top;
		} else if (top.kind === 'meta' || second.kind === 'meta') {
			// One real option against "something else" is a yes-or-no question, so a plain "yes" can answer it
			const offer = top.kind === 'meta' ? second : top;

			return {
				status: 'ask',
				question: `Did you mean: ${shortLabel(offer)}?`,
				reason: 'AMBIGUOUS_ACTION',
				options: [shortLabel(offer)],
				offer,
			};
		} else {
			const options = [shortLabel(top), shortLabel(second)];

			return {
				status: 'ask',
				question: `Did you mean: ${options[0]}, or ${options[1]}?`,
				reason: 'AMBIGUOUS_ACTION',
				options,
			};
		}
	}

	if (chosen.kind !== 'action') {
		return { status: 'chosen', candidate: chosen, args: {}, fill: {}, copy: [], merged };
	}

	return resolveParams({ candidate: chosen, entity, enums, confMin, merged });
};

interface ResolveParams {
	candidate: Extract<Candidate, { kind: 'action' }>;
	entity: ChoiceAnswer | undefined;
	enums: Record<string, ChoiceAnswer>;
	confMin: number;
	merged: boolean;
}

const resolveParams = ({ candidate, entity, enums, confMin, merged }: ResolveParams): Decision => {
	const { action } = candidate;
	const args: Args = { ...action.args };
	const params = Object.entries(action.params);
	// Verbatim text is copied, not read: on its own it sends nothing to Haiku, so enums beside it stay Jev's
	const needsText = params.some(
		([, p]) => (p.type === 'text' && !isVerbatim(p) && !p.names) || p.type === 'number',
	);
	const fill: Record<string, ActionParam> = {};
	const copy = unboundVerbatimOf(action);

	for (const [name, param] of params) {
		if (param.type === 'entity') {
			if (!entity || entity.choice === NO_ENTITY || entity.confidence < confMin) {
				return {
					status: 'ask',
					question: 'Which one do you mean?',
					reason: 'AMBIGUOUS_ENTITY',
					options: [],
					candidate,
				};
			}

			args[name] = entity.choice;
			continue;
		}

		// Copied when unset; one already set is left exactly as it is
		if (isVerbatim(param)) {
			continue;
		}

		// Written from the param it names, once that one is settled
		if (param.type === 'text' && param.names) {
			continue;
		}

		// With free text in play Haiku reads the whole request, enums included: "Hugo, editor on Growth"
		if (needsText) {
			fill[name] = param;
			continue;
		}

		if (param.type !== 'enum') {
			continue;
		}

		const answer = enums[name];
		// Enum questions merge options across candidates: a value this action can't take was not meant for it
		const offList =
			answer !== undefined && answer.choice !== ANY && !param.options.includes(answer.choice);

		if (!answer || offList || answer.choice === NOT_MENTIONED || answer.confidence < confMin) {
			if (!param.clearable && args[name] === undefined) {
				return {
					status: 'ask',
					question: `Which ${name}: ${param.options.join(', ')}?`,
					reason: 'MISSING_VALUE',
					options: param.options,
					candidate,
				};
			}

			continue;
		}

		if (answer.choice === ANY) {
			if (param.clearable) {
				args[name] = null;
			} else if (args[name] === undefined) {
				// "Any role" can't fill a role the action needs
				return {
					status: 'ask',
					question: `Which ${name}: ${param.options.join(', ')}?`,
					reason: 'MISSING_VALUE',
					options: param.options,
					candidate,
				};
			}

			continue;
		}

		args[name] = answer.choice;
	}

	return {
		status: 'chosen',
		candidate,
		args: resetPageOnChange(action.args, args),
		fill,
		copy,
		merged,
	};
};

/**
 * A changed filter starts at page 1: page 3 of the admins is not page 3 of the disabled admins. Only a page
 * number is paging: a `page` that names something is left as it is.
 */
export const resetPageOnChange = (before: Args, after: Args): Args => {
	if (typeof after.page !== 'number') {
		return after;
	}

	const changed = Object.keys(after).some((k) => k !== 'page' && before[k] !== after[k]);

	return changed ? { ...after, page: 1 } : after;
};

const fits = (param: ActionParam, value: Args[string]): boolean => {
	if (value === null) {
		return param.type === 'enum' ? Boolean(param.clearable) : true;
	}

	switch (param.type) {
		case 'enum':
			return typeof value === 'string' && param.options.includes(value);
		case 'number':
			return (
				typeof value === 'number' &&
				(param.min === undefined || value >= param.min) &&
				(param.max === undefined || value <= param.max)
			);
		case 'text':
		case 'entity':
			return typeof value === 'string';
	}
};

/** A request in the person's own words: heard or typed, not a model's wording and not a click's label */
export const isOwnWords = (source: TurnSource): boolean =>
	source === 'transcript' || source === 'typed';

export type OwnWords = { status: 'ask' } | { status: 'copied'; args: Args };

interface CopyOwnWordsParams {
	/** The verbatim params to set, from the decision */
	copy: string[];
	params: Record<string, ActionParam>;
	source: TurnSource;
	/** The request as heard or typed */
	text: string;
}

/**
 * Verbatim params take the request itself, whole and trimmed. Only the person's own words count: the voice
 * model's wording of a request, or a click said as its label, is asked about instead of copied. `pieceOf`
 * then narrows it to the part that is the text.
 */
export const copyOwnWords = ({ copy, params, source, text }: CopyOwnWordsParams): OwnWords => {
	const words = text.trim();

	// Nothing to copy is asked about too: the action never runs with its words silently missing
	if (!isOwnWords(source) || !words) {
		return { status: 'ask' };
	}

	return {
		status: 'copied',
		args: acceptedArgs(params, Object.fromEntries(copy.map((name) => [name, words]))),
	};
};

const QUOTES_AROUND = /^[\s"'“”‘’]+|[\s"'“”‘’]+$/g;
const END_MARKS = /[\s.!?,:;]+$/;

/**
 * The part of the request that is the text itself ("add a note that she should be promoted" → "she should be
 * promoted"), as a model pointed it out. It is taken only when it is found in the request, and it is cut from
 * the request, never from the model's answer: every character stays the person's own. A full stop the model
 * added is not held against it. Anything else (not a string, empty, not in the request) gives the whole request.
 */
export const pieceOf = (whole: string, piece: unknown): string => {
	const words = whole.trim();
	const pointed = typeof piece === 'string' ? piece.replace(QUOTES_AROUND, '') : '';
	const lower = words.toLowerCase();

	for (const wanted of [pointed, pointed.replace(END_MARKS, '')]) {
		const at = wanted ? lower.indexOf(wanted.toLowerCase()) : -1;

		if (at !== -1) {
			return words.slice(at, at + wanted.length);
		}
	}

	return words;
};

/** Args a click may set: only the action's own declared params, each with a value that fits it. */
export const acceptedArgs = (params: Record<string, ActionParam>, args: Args): Args =>
	Object.fromEntries(
		Object.entries(args).filter(([k, v]) => {
			const param = Object.hasOwn(params, k) ? params[k] : undefined;

			return param !== undefined && fits(param, v);
		}),
	);

interface PlanExecuteParams {
	state: WorkspaceState;
	action: ActionSpec;
	/** The pane the action was offered on; null for a root action */
	paneId: string | null;
	resultId: string | null;
	args: Args;
	/** The person already said yes to exactly this */
	confirmed: boolean;
	source: TurnSource;
	/** What the action's tool is in this manifest; null when the browser doesn't have it */
	kind: ToolKind | null;
}

export type ExecutePlan =
	/** The pane it was offered on has changed since: nothing runs */
	| { kind: 'stale' }
	/** Waits for a yes; `action` carries the question as the screen shows it */
	| { kind: 'ask'; ask: string; action: ActionSpec }
	/** Runs now; any other confirmation still waiting is dropped, and said so */
	| { kind: 'run'; dropped: Pending | null };

/**
 * The question to ask before running it, or null to run it now. An action with `confirm` always asks; a write the
 * voice model asked for in its own words asks too, because nothing the person said picked it.
 */
export const questionFor = ({
	action,
	source,
	kind,
}: Pick<PlanExecuteParams, 'action' | 'source' | 'kind'>): string | null => {
	if (action.confirm) {
		return action.confirm;
	}

	return source === 'model_request' && kind === 'mutation' ? `${sayable(action.label)}?` : null;
};

/** What executing an action means right now: refuse it as stale, ask first, or run it. */
export const planExecute = ({
	state,
	action,
	paneId,
	resultId,
	args,
	confirmed,
	source,
	kind,
}: PlanExecuteParams): ExecutePlan => {
	const pane = paneId ? findPane(state, paneId) : undefined;

	// Reloaded since, or its own report no longer offers this: what was picked is not what is on screen
	if (paneId && (pane?.resultId !== resultId || !stillOffers(pane, action))) {
		return { kind: 'stale' };
	}

	const question = confirmed ? null : questionFor({ action, source, kind });

	if (question) {
		// "Disable {id}?" names the person Jev picked, as the screen labels them
		const entities = centreOf(state).flatMap((p) => p.result.entities);
		const ask = confirmTextOf(question, args, entities);

		return { kind: 'ask', ask, action: { ...action, confirm: ask } };
	}

	return { kind: 'run', dropped: confirmed ? null : state.pending };
};
