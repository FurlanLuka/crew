import { z } from 'zod';
import {
	MAX_TEXT_CHARS,
	MODEL_ID_PATTERN,
	SESSION_MODES,
	type ClientMessage,
} from '../shared/protocol.js';
import {
	MAX_ANSWER_CHARS,
	MAX_PLAN_MESSAGE_CHARS,
	refSchema,
	textSchema,
} from '../shared/fields.js';

export const MAX_CLIENT_LOG_CAT = 40;
export const MAX_CLIENT_LOG_MSG = 300;

const actionSchema = z.discriminatedUnion('type', [
	z.object({
		type: z.literal('send'),
		ref: refSchema,
		text: textSchema,
	}),
	z.object({ type: z.literal('cancel_queued'), ref: refSchema, queuedId: z.string() }),
	z.object({ type: z.literal('promote_queued'), ref: refSchema, queuedId: z.string() }),
	// An id is a 16-hex hash, a slash and up to 120 characters, each up to two UTF-16 units.
	z.object({ type: z.literal('attachment_removed'), ref: refSchema, id: z.string().max(300) }),
	z.object({
		type: z.literal('reload_session'),
		ref: refSchema,
		kind: z.enum(['plugins', 'skills']),
		force: z.literal(true).optional(),
	}),
	z.object({
		type: z.literal('set_model'),
		ref: refSchema,
		model: z.string().regex(MODEL_ID_PATTERN),
	}),
	// The page sends the server's names, never Claude Code's: bypassPermissions is not a mode here.
	z.object({
		type: z.literal('set_mode'),
		ref: refSchema,
		mode: z.enum(SESSION_MODES),
		by: z.literal('page'),
	}),
	z.object({
		type: z.literal('answer_permission'),
		askId: z.string(),
		decision: z.enum(['allow', 'always', 'deny']),
		message: z.string().max(MAX_ANSWER_CHARS).optional(),
	}),
	z.object({
		type: z.literal('answer_question'),
		askId: z.string(),
		answers: z.record(z.string(), z.string().max(MAX_ANSWER_CHARS)),
	}),
	z.object({ type: z.literal('decline_question'), askId: z.string() }),
	z.object({
		type: z.literal('answer_plan'),
		askId: z.string(),
		isApproved: z.boolean(),
		message: z.string().max(MAX_PLAN_MESSAGE_CHARS).optional(),
	}),
	z.object({ type: z.literal('answer_command'), askId: z.string(), isApproved: z.boolean() }),
	z.object({
		type: z.literal('answer_redirect'),
		askId: z.string(),
		isApproved: z.boolean(),
		message: z.string().max(MAX_PLAN_MESSAGE_CHARS).optional(),
	}),
	z.object({ type: z.literal('answer_peer'), askId: z.string(), isApproved: z.boolean() }),
	z.object({ type: z.literal('activate'), ref: refSchema }),
	z.object({ type: z.literal('interrupt'), ref: refSchema }),
	z.object({ type: z.literal('set_onboarded'), onboarded: z.boolean() }),
	// As long as anything the box sends: a note the page called saved must not be refused here.
	z.object({
		type: z.literal('save_debug_note'),
		text: z.string().trim().min(1).max(MAX_TEXT_CHARS),
	}),
]);

const clientMessageSchema = z.discriminatedUnion('type', [
	z.object({ type: z.literal('action'), action: actionSchema }),
	// Capped rather than refused: a long message is still worth its first words in the log.
	z.object({
		type: z.literal('client_log'),
		level: z.enum(['debug', 'info', 'warn', 'error']),
		cat: z.string().transform((value) => value.slice(0, MAX_CLIENT_LOG_CAT)),
		msg: z.string().transform((value) => value.slice(0, MAX_CLIENT_LOG_MSG)),
		fields: z.record(z.string(), z.unknown()).optional(),
	}),
]) satisfies z.ZodType<ClientMessage>;

export type ParseResult = { ok: true; message: ClientMessage } | { ok: false; error: string };

interface ParsedJson {
	value: unknown;
}

const parseJson = (raw: string): ParsedJson | null => {
	try {
		return { value: JSON.parse(raw) };
	} catch {
		// Not JSON: the caller reports it to the client.
		return null;
	}
};

export const parseClientMessage = (raw: string): ParseResult => {
	const parsedJson = parseJson(raw);

	if (!parsedJson) {
		return { ok: false, error: 'invalid JSON' };
	}

	const result = clientMessageSchema.safeParse(parsedJson.value);

	if (!result.success) {
		return { ok: false, error: result.error.issues[0]?.message ?? 'invalid message' };
	}

	return { ok: true, message: result.data as ClientMessage };
};
