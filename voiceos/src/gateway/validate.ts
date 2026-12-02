import { z } from 'zod';
import {
	GROUP_COLORS,
	MAX_TEXT_CHARS,
	MODEL_ID_PATTERN,
	SESSION_MODES,
	type ClientMessage,
} from '../shared/protocol.js';
import { isValidHost } from '../shared/machines.js';
import { GROUP_ID_PATTERN, MAX_GROUP_NAME_LENGTH } from '../shared/groups.js';
import { TASK_STATUSES } from '../shared/tasks.js';

export const MAX_CLIENT_LOG_CAT = 40;
export const MAX_CLIENT_LOG_MSG = 300;

const sampleRateSchema = z.number().int().min(8000).max(192000);
const refSchema = z.string().min(1).max(200);
const machineIdSchema = z.string().regex(/^[a-z0-9-]{1,64}$/);
const groupIdSchema = z.string().regex(GROUP_ID_PATTERN);
const isOneLine = (value: string): boolean => !/[\0\n\r]/.test(value);
// A title or a tool's name is one line crew takes as an argument: never a flag.
const taskTitleSchema = z
	.string()
	.trim()
	.min(1)
	.max(200)
	.refine((value) => isOneLine(value) && !value.startsWith('-'), 'one line, not a flag');
const taskBodySchema = z.string().min(1).max(MAX_TEXT_CHARS);
const toolIdSchema = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);
const viewSchema = z.discriminatedUnion('kind', [
	z.object({ kind: z.literal('active') }),
	z.object({ kind: z.literal('session'), ref: refSchema, from: z.literal('active').optional() }),
	z.object({ kind: z.literal('activate'), machine: machineIdSchema.optional() }),
	z.object({ kind: z.literal('settings') }),
]);

const actionSchema = z.discriminatedUnion('type', [
	z.object({
		type: z.literal('send'),
		ref: refSchema,
		text: z.string().min(1).max(MAX_TEXT_CHARS),
	}),
	z.object({ type: z.literal('cancel_queued'), ref: refSchema, queuedId: z.string() }),
	z.object({
		type: z.literal('promote_queued'),
		ref: refSchema,
		queuedId: z.string(),
		answersOffer: z.literal(true).optional(),
	}),
	z.object({
		type: z.literal('promote_all_queued'),
		ref: refSchema,
		answersOffer: z.literal(true).optional(),
	}),
	z.object({ type: z.literal('take_back'), ref: refSchema, id: z.string() }),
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
	// The page sends Voice OS's names, never Claude Code's: bypassPermissions is not a mode here.
	z.object({
		type: z.literal('set_mode'),
		ref: refSchema,
		mode: z.enum(SESSION_MODES),
		by: z.enum(['page', 'voice']),
	}),
	z.object({ type: z.literal('held_line_heard'), ref: refSchema, id: z.string() }),
	z.object({
		type: z.literal('answer_permission'),
		askId: z.string(),
		decision: z.enum(['allow', 'always', 'deny']),
		message: z.string().max(2000).optional(),
	}),
	z.object({
		type: z.literal('answer_question'),
		askId: z.string(),
		answers: z.record(z.string(), z.string().max(2000)),
	}),
	z.object({ type: z.literal('decline_question'), askId: z.string() }),
	z.object({
		type: z.literal('answer_plan'),
		askId: z.string(),
		isApproved: z.boolean(),
		message: z.string().max(4000).optional(),
	}),
	z.object({ type: z.literal('answer_command'), askId: z.string(), isApproved: z.boolean() }),
	z.object({
		type: z.literal('answer_redirect'),
		askId: z.string(),
		isApproved: z.boolean(),
		message: z.string().max(4000).optional(),
	}),
	z.object({ type: z.literal('answer_peer'), askId: z.string(), isApproved: z.boolean() }),
	z.object({ type: z.literal('switch_view'), view: viewSchema }),
	// From the page: silent, so no announce. open: Set up's "Open Voice OS" shows it too.
	z.object({ type: z.literal('activate'), ref: refSchema, open: z.literal(true).optional() }),
	z.object({ type: z.literal('deactivate'), ref: refSchema }),
	z.object({ type: z.literal('move_active'), ref: refSchema, before: refSchema.nullable() }),
	z.object({
		type: z.literal('create_group'),
		refs: z.tuple([refSchema, refSchema]),
		name: z.string().min(1).max(MAX_GROUP_NAME_LENGTH),
		color: z.enum(GROUP_COLORS),
	}),
	z.object({ type: z.literal('join_group'), id: groupIdSchema, ref: refSchema }),
	z.object({ type: z.literal('leave_group'), ref: refSchema }),
	z.object({
		type: z.literal('update_group'),
		id: groupIdSchema,
		name: z.string().max(MAX_GROUP_NAME_LENGTH).optional(),
		color: z.enum(GROUP_COLORS).optional(),
	}),
	z.object({ type: z.literal('ungroup'), id: groupIdSchema }),
	z.object({ type: z.literal('open_group'), id: groupIdSchema.nullable() }),
	z.object({ type: z.literal('move_group'), id: groupIdSchema, before: refSchema.nullable() }),
	z.object({ type: z.literal('interrupt'), ref: refSchema }),
	z.object({ type: z.literal('allow_denied'), denialId: z.string() }),
	z.object({ type: z.literal('dismiss_denial'), denialId: z.string() }),
	z.object({ type: z.literal('dev_start'), ref: refSchema }),
	z.object({ type: z.literal('dev_stop'), ref: refSchema }),
	z.object({ type: z.literal('dev_restart'), ref: refSchema }),
	z.object({ type: z.literal('fix_dev'), ref: refSchema }),
	z.object({ type: z.literal('dismiss_dev_offer') }),
	z.object({
		type: z.literal('add_machine'),
		host: z.string().refine(isValidHost),
		name: z.string().max(60).optional(),
	}),
	z.object({
		type: z.literal('rename_machine'),
		id: machineIdSchema,
		name: z.string().min(1).max(60),
	}),
	z.object({ type: z.literal('remove_machine'), id: machineIdSchema }),
	z.object({ type: z.literal('rename_session'), ref: refSchema, name: z.string().max(60) }),
	z.object({ type: z.literal('go_back') }),
	z.object({ type: z.literal('play_meanwhile') }),
	z.object({ type: z.literal('recap_heard'), refs: z.array(refSchema).max(200) }),
	z.object({ type: z.literal('set_voice_off'), voiceOff: z.boolean() }),
	z.object({ type: z.literal('set_speech_off'), speechOff: z.boolean() }),
	z.object({ type: z.literal('set_onboarded'), onboarded: z.boolean() }),
	z.object({ type: z.literal('offer_switch'), ref: refSchema }),
	z.object({
		type: z.literal('ask_which'),
		ref: refSchema,
		screen: refSchema,
		text: z.string().min(1).max(MAX_TEXT_CHARS),
	}),
	z.object({ type: z.literal('settle_target'), at: z.number(), toTarget: z.boolean() }),
	// Tasks and tools (shared/protocol.ts TaskAction). crew checks them again where they run.
	z.object({
		type: z.literal('task_add'),
		workstream: refSchema,
		title: taskTitleSchema,
		body: taskBodySchema.optional(),
		forkMain: z.literal(true).optional(),
	}),
	z.object({ type: z.literal('task_start'), ref: refSchema }),
	z.object({ type: z.literal('task_stop'), ref: refSchema }),
	z.object({ type: z.literal('task_close'), ref: refSchema }),
	z.object({ type: z.literal('task_hand'), ref: refSchema }),
	z.object({ type: z.literal('task_reopen'), ref: refSchema }),
	z.object({
		type: z.literal('task_set_status'),
		ref: refSchema,
		status: z.enum(TASK_STATUSES),
		summary: z.string().max(4000).refine(isOneLine).optional(),
	}),
	z.object({
		type: z.literal('tool_run'),
		toolId: toolIdSchema,
		where: z.enum(['main', 'task']),
		workstream: refSchema,
	}),
	z.object({ type: z.literal('tool_add'), name: taskTitleSchema, prompt: taskBodySchema }),
	z.object({
		type: z.literal('tool_set'),
		id: toolIdSchema,
		name: taskTitleSchema.optional(),
		prompt: taskBodySchema.optional(),
	}),
	z.object({ type: z.literal('tool_rm'), id: toolIdSchema }),
	z.object({ type: z.literal('dismiss_upgrade_notice') }),
]);

const clientMessageSchema = z.discriminatedUnion('type', [
	z.object({ type: z.literal('action'), action: actionSchema }),
	z.object({ type: z.literal('utterance'), text: z.string().min(1).max(MAX_TEXT_CHARS) }),
	z.object({
		type: z.literal('ptt_start'),
		sampleRate: sampleRateSchema.optional(),
		dictation: z.literal(true).optional(),
	}),
	z.object({ type: z.literal('ptt_stop') }),
	z.object({ type: z.literal('ptt_cancel') }),
	z.object({
		type: z.literal('simulate_speech'),
		text: z.string().min(1).max(MAX_TEXT_CHARS),
		holdMs: z.number().int().min(0).max(30_000).optional(),
	}),
	z.object({
		type: z.literal('listen_start'),
		sampleRate: sampleRateSchema,
		mode: z.enum(['on-demand', 'hands-free']).optional(),
	}),
	z.object({ type: z.literal('listen_stop') }),
	z.object({ type: z.literal('audio_done'), id: z.string() }),
	z.object({ type: z.literal('discord_listen'), mode: z.enum(['on-demand', 'hands-free']) }),
	z.object({ type: z.literal('mute'), isMuted: z.boolean() }),
	// Capped rather than refused: a long message is still worth its first words in the log.
	z.object({
		type: z.literal('client_log'),
		level: z.enum(['debug', 'info', 'warn', 'error']),
		cat: z.string().transform((value) => value.slice(0, MAX_CLIENT_LOG_CAT)),
		msg: z.string().transform((value) => value.slice(0, MAX_CLIENT_LOG_MSG)),
		fields: z.record(z.string(), z.unknown()).optional(),
	}),
	z.object({ type: z.literal('hello_tab'), tabId: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/) }),
	z.object({ type: z.literal('claim_main') }),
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
