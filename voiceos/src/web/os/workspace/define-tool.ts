import {
	type ActionParam,
	type ActionSpec,
	type Args,
	CLOSE_TOOL,
	type DictateWords,
	type Entity,
	type Json,
	MAX_OBSERVED_CHARS,
	MAX_OBSERVED_LINES,
	MAX_PANE_TEXT,
	type MutationResult,
	type PaneSize,
	type ToolRef,
} from '../../../shared/os-protocol.js';
import type { ComponentType } from 'react';
import { z } from 'zod';

export type Fields = z.ZodObject;

const NO_FIELDS = z.object({});
/** The fields of a tool that has no state of its own (an overview, a chart) */
export type NoFields = typeof NO_FIELDS;

/** What `.with` takes: any subset of the tool's fields; null means "cleared", unset ones are left out. */
export type ArgsOf<F extends Fields> = { [K in keyof z.input<F>]?: z.input<F>[K] | null };

/** What a tool's component gets: its data, its fields, and `run` to fire one of its actions (same path as voice). */
export interface ToolViewProps<D, V> {
	data: D;
	fields: V;
	run: (actionId: string, args?: Args) => void;
	/**
	 * For a pane that fetches for itself: hand over the fresh data, whole. It becomes `data`, and the pane is
	 * described again (title, context, actions) so voice sees what the eye sees. Call it from an effect or a
	 * subscription, never while rendering; its identity is stable
	 */
	report: (data: D) => void;
	/** Per-field problems from the last save this pane ran, by field name; empty when there are none */
	errors: Record<string, string>;
}

/** What `describe`, `actions` and `redirect` read: the same data and fields the component gets. */
export interface ViewContext<D, V> {
	data: D;
	fields: V;
}

/** What a pane says about itself: to the eye (title, subtitle), the ear (speech) and voice (context). */
export interface Description {
	title: string;
	/** What voice reads about this pane: keep it short. Undefined values are dropped */
	context: Record<string, unknown>;
	/** How people say it; defaults to "the <title>" */
	spokenTitle?: string;
	subtitle?: string;
	/** One line for the collapsed side card; defaults to the subtitle */
	summary?: string;
	/** Said when it opens; defaults to "Here's <spoken title>." */
	speech?: string;
	entities?: Entity[];
	/**
	 * What the pane holds as plain text (a transcript, a log), newest last. Read only to answer a question about
	 * the pane ("what is it doing?"), never to choose an action. Only its last 16,000 characters are kept
	 */
	text?: string;
	/**
	 * What lately went on in the pane, newest last, so the voice can talk about it: a session's own spoken lines.
	 * Only the voice reads it, never what chooses an action. The newest 8 lines are kept, 400 characters each
	 */
	observed?: string[];
	/** While it is the big card, words never mean a root action: only what the panes offer */
	isAlone?: boolean;
}

/** The description with every default applied, as the runtime reads it. */
export type FullDescription = Required<
	Omit<Description, 'context' | 'text' | 'observed' | 'isAlone'>
> & {
	context: Json;
	text?: string;
	observed?: string[];
	isAlone?: boolean;
};

/** The newest part of a pane's text, counted as the protocol counts: by code point. */
const newestOf = (text: string): string => {
	const points = Array.from(text);

	return points.length > MAX_PANE_TEXT ? points.slice(-MAX_PANE_TEXT).join('') : text;
};

/** The lines the voice gets, each cut to what the protocol takes. */
const observedOf = (lines: string[]): string[] =>
	lines
		.map((line) => line.replace(/\s+/g, ' ').trim())
		.filter(Boolean)
		.slice(-MAX_OBSERVED_LINES)
		.map((line) =>
			line.length > MAX_OBSERVED_CHARS ? `${line.slice(0, MAX_OBSERVED_CHARS - 1)}…` : line,
		);

/** A tool with its arguments: what an action runs, a redirect opens or an undo calls. */
export interface Target extends ToolRef {}

/** `cond && action(...)` reads better than spreading an empty array: falsy entries are dropped. */
export type MaybeAction = ActionSpec | false | null | undefined;

export interface Callable<F extends Fields> {
	name: string;
	fields: F;
	/** This tool with these arguments, checked against its fields */
	with: (args: ArgsOf<F>) => Target;
	/** For arguments built at run time (a computed key): unchecked here, the runtime parses them before the tool runs */
	withAny: (args: Record<string, unknown>) => Target;
}

export interface ViewTool<F extends Fields, D, Api> extends Callable<F> {
	kind: 'view';
	size: PaneSize;
	/** Side panes in the same slot replace each other; defaults to the tool name */
	slot?: string;
	load: (ctx: { fields: z.output<F>; api: Api }) => Promise<D>;
	describe: (ctx: ViewContext<D, z.output<F>>) => FullDescription;
	actions: (ctx: ViewContext<D, z.output<F>>) => ActionSpec[];
	redirect?: (ctx: ViewContext<D, z.output<F>>) => Target | undefined;
	component: ComponentType<ToolViewProps<D, z.output<F>>>;
}

export interface MutationTool<F extends Fields, Api> extends Callable<F> {
	kind: 'mutation';
	run: (ctx: { fields: z.output<F>; api: Api }) => Promise<MutationResult>;
}

export interface MutationOptions<F extends Fields, Api> {
	name: string;
	fields: F;
	/** The tool itself is in the context, so an undo can call it back: `self.with({ id, ...previous })` */
	run: (ctx: { fields: z.output<F>; api: Api; self: Callable<F> }) => Promise<MutationResult>;
}

// biome-ignore lint/suspicious/noExplicitAny: a registry holds tools of every field and data type; the runtime parses fields before any tool sees them
type Erased = any;

/** A tool with its field and data types erased, as a registry holds it; the API type is still checked. */
export type AnyViewTool<Api> = ViewTool<Erased, Erased, Api>;
export type AnyMutationTool<Api> = MutationTool<Erased, Api>;
export type AnyTool<Api> = AnyViewTool<Api> | AnyMutationTool<Api>;

export interface ToolOptions<F extends Fields, D, Api> {
	name: string;
	/** The pane's state: filters, a record id. Leave it out for a tool with none */
	fields?: F;
	load: (ctx: { fields: z.output<F>; api: Api }) => Promise<D>;
	describe: (ctx: ViewContext<D, z.output<F>>) => Description;
	/** The tool itself is in the context, so an action can re-run it: `self.with({ ...fields, page: 2 })` */
	actions?: (ctx: ViewContext<D, z.output<F>> & { self: Callable<F> }) => MaybeAction[];
	redirect?: (ctx: ViewContext<D, z.output<F>>) => Target | undefined;
	size?: PaneSize;
	slot?: string;
	component: ComponentType<ToolViewProps<D, z.output<F>>>;
}

/** Plain data for the wire: drops undefined fields, keeps nulls ("cleared"). */
const toJson = (value: unknown): Json => JSON.parse(JSON.stringify(value ?? null)) as Json;

const callableOf = <F extends Fields>(name: string, fields: F): Callable<F> => {
	const withAny = (args: object): Target => ({ tool: name, args: toJson(args) as Args });

	return { name, fields, with: withAny, withAny };
};

const describeWithDefaults = (d: Description): FullDescription => {
	const spokenTitle = d.spokenTitle ?? `the ${d.title.toLowerCase()}`;
	const subtitle = d.subtitle ?? '';
	const observed = observedOf(d.observed ?? []);

	return {
		title: d.title,
		spokenTitle,
		subtitle,
		summary: d.summary ?? subtitle,
		speech: d.speech ?? `Here's ${spokenTitle}.`,
		context: toJson(d.context),
		entities: d.entities ?? [],
		...(d.text?.trim() ? { text: newestOf(d.text) } : {}),
		...(observed.length ? { observed } : {}),
		...(d.isAlone ? { isAlone: true } : {}),
	};
};

export const defineTool = <F extends Fields = NoFields, D = unknown, Api = unknown>(
	options: ToolOptions<F, D, Api>,
): ViewTool<F, D, Api> => {
	// Without fields, F is NoFields (its default), so the empty schema is the right type
	const { describe, actions, size = 'wide', fields = NO_FIELDS as F, ...rest } = options;
	const callable = callableOf(options.name, fields);

	return {
		...rest,
		...callable,
		kind: 'view',
		size,
		describe: (ctx) => describeWithDefaults(describe(ctx)),
		actions: (ctx) =>
			(actions?.({ ...ctx, self: callable }) ?? []).filter((a): a is ActionSpec => Boolean(a)),
	};
};

export const defineMutation = <F extends Fields, Api>(
	options: MutationOptions<F, Api>,
): MutationTool<F, Api> => {
	const callable = callableOf(options.name, options.fields);

	return { ...callable, kind: 'mutation', run: (ctx) => options.run({ ...ctx, self: callable }) };
};

// --- Actions ---

export interface ActionOptions {
	/** Values that come from what the person says; they are filled from the request (verbatim text is copied) */
	params?: Record<string, ActionParam>;
	/** Asked before it runs; `{param}` is filled from what is on screen */
	confirm?: string;
	destructive?: boolean;
	/** Shown as a chip; defaults to the server's choice */
	suggest?: boolean;
	/** Where the result opens: beside this pane, or as a new group. Left out, it replaces this pane */
	placement?: 'beside' | 'new';
	/** Words for matching only, never on a chip: "row 3", "opens the form", "e.g. disabled editors in Growth" */
	hint?: string;
	/** What asks for it, in so many words: a request that says none of these never runs it */
	said?: string[];
	// No word but a sound may come between a phrase's own.
	isSaidWhole?: boolean;
	/** Said alone, any of these runs it at once, with no model asked; `isOnly`: nothing else picks it by voice */
	exact?: { words: string[]; isOnly?: boolean };
	/** Set when one tool does different things: a request between two of them is asked about, not guessed */
	group?: string;
	/** The pane is a question as it opens: a bare yes or no right after runs this */
	reply?: 'yes' | 'no';
	/** About nothing the pane shows: a click on it holds over a reload, or on the card that came next */
	isFromAnywhere?: boolean;
}

/**
 * Something the person can do on this pane, by click or voice: `action(id, label, target, options)`.
 * The target is a tool (`userProfile`), a tool with arguments (`userProfile.with({ id })`) or `'close'`.
 */
export const action = (
	id: string,
	label: string,
	target: Target | { name: string } | 'close',
	options: ActionOptions = {},
): ActionSpec => {
	const { tool, args } =
		target === 'close'
			? { tool: CLOSE_TOOL, args: {} }
			: 'tool' in target
				? target
				: { tool: target.name, args: {} };

	return {
		id,
		label,
		...(options.hint ? { hint: options.hint } : {}),
		tool,
		placement: options.placement ?? 'replace',
		args,
		params: options.params ?? {},
		...(options.confirm ? { confirm: options.confirm } : {}),
		...(options.destructive ? { destructive: true } : {}),
		...(options.suggest === undefined ? {} : { suggest: options.suggest }),
		...(options.said ? { said: options.said } : {}),
		...(options.isSaidWhole ? { isSaidWhole: true } : {}),
		...(options.exact ? { exact: options.exact } : {}),
		...(options.group ? { group: options.group } : {}),
		...(options.reply ? { reply: options.reply } : {}),
		...(options.isFromAnywhere ? { isFromAnywhere: true } : {}),
	};
};

/** Something that works from anywhere, whatever is on screen; it opens as a new group unless told otherwise. */
export const root = (
	id: string,
	label: string,
	target: Target | { name: string },
	options: ActionOptions = {},
): ActionSpec => action(id, label, target, { placement: 'new', ...options });

export const param = {
	entity: (description?: string): ActionParam => ({
		type: 'entity',
		...(description ? { description } : {}),
	}),
	/**
	 * `verbatim`: the person's own words, copied as said or typed, never reworded (a message, a prompt).
	 * `dictate`: verbatim text said over several sentences. Its start word (or a click on the action) opens
	 * the field, everything said goes into it, and its send word runs the action. `true` takes the default
	 * words; `{ start, send, cancel }` names the app's own (`{ start: 'input', send: 'send' }`), any left out
	 * default to `input`, `send` and `cancel`.
	 * `direct`: verbatim text that speech goes to when it is no other request, sent as the sentence ends.
	 * `question`: asked when a request leaves it out; the next words are its value
	 * `names`: a short name for the words of that other param, written by a model once they are there
	 */
	text: (
		description?: string,
		{
			verbatim,
			dictate,
			direct,
			question,
			names,
		}: {
			verbatim?: boolean;
			dictate?: boolean | DictateWords;
			direct?: boolean;
			question?: string;
			names?: string;
		} = {},
	): ActionParam => ({
		type: 'text',
		...(description ? { description } : {}),
		...(verbatim || dictate || direct ? { verbatim: true } : {}),
		...(dictate ? { dictate } : {}),
		...(direct ? { direct } : {}),
		...(question ? { question } : {}),
		...(names ? { names } : {}),
	}),
	number: (
		description?: string,
		{ min, max }: { min?: number; max?: number } = {},
	): ActionParam => ({
		type: 'number',
		...(description ? { description } : {}),
		...(min === undefined ? {} : { min }),
		...(max === undefined ? {} : { max }),
	}),
	/** `clearable`: "any" is an answer, and clears it */
	oneOf: (
		options: readonly string[],
		{ clearable = false, description }: { clearable?: boolean; description?: string } = {},
	): ActionParam => ({
		type: 'enum',
		options: [...options],
		...(clearable ? { clearable } : {}),
		...(description ? { description } : {}),
	}),
};
