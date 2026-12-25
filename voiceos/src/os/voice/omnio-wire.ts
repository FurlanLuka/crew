// What crosses the Omnio socket: the frames the relay reads, and what it answers.
import { z } from 'zod';
import type { PaneText, Screen } from '../rules/view.js';
import { safeJson } from '../../shared/safe-json.js';
import { type Outcome, toOmnioResult } from '../session/outcome.js';

/** Omnio's app state is capped at 4 KB; a little room is left for the envelope */
export const STATE_LIMIT = 3900;
/** The screen inside a tool result, which also carries the outcome */
export const TOOL_SCREEN_LIMIT = 2500;
/** Lists in a pane's context keep this many items once the screen is too long */
const TRIMMED_LIST = 4;
/** What lately went on in a pane keeps this many lines then, the newest */
const TRIMMED_OBSERVED = 2;
const TITLE_CHARS = 60;

const text = z.string().catch('');
const index = z.number().catch(0);

/** What Omnio sends that the relay acts on. Missing or odd fields read as empty, never drop the frame. */
export const omnioMessageSchema = z.discriminatedUnion('type', [
	z.looseObject({ type: z.literal('user_hearing'), final: text, nonfinal: text }),
	z.looseObject({ type: z.literal('user_message'), text }),
	z.looseObject({ type: z.literal('tool_call'), call_id: text, arguments: z.unknown() }),
	z.looseObject({ type: z.literal('message_audio'), message_index: index, audio: text }),
	z.looseObject({ type: z.literal('message_text_end'), text }),
	z.looseObject({ type: z.literal('message_end'), message_index: index }),
	z.looseObject({ type: z.literal('message_cancel'), message_index: index }),
	z.looseObject({ type: z.literal('error'), message: text, error: text }),
]);
export type OmnioMessage = z.infer<typeof omnioMessageSchema>;

export type OmnioFrame =
	| { kind: 'message'; message: OmnioMessage }
	/** Valid JSON with a type the relay has no use for (Omnio adds events over time) */
	| { kind: 'other'; type: string; reason?: string }
	| { kind: 'unreadable' };

/** Omnio renamed its events, one release at a time: both spellings read as the older one. */
const RENAMED: Record<string, OmnioMessage['type']> = {
	user_input: 'user_message',
	agent_output_audio: 'message_audio',
	agent_output_text_end: 'message_text_end',
	agent_output_end: 'message_end',
	agent_output_cancel: 'message_cancel',
};
const INDEXED: ReadonlySet<string> = new Set(['message_audio', 'message_end', 'message_cancel']);

const normalised = ({ type: spelled, ...frame }: Record<string, unknown> & { type: string }) => {
	const type = RENAMED[spelled] ?? spelled;
	const { output_index, typed, ...rest } = frame;

	if (INDEXED.has(type)) {
		return { type, ...rest, message_index: rest.message_index ?? output_index };
	}

	if (type === 'user_message' || type === 'message_text_end') {
		return { type, ...rest };
	}

	return { type, ...frame };
};

const typedSchema = z.looseObject({ type: z.string() });

export const omnioFrameOf = (data: string): OmnioFrame => {
	const typed = typedSchema.safeParse(safeJson(data));

	if (!typed.success) {
		return { kind: 'unreadable' };
	}

	const message = omnioMessageSchema.safeParse(normalised(typed.data));

	return message.success
		? { kind: 'message', message: message.data }
		: {
				kind: 'other',
				type: typed.data.type,
				...(typeof typed.data.reason === 'string' ? { reason: typed.data.reason } : {}),
			};
};

/** The request text of a `workspace` tool call; Omnio sends the arguments as an object or a JSON string. */
export const requestOf = (args: unknown): string => {
	const value = typeof args === 'string' ? safeJson(args) : args;

	return value &&
		typeof value === 'object' &&
		'request' in value &&
		typeof value.request === 'string'
		? value.request
		: '';
};

const trimLists = (value: unknown): unknown =>
	JSON.parse(JSON.stringify(value), (_key, item: unknown) =>
		Array.isArray(item) && item.length > TRIMMED_LIST
			? [...item.slice(0, TRIMMED_LIST), '…']
			: item,
	);

const short = (title: string): string =>
	title.length > TITLE_CHARS ? `${title.slice(0, TITLE_CHARS - 1)}…` : title;

const withNewestObserved = (screen: Screen): Screen => ({
	...screen,
	centre: screen.centre.map((pane) =>
		pane.observed ? { ...pane, observed: pane.observed.slice(-TRIMMED_OBSERVED) } : pane,
	),
});

/**
 * The screen as JSON under `limit` characters, always valid JSON. Tries, in order: all of it; only the newest
 * observed lines; long lists trimmed too; only pane titles (which pane is active, the orbit, the waiting
 * confirmation); shortened titles without the orbit; and finally just a marker that it was too long.
 */
export const compactScreen = (screen: Screen, limit = STATE_LIMIT): string => {
	const recent = withNewestObserved(screen);
	const titles = {
		truncated: true,
		centre: screen.centre.map(({ pane, active, stale }) => ({
			pane,
			active,
			...(stale ? { stale } : {}),
		})),
		orbit: screen.orbit,
		pendingConfirmation: screen.pendingConfirmation,
	};
	const ladder: unknown[] = [
		screen,
		recent,
		trimLists(recent),
		titles,
		{
			truncated: true,
			centre: titles.centre.map((p) => ({ ...p, pane: short(p.pane) })),
			pendingConfirmation: screen.pendingConfirmation && short(screen.pendingConfirmation),
		},
	];

	for (const shape of ladder) {
		const json = JSON.stringify(shape);

		if (json.length <= limit) {
			return json;
		}
	}

	return JSON.stringify({ truncated: true });
};

/**
 * The `workspace` tool result Omnio gets: the outcome in the shape its instructions describe, and what is on
 * screen now. Without a screen (it could not be read) the outcome goes alone, so a failure still gets an
 * answer. `texts` go with an answer about the screen.
 */
export const toToolResult = (
	outcome: Outcome,
	screen: Screen | null,
	texts: PaneText[] = [],
): string =>
	JSON.stringify({
		...toOmnioResult(outcome),
		...(screen ? { screen: JSON.parse(compactScreen(screen, TOOL_SCREEN_LIMIT)) } : {}),
		...(texts.length ? { pane_text: texts } : {}),
	});

/**
 * The workspace acted before Omnio's turn ended: a user event, so Omnio treats the request as done and
 * answers with its speech instead of calling the tool.
 */
export const workspaceDoneEvent = (request: string, speech: string) => ({
	type: 'event',
	source: 'user',
	content: JSON.stringify({ event: 'workspace_done', request, speech }),
});
