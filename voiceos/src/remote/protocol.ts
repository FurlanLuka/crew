// What a main and a remote say to each other over the SSH link: one JSON object per line.
// The envelope is checked here; what a remote reports inside it (an Observation) is checked against
// the types a remote may send, and trusted beyond that because both sides run the same release.

import { z } from 'zod';
import type {
	ContextUsage,
	Observation,
	PendingAsk,
	SessionCommand,
	SessionModel,
	WorktreeInfo,
} from '../shared/protocol.js';
import type { HandsEffect } from './mapping.js';
import type { SetupCommand } from '../crew/commands.js';
import { TASK_LIMITS, TASK_STATUSES, type TaskInfo } from '../shared/tasks.js';
import { createLogger } from '../log.js';

const log = createLogger('remote');

// Both ends of a link: the main pings this often, and either end gives up on a side this silent
// (an SSH link can look open long after the network under it went).
export const PING_MS = 15_000;
export const SILENCE_LIMIT_MS = 45_000;

export interface LastTurn {
	id: string;
	text: string;
	costUsd: number;
	// Always null now (it was the turn's git HEAD, for the voice journal): still sent, because an
	// older 8.0 main requires the field in this remote's snapshot.
	head: null;
}

export interface SessionSnapshot {
	ref: string;
	status: 'idle' | 'running' | 'starting';
	lastTurn: LastTurn | null;
	// Its "/" commands: a main that restarted has none until it hears them again. Absent from an
	// older remote.
	commands?: SessionCommand[];
	// How full its context was at the last reading: the meter shows it again after a reconnect.
	// Absent from an older remote.
	context?: ContextUsage;
	// The model it runs on, for the composer's chip after a reconnect. Absent from an older remote.
	model?: string;
	// The models its chip offers, listed once at its start. Absent from an older remote.
	models?: SessionModel[];
}

export interface AsideInFlight {
	ref: string;
	itemId: string;
}

export interface GoneWorkstream {
	id: string;
	ref: string;
	movedTo: string | null;
}

// Everything the main needs to line its picture up with the remote's after any (re)connect.
export interface Snapshot {
	worktrees: WorktreeInfo[];
	sessions: SessionSnapshot[];
	asks: PendingAsk[];
	asides: AsideInFlight[];
	// Workstreams removed or renamed that no main was told of.
	gone?: GoneWorkstream[];
}

export interface SequencedEffect {
	seq: number;
	effect: HandsEffect;
}

export type MainMessage =
	// runId: this main process; pending: effects sent before and not acknowledged, applied first.
	| { type: 'hello'; version: string; mainId: string; runId: string; pending: SequencedEffect[] }
	| { type: 'effect'; seq: number; effect: HandsEffect }
	| SecretMessage
	| CrewCall
	| CallResult
	| { type: 'ping' };

export type RemoteMessage =
	| { type: 'hello'; version: string; host: string; snapshot: Snapshot }
	// version: this remote's release, so a main can tell which side is behind (older remotes send only
	// the detail).
	| { type: 'refused'; reason: 'held' | 'version'; detail: string; version?: string }
	| { type: 'ack'; upTo: number }
	| { type: 'input'; input: Observation }
	| { type: 'worktrees'; worktrees: WorktreeInfo[] }
	// An image's bytes, sent before the input that names it.
	| { type: 'media'; name: string; base64: string }
	// A file one session hands another (an ask's answer, a tell), sent before the input that names it.
	| { type: 'attachment_chunk'; id: string; index: number; total: number; base64: string }
	// A secret the developer allowed, on its way to the asker's machine. Never an input: it would
	// land in state.
	| SecretMessage
	// A remote's own crew asking the main (crew server logs on a remote reads every machine).
	| CrewCall
	| CallResult
	| { type: 'pong' };

// toRef: the asker, as the receiving side knows it (the main's ref going up, the local one coming down).
export interface SecretMessage {
	type: 'secret';
	id: string;
	toRef: string;
	name: string;
	base64: string;
}

export interface CrewCallResult {
	code: number;
	stdout: string;
	stderr: string;
	timedOut?: true;
}

// Either side may call the other's crew. A call is never an effect: it is not queued in the outbox
// nor replayed after a reconnect, since whoever asked has given up by then.
export interface CrewCall {
	type: 'call';
	id: number;
	method: 'crew';
	args: string[];
	timeoutMs?: number;
	// The page's typed command (crew/commands.ts): a remote that knows it builds the argv from it and
	// ignores args; an older one strips it and judges args alone.
	command?: SetupCommand;
}

export type CallResult =
	| { type: 'result'; id: number; ok: true; value: CrewCallResult }
	| { type: 'result'; id: number; ok: false; error: string };

// What a remote may report. Anything else (limits, the cockpit's own inputs) is dropped.
export const REMOTE_OBSERVATIONS = new Set<Observation['type']>([
	'session_started',
	'context_usage',
	'session_model',
	'mode_refused',
	'turn_started',
	'text_delta',
	'assistant_text',
	'tool',
	'tool_result',
	'diff',
	'image',
	'doc',
	'turn_ended',
	'denied',
	'ask_opened',
	'ask_closed',
	'worker_exited',
	'workstream_gone',
	'history_restored',
	'commands_listed',
	'models_listed',
	'subagent_started',
	'subagent_step',
	'subagent_backgrounded',
	'subagent_ended',
	'subagent_item',
	'aside_settled',
	'session_ask_requested',
	'session_fork_settled',
	'session_fork_item',
	'secret_transferred',
	'conversation_reset',
	'compacting',
	'session_notice',
	'task_handed',
	'task_start_refused',
	'task_released',
]);

const looseObject = z.object({}).passthrough();
// A task as crew lists it on that machine: the fields the server reads are checked, the rest kept.
const taskSchema = looseObject.extend({
	n: z.number().int().positive(),
	id: z.string().max(40),
	// crew's own limits: a task it kept always crosses.
	title: z.string().max(TASK_LIMITS.title),
	status: z.enum(TASK_STATUSES),
	body: z.string().max(TASK_LIMITS.body).optional(),
	summary: z.string().max(TASK_LIMITS.summary).optional(),
	budget: looseObject.extend({ spent: z.number() }),
	rounds: looseObject.extend({ count: z.number() }),
	report: z.object({ to: z.string().max(400), pending: z.boolean() }).optional(),
	closed: z.string().max(60).optional(),
});
// A task the server cannot read (a status from a newer crew, a field missing) is left out, said in the
// log: never the whole snapshot, or that machine would not connect at all.
const tasksSchema = z
	.array(z.unknown())
	.max(500)
	.transform((tasks) =>
		tasks.flatMap((task) => {
			const parsed = taskSchema.safeParse(task);

			if (parsed.success) {
				return [parsed.data as unknown as TaskInfo];
			}

			const n = (task as { n?: unknown } | null)?.n;

			log.warn('remote task skipped', {
				n: typeof n === 'number' ? n : null,
				issue: parsed.error.issues[0]?.path.join('.') ?? 'unknown',
			});

			return [];
		}),
	);
const worktreeSchema = z.object({
	ref: z.string().min(1).max(200),
	label: z.string().max(200),
	branch: z.string().max(400),
	cwd: z.string().max(4000),
	dirs: z.array(z.string().max(4000)).max(50),
	isPinned: z.boolean(),
	isChat: z.literal(true).optional(),
	chatName: z.string().max(200).optional(),
	// 8.0: the workstream's folder and its tasks. Absent from an older remote.
	root: z.string().max(4000).optional(),
	isRepoless: z.literal(true).optional(),
	tasks: tasksSchema.optional(),
});

const snapshotSchema = z.object({
	worktrees: z.array(worktreeSchema).max(500),
	sessions: z
		.array(
			z.object({
				ref: z.string().min(1).max(200),
				status: z.enum(['idle', 'running', 'starting']),
				lastTurn: z
					.object({
						id: z.string().max(200),
						text: z.string(),
						costUsd: z.number(),
						// An older remote still sends the turn's HEAD: read, never used.
						head: z.string().max(200).nullable().optional(),
					})
					.transform(({ head: _head, ...turn }): LastTurn => ({ ...turn, head: null }))
					.nullable(),
				commands: z
					.array(
						z.object({
							name: z.string().max(200),
							description: z.string().max(1000),
							argumentHint: z.string().max(200),
						}),
					)
					.max(500)
					.optional(),
				context: z
					.object({ used: z.number(), max: z.number(), compactAt: z.number().optional() })
					.optional(),
				model: z.string().max(200).optional(),
				models: z
					.array(
						z.object({
							id: z.string().max(200),
							resolved: z.string().max(200).optional(),
							name: z.string().max(200),
							description: z.string().max(1000),
						}),
					)
					.max(50)
					.optional(),
			}),
		)
		.max(500),
	asks: z.array(looseObject.extend({ id: z.string(), ref: z.string(), kind: z.string() })).max(500),
	asides: z.array(z.object({ ref: z.string(), itemId: z.string() })).max(500),
	gone: z
		.array(z.object({ id: z.string(), ref: z.string(), movedTo: z.string().nullable() }))
		.max(500)
		.optional(),
});

// A crew command line, bounded the same wherever it arrives (a link, the query socket).
export const crewArgsSchema = z.array(z.string().max(1000)).max(20);

// What a release before typed commands accepts as a call's timeout: past it that remote drops the
// whole line. A newer remote takes a typed command's timeout from the command itself.
export const OLD_CALL_TIMEOUT_MAX_MS = 300_000;

const callSchema = z.object({
	type: z.literal('call'),
	id: z.number().int(),
	method: z.literal('crew'),
	args: crewArgsSchema,
	// The page's longest commands (a clone, an import) get ten minutes.
	timeoutMs: z.number().int().positive().max(900_000).optional(),
	// Checked where it runs, against crew/commands.ts.
	command: z.unknown().optional(),
});

// One type, two shapes (answered, or failed): the unions below are plain for it.
const resultSchema = z.union([
	z.object({
		type: z.literal('result'),
		id: z.number().int(),
		ok: z.literal(true),
		value: z.object({
			code: z.number(),
			stdout: z.string(),
			stderr: z.string(),
			timedOut: z.literal(true).optional(),
		}),
	}),
	z.object({
		type: z.literal('result'),
		id: z.number().int(),
		ok: z.literal(false),
		error: z.string(),
	}),
]);

const secretSchema = z.object({
	type: z.literal('secret'),
	id: z.string().max(100),
	toRef: z.string().max(400),
	name: z.string().max(200),
	base64: z.string().max(2 * 1024 * 1024),
});

const remoteSchema = z.union([
	z.object({
		type: z.literal('hello'),
		version: z.string(),
		host: z.string(),
		snapshot: snapshotSchema,
	}),
	z.object({
		type: z.literal('refused'),
		reason: z.enum(['held', 'version']),
		detail: z.string().max(500),
		version: z.string().max(50).optional(),
	}),
	z.object({ type: z.literal('ack'), upTo: z.number().int().nonnegative() }),
	z.object({ type: z.literal('input'), input: looseObject.extend({ type: z.string() }) }),
	z.object({ type: z.literal('worktrees'), worktrees: z.array(worktreeSchema).max(500) }),
	z.object({
		type: z.literal('media'),
		name: z.string().max(200),
		base64: z.string(),
	}),
	z.object({
		type: z.literal('attachment_chunk'),
		id: z.string().max(400),
		index: z.number().int().nonnegative(),
		total: z.number().int().positive(),
		base64: z.string(),
	}),
	secretSchema,
	callSchema,
	resultSchema,
	z.object({ type: z.literal('pong') }),
]);

const sequencedSchema = z.object({
	seq: z.number().int().positive(),
	effect: looseObject.extend({ type: z.string(), ref: z.string() }),
});

const mainSchema = z.union([
	z.object({
		type: z.literal('hello'),
		version: z.string(),
		mainId: z.string().min(1).max(100),
		runId: z.string().min(1).max(100),
		pending: z.array(sequencedSchema).max(10_000),
	}),
	z.object({
		type: z.literal('effect'),
		seq: z.number().int().positive(),
		effect: sequencedSchema.shape.effect,
	}),
	secretSchema,
	callSchema,
	resultSchema,
	z.object({ type: z.literal('ping') }),
]);

export type ParsedLine<T> = { ok: true; message: T } | { ok: false; error: string };

const parseWith = <T>(schema: z.ZodType, line: string): ParsedLine<T> => {
	let value: unknown;

	try {
		value = JSON.parse(line);
	} catch {
		return { ok: false, error: 'not JSON' };
	}

	const result = schema.safeParse(value);

	if (!result.success) {
		return { ok: false, error: result.error.issues[0]?.message ?? 'invalid message' };
	}

	if (
		(result.data as { type: string }).type === 'input' &&
		!REMOTE_OBSERVATIONS.has((result.data as { input: Observation }).input.type)
	) {
		return {
			ok: false,
			error: `a remote may not send ${(result.data as { input: Observation }).input.type}`,
		};
	}

	return { ok: true, message: result.data as T };
};

export const parseRemoteLine = (line: string): ParsedLine<RemoteMessage> =>
	parseWith<RemoteMessage>(remoteSchema, line);

export const parseMainLine = (line: string): ParsedLine<MainMessage> =>
	parseWith<MainMessage>(mainSchema, line);

export const encodeLine = (message: MainMessage | RemoteMessage): string =>
	`${JSON.stringify(message)}\n`;

// Splits a byte stream into lines: chunks may end mid-line or mid-character, and a login shell may
// print a banner before the first message (the caller skips what does not parse).
export const createLineDecoder = (onLine: (line: string) => void) => {
	const decoder = new TextDecoder();
	let buffer = '';

	return (chunk: Uint8Array | string): void => {
		buffer += typeof chunk === 'string' ? chunk : decoder.decode(chunk, { stream: true });

		let newline = buffer.indexOf('\n');

		while (newline >= 0) {
			const line = buffer.slice(0, newline).trim();

			buffer = buffer.slice(newline + 1);

			if (line) {
				onLine(line);
			}

			newline = buffer.indexOf('\n');
		}
	};
};
