// The chat API's wire shapes (/api/v1): what a front end other than the page (Chat) loads
// piece by piece, what it sends, and the change events it hears. Domain data only, never screen
// state: which session is on screen is the client's own. Browser-safe (zod only), so the client
// imports these same schemas.
import { z } from 'zod';
import {
	MAX_ANSWER_CHARS,
	MAX_PLAN_MESSAGE_CHARS,
	isOneLine,
	refSchema,
	sessionNameSchema,
	taskBodySchema,
	taskTitleSchema,
	textSchema,
	toolNameSchema,
} from '../shared/fields.js';
import { MAX_GROUP_NAME_LENGTH } from '../shared/groups.js';
import { MAX_TEXT_CHARS, MODEL_ID_PATTERN, SESSION_MODES } from '../shared/protocol.js';
import { TASK_STATUSES } from '../shared/tasks.js';

export const API_PREFIX = '/api/v1';

// --- Errors ---

export const API_ERROR_CODES = [
	'UNAUTHORIZED',
	'ORIGIN_NOT_ALLOWED',
	'NOT_FOUND',
	'METHOD_NOT_ALLOWED',
	'UNSUPPORTED_MEDIA_TYPE',
	'BODY_TOO_LARGE',
	'INVALID_BODY',
	'INVALID_QUERY',
	'SESSION_NOT_FOUND',
	'WORKSTREAM_NOT_FOUND',
	'ASK_NOT_OPEN',
	'ASK_KIND_MISMATCH',
	'ASK_WAITING',
	'DENIAL_NOT_FOUND',
	'QUEUED_NOT_FOUND',
	'ATTACHMENT_NOT_FOUND',
	'TASK_NOT_FOUND',
	'TASK_CLOSED',
	// A reopen of a task that is not closed.
	'TASK_OPEN',
	'TOOL_NOT_FOUND',
	'SERVER_NOT_FOUND',
	'NAME_TAKEN',
	// A rename to the name the session already has: nothing would change.
	'NAME_UNCHANGED',
	// An interrupt for a session that is not working on anything.
	'NOT_RUNNING',
	// A mode for a session whose mode never changes (a setup session stays in Auto).
	'MODE_FIXED',
	'GROUP_NOT_FOUND',
	// A notice to dismiss that is not the one shown any more.
	'NOTICE_CHANGED',
	// Only an active session goes in a group.
	'NOT_ACTIVE',
	'CREW_FAILED',
	'UNAVAILABLE',
	'RATE_LIMITED',
	'INTERNAL',
] as const;

export type ApiErrorCode = (typeof API_ERROR_CODES)[number];

export const apiErrorSchema = z.object({
	error: z.object({ code: z.enum(API_ERROR_CODES), message: z.string() }),
});

export type ApiError = z.infer<typeof apiErrorSchema>;

// Every action answers this once the server has taken it: what it does next arrives as events.
// queued: words waiting in the session's queue, until its machine is back or its start sends them.
export const acceptedSchema = z.object({ ok: z.literal(true), queued: z.literal(true).optional() });

export type Accepted = z.infer<typeof acceptedSchema>;

// --- Reads ---

// What Chat can do here: the voice keys not set, by name, never a key itself
// (shared/voice-keys.ts says what each allows).
// canSimulate: the page may send words without a microphone (VOICEOS_DEBUG_SPEECH=1: tests, demos).
export const osConfigSchema = z.object({
	missing: z.array(z.enum(['soniox', 'jev', 'anthropic'])),
	canSimulate: z.literal(true).optional(),
	// Signed in with a phone's own key: it cannot make codes or remove phones.
	isPhone: z.boolean(),
	// The first run is over on this Mac (a phone never sees it): false shows it.
	isOnboarded: z.boolean(),
	// The first run has begun: its first project is being set up on the page.
	isSettingUp: z.boolean().default(false),
	// The build answering: a page opened on another one is out of date.
	version: z.string(),
});

export type ApiOsConfig = z.infer<typeof osConfigSchema>;

// A new session of the tab; its socket is /ws/os/<sessionId>.
export const osSessionSchema = z.object({ sessionId: z.string() });

export type ApiOsSession = z.infer<typeof osSessionSchema>;

// A phone's notifications (src/push). publicKey is what its browser subscribes with; mine is null while
// this phone gets none; phones, the ids of those that do, are told to the main token alone.
export const pushSchema = z.object({
	publicKey: z.string(),
	mine: z.object({ wantsFinished: z.boolean(), hasFailed: z.boolean() }).nullable(),
	phones: z.array(z.string()),
});

export type ApiPush = z.infer<typeof pushSchema>;

export const pushSubscribeBodySchema = z
	.object({
		endpoint: z.string().min(1).max(2000),
		p256dh: z.string().min(1).max(200),
		auth: z.string().min(1).max(100),
		// Kept on the phone too: its choice outlives a subscription its push service dropped.
		wantsFinished: z.boolean().optional(),
	})
	.strict();

export const pushSettingsBodySchema = z.object({ wantsFinished: z.boolean() }).strict();

// One voice turn of the tab, for crew's log (src/web/os/turn-log.ts). A turn that touched a dictation
// carries only the length of its words: they are the developer's message.
export const turnLogBodySchema = z
	.object({
		heard: z.string().max(1000).optional(),
		heardLength: z.number().int().min(0).max(1_000_000).optional(),
		via: z.enum(['transcript', 'typed', 'click', 'model_request']),
		outcome: z.string().min(1).max(300),
		pick: z.string().max(200).nullable(),
		confidence: z.number().min(0).max(1).nullable(),
		pane: z.string().max(100).nullable(),
		dictating: z.boolean(),
	})
	.strict();

export type ApiTurnLog = z.infer<typeof turnLogBodySchema>;

// The page's own line for crew's log (web/page-facts.ts). Capped rather than refused: a long message is
// still worth its first words.
export const pageLogBodySchema = z
	.object({
		level: z.enum(['debug', 'info', 'warn', 'error']),
		cat: z.string().transform((value) => value.slice(0, 40)),
		msg: z.string().transform((value) => value.slice(0, 300)),
		fields: z.record(z.string(), z.unknown()).optional(),
	})
	.strict();

export type ApiPageLog = z.infer<typeof pageLogBodySchema>;

// Whether sessions can run here. isSignedIn null: Claude Code did not say.
export const claudeStatusSchema = z.object({
	isInstalled: z.boolean(),
	isSignedIn: z.boolean().nullable(),
});

export type ApiClaudeStatus = z.infer<typeof claudeStatusSchema>;

export const SESSION_STATUSES = ['stopped', 'starting', 'idle', 'running', 'blocked'] as const;

// main: a workstream's main session; task: one of its tasks; chat: a plain session; setup: the
// Crew session, always there.
export const SESSION_KINDS = ['main', 'task', 'chat', 'setup'] as const;

const attachmentSchema = z.object({
	id: z.string(),
	name: z.string(),
	kind: z.enum(['image', 'file']),
	bytes: z.number(),
	mediaName: z.string().optional(),
});

const contextSchema = z.object({
	used: z.number(),
	max: z.number(),
	compactAt: z.number().optional(),
});

export const machineSchema = z.object({
	id: z.string(),
	name: z.string(),
	host: z.string(),
	status: z.enum(['connecting', 'syncing', 'connected', 'unreachable', 'error']),
	detail: z.string().nullable(),
});

export type ApiMachine = z.infer<typeof machineSchema>;

export const subagentSchema = z.object({
	taskId: z.string(),
	agentType: z.string().nullable(),
	description: z.string(),
	startedAt: z.number(),
	step: z.string().nullable(),
	isBackground: z.boolean(),
});

export const sessionSummarySchema = z.object({
	ref: z.string(),
	// null: this Mac.
	machine: z.string().nullable(),
	kind: z.enum(SESSION_KINDS),
	// The workstream it belongs to (a task's is its workstream's ref; others their own).
	workstream: z.string(),
	// What the page shows: the developer's name for it, else crew's label.
	label: z.string(),
	name: z.string().nullable(),
	branch: z.string(),
	status: z.enum(SESSION_STATUSES),
	isActive: z.boolean(),
	model: z.string().nullable(),
	mode: z.enum(SESSION_MODES),
	// What an approved plan returns to: the mode before Plan.
	afterPlan: z.enum(SESSION_MODES),
	context: contextSchema.nullable(),
	costUsd: z.number(),
	// The folder its Claude runs in.
	cwd: z.string(),
	error: z.string().nullable(),
	needsUser: z.object({ text: z.string(), at: z.number() }).nullable(),
	askCount: z.number(),
	queuedCount: z.number(),
	// The sub-agents running now.
	subagents: z.array(subagentSchema),
});

export type ApiSessionSummary = z.infer<typeof sessionSummarySchema>;

const questionSchema = z.object({
	question: z.string(),
	header: z.string().optional(),
	options: z.array(z.object({ label: z.string(), description: z.string().optional() })),
	multiSelect: z.boolean(),
});

const askBase = { id: z.string(), ref: z.string(), at: z.number() };

export const askSchema = z.discriminatedUnion('kind', [
	z.object({
		...askBase,
		kind: z.literal('permission'),
		toolName: z.string(),
		summary: z.string(),
		input: z.record(z.string(), z.unknown()),
		// Claude Code's own: the rules "always allow" would remember, as it gave them.
		suggestions: z.array(z.record(z.string(), z.unknown())),
	}),
	z.object({
		...askBase,
		kind: z.literal('question'),
		questions: z.array(questionSchema),
		answers: z.record(z.string(), z.string()),
	}),
	z.object({ ...askBase, kind: z.literal('plan'), plan: z.string() }),
	// The server's own: a /clear or /compact held until a yes.
	z.object({
		...askBase,
		kind: z.literal('command'),
		command: z.enum(['clear', 'compact']),
		text: z.string(),
	}),
	// The server's own: words that would change a working session's course, held until a yes.
	z.object({ ...askBase, kind: z.literal('redirect'), text: z.string() }),
	// Another session's request for a secret this one holds (`to`).
	z.object({
		...askBase,
		kind: z.literal('secret'),
		to: z.string(),
		what: z.string(),
		fromLabel: z.string(),
		toLabel: z.string(),
	}),
]);

export type ApiAsk = z.infer<typeof askSchema>;

export const denialSchema = z.object({
	id: z.string(),
	ref: z.string(),
	toolName: z.string(),
	summary: z.string(),
	at: z.number(),
});

export type ApiDenial = z.infer<typeof denialSchema>;

export const queuedSchema = z.object({
	id: z.string(),
	text: z.string(),
	at: z.number(),
	attachments: z.array(attachmentSchema).optional(),
	// The server's own words (a hand-over, a blocked call's retry), not the developer's.
	info: z.string().optional(),
	isRetry: z.literal(true).optional(),
});

const itemBase = { id: z.string(), at: z.number() };

export const streamItemSchema = z.discriminatedUnion('kind', [
	z.object({
		...itemBase,
		kind: z.literal('user'),
		text: z.string(),
		isApproval: z.literal(true).optional(),
		attachments: z.array(attachmentSchema).optional(),
		from: z.string().optional(),
	}),
	// spoken: the line the session wrote to be said aloud, when the message opened with one.
	z.object({
		...itemBase,
		kind: z.literal('text'),
		text: z.string(),
		spoken: z.string().optional(),
	}),
	z.object({
		...itemBase,
		kind: z.literal('tool'),
		name: z.string(),
		summary: z.string(),
		toolUseId: z.string().optional(),
	}),
	z.object({ ...itemBase, kind: z.literal('tool_result'), ok: z.boolean(), summary: z.string() }),
	z.object({
		...itemBase,
		kind: z.literal('diff'),
		filePath: z.string(),
		lines: z.array(z.string()),
	}),
	z.object({ ...itemBase, kind: z.literal('notice'), text: z.string() }),
	// Loaded through /media?name=.
	z.object({ ...itemBase, kind: z.literal('image'), name: z.string(), alt: z.string() }),
	z.object({ ...itemBase, kind: z.literal('doc'), url: z.string(), title: z.string() }),
	z.object({
		...itemBase,
		kind: z.literal('aside'),
		question: z.string(),
		answer: z.string().nullable(),
		status: z.string(),
	}),
	z.object({
		...itemBase,
		kind: z.literal('session_ask'),
		requestId: z.string(),
		request: z.enum(['ask', 'secret', 'task']),
		peer: z.string(),
		// The other session's full ref, when one was found: its runs hold the copy's steps.
		peerRef: z.string().optional(),
		text: z.string(),
		status: z.string(),
		answer: z.string().optional(),
	}),
]);

export type ApiStreamItem = z.infer<typeof streamItemSchema>;

const budgetSchema = z.object({
	limit: z.number().optional(),
	spent: z.number(),
	run: z.number().optional(),
});

export const taskSchema = z.object({
	// The task's session: "<workstream>#<n>", with the machine when it is elsewhere.
	ref: z.string(),
	workstream: z.string(),
	machine: z.string().nullable(),
	n: z.number(),
	id: z.string(),
	title: z.string(),
	body: z.string().optional(),
	status: z.enum(TASK_STATUSES),
	summary: z.string().optional(),
	facts: z.array(z.object({ label: z.string(), value: z.string() })).optional(),
	budget: budgetSchema,
	rounds: z.object({ limit: z.number().optional(), count: z.number() }),
	isClosed: z.boolean(),
	isHanded: z.boolean(),
	isRunning: z.boolean(),
	from: z.string().optional(),
	created: z.string(),
	updated: z.string(),
	closed: z.string().optional(),
});

export type ApiTask = z.infer<typeof taskSchema>;

// What one session is: its summary, then everything a session pane shows. The stream comes as one
// page: newest last, older ones by `?before=<itemId>`.
export const sessionSchema = sessionSummarySchema.extend({
	asks: z.array(askSchema),
	denials: z.array(denialSchema),
	queue: z.array(queuedSchema),
	attachments: z.array(attachmentSchema),
	compactingSince: z.number().nullable(),
	// The reply still arriving, as the page shows it; empty between replies.
	draft: z.string(),
	// The models and slash commands its Claude Code offers; empty until it has started once.
	// resolved: the full id an alias runs on ("opus" → "claude-opus-5-5"), to say it as the chip does.
	models: z.array(
		z.object({
			id: z.string(),
			name: z.string(),
			description: z.string(),
			resolved: z.string().optional(),
		}),
	),
	commands: z.array(
		z.object({ name: z.string(), description: z.string(), argumentHint: z.string() }),
	),
	tasks: z.array(taskSchema),
	stream: z.object({
		items: z.array(streamItemSchema),
		// Pass as ?before= for the page before this one; null: this page starts the stream.
		before: z.string().nullable(),
	}),
});

export type ApiSession = z.infer<typeof sessionSchema>;

// What ran beside a session, kept after it ends: its sub-agents' transcripts and other sessions'
// asks of it (a read-only copy's steps). Newest last, a few of each.
const runItemSchema = z.discriminatedUnion('kind', [
	z.object({ ...itemBase, kind: z.literal('text'), text: z.string() }),
	z.object({
		...itemBase,
		kind: z.literal('tool'),
		name: z.string(),
		summary: z.string(),
		toolUseId: z.string().optional(),
	}),
	z.object({ ...itemBase, kind: z.literal('tool_result'), ok: z.boolean(), summary: z.string() }),
]);

export const sessionRunsSchema = z.object({
	ref: z.string(),
	subagents: z.array(
		z.object({
			taskId: z.string(),
			// The Agent call that started it: its line in the stream.
			toolUseId: z.string().nullable(),
			agentType: z.string().nullable(),
			description: z.string(),
			startedAt: z.number(),
			isRunning: z.boolean(),
			items: z.array(runItemSchema),
		}),
	),
	peers: z.array(
		z.object({
			requestId: z.string(),
			kind: z.enum(['ask', 'secret']),
			fromRef: z.string(),
			fromLabel: z.string(),
			text: z.string(),
			status: z.string(),
			startedAt: z.number(),
			settledAt: z.number().nullable(),
			step: z.string().nullable(),
			answer: z.string().nullable(),
			items: z.array(runItemSchema),
		}),
	),
});

export type ApiSessionRuns = z.infer<typeof sessionRunsSchema>;

export const devServerSchema = z.object({
	name: z.string(),
	port: z.number(),
	url: z.string().nullable(),
	state: z.enum(['running', 'died', 'not listening', 'starting']),
	detail: z.string().nullable(),
});

export type ApiDevServer = z.infer<typeof devServerSchema>;

export const devServersSchema = z.object({
	workstream: z.string(),
	// A start, stop or restart the server is still watching.
	isStarting: z.boolean(),
	servers: z.array(devServerSchema),
});

export type ApiDevServers = z.infer<typeof devServersSchema>;

export const workstreamSchema = z.object({
	ref: z.string(),
	machine: z.string().nullable(),
	label: z.string(),
	name: z.string().nullable(),
	branch: z.string(),
	isChat: z.boolean(),
	isRepoless: z.boolean(),
	root: z.string().nullable(),
	// Its main session's ref (the same ref) and status.
	status: z.enum(SESSION_STATUSES),
	isActive: z.boolean(),
	openTasks: z.number(),
	servers: z.array(devServerSchema),
});

export type ApiWorkstream = z.infer<typeof workstreamSchema>;

export const toolSchema = z.object({
	id: z.string(),
	name: z.string(),
	prompt: z.string(),
});

export type ApiTool = z.infer<typeof toolSchema>;

// A group of active sessions, its members in the developer's order. size
// counts the ones on a machine out of reach too, which members leaves out.
export const groupSchema = z.object({
	id: z.string(),
	name: z.string(),
	members: z.array(z.string()),
	size: z.number().int().positive(),
});

export type ApiGroup = z.infer<typeof groupSchema>;

// groups: ordered by where each one's first member sits. active: every active session in the
// developer's order, grouped or not.
export const groupListSchema = z.object({
	groups: z.array(groupSchema),
	active: z.array(z.string()),
});

export type ApiGroupList = z.infer<typeof groupListSchema>;

export const devLogsSchema = z.object({
	workstream: z.string(),
	server: z.string(),
	lines: z.array(z.string()),
});

export type ApiDevLogs = z.infer<typeof devLogsSchema>;

// What concerns every session: this Mac's Claude usage in percent (null: not read yet), and what the
// last change to the machines could not do, until dismissed.
export const statusSchema = z.object({
	usage: z.object({
		fiveHour: z.number().nullable(),
		sevenDay: z.number().nullable(),
		resetsAt: z.number().nullable(),
	}),
	notice: z.string().nullable(),
});

export type ApiStatus = z.infer<typeof statusSchema>;

// GET /sessions, /workstreams, /tasks, /tools, /asks, /denials, /machines: each wraps its list in one key.
export const sessionListSchema = z.object({ sessions: z.array(sessionSummarySchema) });
export const workstreamListSchema = z.object({ workstreams: z.array(workstreamSchema) });
export const taskListSchema = z.object({ tasks: z.array(taskSchema) });
export const toolListSchema = z.object({ tools: z.array(toolSchema) });
export const askListSchema = z.object({ asks: z.array(askSchema) });
export const denialListSchema = z.object({ denials: z.array(denialSchema) });
export const machineListSchema = z.object({ machines: z.array(machineSchema) });

// --- Queries ---

export const MAX_STREAM_PAGE = 200;
export const DEFAULT_STREAM_PAGE = 50;

export const streamQuerySchema = z.object({
	before: z.string().max(200).optional(),
	limit: z.coerce.number().int().min(1).max(MAX_STREAM_PAGE).default(DEFAULT_STREAM_PAGE),
});

// status: one or more, comma-separated; open / closed narrow by whether crew closed it.
export const taskQuerySchema = z.object({
	status: z
		.string()
		.transform((value) => value.split(',').filter(Boolean))
		.pipe(z.array(z.enum([...TASK_STATUSES, 'open', 'closed'])))
		.optional(),
	workstream: refSchema.optional(),
});

export type TaskQuery = z.infer<typeof taskQuerySchema>;

export const logsQuerySchema = z.object({
	lines: z.coerce.number().int().min(1).max(1000).default(200),
});

// --- Action bodies ---

export const sendBodySchema = z.object({ text: textSchema });
export const modelBodySchema = z.object({ model: z.string().regex(MODEL_ID_PATTERN) });
export const modeBodySchema = z.object({ mode: z.enum(SESSION_MODES) });
// An empty name clears it.
export const nameBodySchema = z.object({ name: sessionNameSchema });
export const reloadBodySchema = z.object({
	kind: z.enum(['plugins', 'skills']),
	force: z.literal(true).optional(),
});
// machine: local, or a machine's id. dir: a folder there; without one, its home folder.
export const startSessionBodySchema = z.object({
	machine: z.string().min(1).max(64),
	dir: z.string().trim().min(1).max(1000).refine(isOneLine, 'one line').optional(),
	name: sessionNameSchema.optional(),
});
export const startedSessionSchema = z.object({ ref: z.string() });
export type ApiStartedSession = z.infer<typeof startedSessionSchema>;

const groupNameSchema = z.string().max(MAX_GROUP_NAME_LENGTH).refine(isOneLine, 'one line');

export const groupCreateBodySchema = z.object({
	name: groupNameSchema,
	refs: z.tuple([refSchema, refSchema]),
});
export const groupUpdateBodySchema = z.object({ name: groupNameSchema });
export const groupMemberBodySchema = z.object({ ref: refSchema });

// ref: the session the note is about, when one is on screen.
export const debugNoteBodySchema = z.object({
	text: z.string().trim().min(1).max(MAX_TEXT_CHARS),
	ref: refSchema.optional(),
});

// The answer names the kind it answers, so one meant for a plan never lands on a permission.
export const answerBodySchema = z.discriminatedUnion('kind', [
	z.object({
		kind: z.literal('permission'),
		decision: z.enum(['allow', 'always', 'deny']),
		message: z.string().max(MAX_ANSWER_CHARS).optional(),
	}),
	// Answers by question text (several are answered one at a time), or declined.
	z
		.object({
			kind: z.literal('question'),
			answers: z.record(z.string(), z.string().max(MAX_ANSWER_CHARS)).optional(),
			decline: z.literal(true).optional(),
		})
		.refine((body) => (body.answers === undefined) !== (body.decline === undefined), {
			message: 'answers or decline, not both',
		}),
	z.object({
		kind: z.literal('plan'),
		isApproved: z.boolean(),
		message: z.string().max(MAX_PLAN_MESSAGE_CHARS).optional(),
	}),
	z.object({ kind: z.literal('command'), isApproved: z.boolean() }),
	z.object({
		kind: z.literal('redirect'),
		isApproved: z.boolean(),
		message: z.string().max(MAX_PLAN_MESSAGE_CHARS).optional(),
	}),
	z.object({ kind: z.literal('secret'), isApproved: z.boolean() }),
]);

export type AnswerBody = z.infer<typeof answerBodySchema>;

export const taskCreateBodySchema = z.object({
	workstream: refSchema,
	title: taskTitleSchema,
	body: taskBodySchema.optional(),
	// Start from the main session's conversation, compacted.
	forkMain: z.literal(true).optional(),
});

// where: a new task unless it says the main session.
export const toolRunBodySchema = z.object({
	workstream: refSchema,
	where: z.enum(['main', 'task']).default('task'),
});

// A tool added, or one's name and prompt replaced.
export const toolBodySchema = z.object({ name: toolNameSchema, prompt: taskBodySchema });

export type ToolBody = z.infer<typeof toolBodySchema>;

export const noticeDismissBodySchema = z.object({ notice: z.string().min(1).max(MAX_TEXT_CHARS) });

// --- Events (GET /events, text/event-stream) ---

// Small and id-only: a client refetches what it shows, or marks it stale.
export const apiEventSchema = z.discriminatedUnion('type', [
	// Once per connection: the state's sequence number when the stream began.
	z.object({ type: z.literal('hello'), seq: z.number() }),
	z.object({ type: z.literal('session_added'), ref: z.string() }),
	z.object({ type: z.literal('session_removed'), ref: z.string() }),
	z.object({ type: z.literal('session_changed'), ref: z.string() }),
	// Only its conversation changed (a reply streaming in, a line added): refetch that alone.
	z.object({ type: z.literal('session_streamed'), ref: z.string() }),
	z.object({ type: z.literal('ask_opened'), askId: z.string(), ref: z.string() }),
	z.object({ type: z.literal('ask_answered'), askId: z.string(), ref: z.string() }),
	z.object({ type: z.literal('denial_opened'), denialId: z.string(), ref: z.string() }),
	z.object({ type: z.literal('denial_closed'), denialId: z.string(), ref: z.string() }),
	z.object({ type: z.literal('task_changed'), ref: z.string(), workstream: z.string() }),
	z.object({ type: z.literal('server_changed'), workstream: z.string() }),
	z.object({ type: z.literal('tool_changed'), id: z.string() }),
	z.object({ type: z.literal('machine_changed'), id: z.string() }),
	// A group made, renamed or gone, a member in or out, or the active order moved.
	z.object({ type: z.literal('groups_changed') }),
	// The usage or the notice (GET /status).
	z.object({ type: z.literal('status_changed') }),
]);

export type ApiEvent = z.infer<typeof apiEventSchema>;
