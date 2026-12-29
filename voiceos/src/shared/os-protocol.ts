import { z } from 'zod';

/**
 * Changes within a version are additive only; anything else bumps PROTOCOL_VERSION. The page and the server
 * ship in one binary, so a mismatch is a tab left open across an update: it is asked to reload.
 */
export const PROTOCOL_VERSION = 3;
export const MIN_SUPPORTED_PROTOCOL = 3;

/** WebSocket close codes the server ends a browser socket with; the browser reacts to each. */
export const CLOSE_CODE = {
	/** The browser's protocol version is outside what the server accepts: reload */
	OUTDATED: 4000,
	/** Another tab or device took this session over: stop rather than fight it */
	REPLACED: 4001,
	/** The server ended this session on purpose; the close reason is a sentence for the person. Do not reconnect */
	ENDED: 4002,
	/** The session id is not (or no longer) known: create a new session */
	UNKNOWN_SESSION: 4004,
} as const;

export const jsonSchema = z.json();
export type Json = z.infer<typeof jsonSchema>;

export const argsSchema = z.record(z.string(), jsonSchema);
export type Args = z.infer<typeof argsSchema>;

/** A dictated text's own words; each one left out takes its default (`input`, `send`, `cancel`) */
export const dictateWordsSchema = z.object({
	/** Said alone or leading an utterance, opens the field: "input" or "input, the build is green" */
	start: z.string().optional(),
	/** Said alone, or last after a real pause, sends the text */
	send: z.string().optional(),
	/** Said alone, or last after a real pause, drops the text */
	cancel: z.string().optional(),
});
export type DictateWords = z.infer<typeof dictateWordsSchema>;

/** A dictation's words, defaults filled in */
export const dictationWordsSchema = z.object({
	start: z.string(),
	send: z.string(),
	cancel: z.string(),
});
export type DictationWords = z.infer<typeof dictationWordsSchema>;

/** An unbound parameter: filled from what the person said (verbatim text is copied). */
export const actionParamSchema = z.discriminatedUnion('type', [
	z.object({
		type: z.literal('enum'),
		options: z.array(z.string()).min(1),
		/** An optional field: "any" clears it rather than being an invalid answer */
		clearable: z.boolean().optional(),
		description: z.string().optional(),
	}),
	z.object({
		type: z.literal('text'),
		description: z.string().optional(),
		/** Copied word for word from what the person said or typed, never reworded */
		verbatim: z.boolean().optional(),
		/**
		 * A verbatim text that is dictated: its start word opens the field, everything said goes into
		 * it, across pauses, until its send word. `true` takes the default words. Only read when `verbatim` is set
		 */
		dictate: z.union([z.boolean(), dictateWordsSchema]).optional(),
		/**
		 * Speech that is no other request fills this text whole and runs the action: the person is talking to
		 * what the pane shows. Only read when `verbatim` is set
		 */
		direct: z.boolean().optional(),
		/** Asked when a request leaves it out; the words said next are its value */
		question: z.string().optional(),
		/**
		 * A short name for the words of this other param, which a model writes once they are all there. Never
		 * asked for, never taken from the request itself
		 */
		names: z.string().min(1).optional(),
	}),
	z.object({
		type: z.literal('number'),
		min: z.number().optional(),
		max: z.number().optional(),
		description: z.string().optional(),
	}),
	z.object({ type: z.literal('entity'), description: z.string().optional() }),
]);
export type ActionParam = z.infer<typeof actionParamSchema>;

export const isVerbatim = (param: ActionParam): boolean =>
	param.type === 'text' && param.verbatim === true;

export const placementSchema = z.enum(['replace', 'beside', 'new']);
export type Placement = z.infer<typeof placementSchema>;

/** The `group` of the action that opens anything by its name: against "go back to" one of them, it is one request. */
export const OPEN_BY_NAME = 'open-by-name';

/** Reserved target: closes the pane the action belongs to. */
export const CLOSE_TOOL = '@close';

export const actionSpecSchema = z.object({
	id: z.string().min(1),
	/** Said or shown as-is; also what a request is matched against */
	label: z.string().min(1),
	/** Words for matching only, never on a chip: "row 3", "opens the form". A request is matched against `label (hint)` */
	hint: z.string().optional(),
	tool: z.string().min(1),
	placement: placementSchema,
	args: argsSchema,
	params: z.record(z.string(), actionParamSchema),
	confirm: z.string().optional(),
	destructive: z.boolean().optional(),
	/** Offered as a suggestion chip; false for generic or per-row duplicates */
	suggest: z.boolean().optional(),
	/**
	 * What asks for it, in so many words ("new task", "create a task"): a request that says none of these never
	 * runs it, however alike it sounds
	 */
	said: z.array(z.string().min(1)).min(1).optional(),
	/** Its phrases are said with no word but a sound between theirs: "tell setup", never "tell the setup script" */
	isSaidWhole: z.boolean().optional(),
	/**
	 * What it does, when its tool alone does not say: two likely actions of one group are never asked about.
	 * Its tool when left out
	 */
	group: z.string().min(1).optional(),
	/**
	 * A request that is one of these and nothing else runs it at once, with no model asked: only the person's
	 * own words, once they are final. `isOnly`: nothing else ever picks it by voice
	 */
	exact: z
		.object({ words: z.array(z.string().min(1)).min(1), isOnly: z.boolean().optional() })
		.optional(),
	/** Its pane is a question as it opens: a bare yes or no right after answers with this action */
	reply: z.enum(['yes', 'no']).optional(),
});
export type ActionSpec = z.infer<typeof actionSpecSchema>;

/**
 * The action's verbatim text params nothing has set yet: each takes the person's own words, so the action
 * cannot run from a click and nothing may reword them.
 */
export const unboundVerbatimOf = (action: ActionSpec): string[] =>
	Object.entries(action.params)
		.filter(([name, param]) => isVerbatim(param) && !(name in action.args))
		.map(([name]) => name);

const DEFAULT_WORDS: DictationWords = { start: 'input', send: 'send', cancel: 'cancel' };

const wordOr = (word: string | undefined, fallback: string): string => word?.trim() || fallback;

/** The words of a param, when it is dictated. */
const dictationWordsOf = (param: ActionParam | undefined): DictationWords | null => {
	if (param?.type !== 'text' || !param.dictate) {
		return null;
	}

	if (param.dictate === true) {
		return DEFAULT_WORDS;
	}

	return {
		start: wordOr(param.dictate.start, DEFAULT_WORDS.start),
		send: wordOr(param.dictate.send, DEFAULT_WORDS.send),
		cancel: wordOr(param.dictate.cancel, DEFAULT_WORDS.cancel),
	};
};

/**
 * The param a dictation fills and its words, when the action has one: a verbatim text marked `dictate` that
 * nothing has set yet. Clicking such an action, or saying its start word, starts dictation.
 */
export const dictationOf = (
	action: ActionSpec,
): { field: string; words: DictationWords } | null => {
	for (const field of unboundVerbatimOf(action)) {
		const words = dictationWordsOf(action.params[field]);

		if (words) {
			return { field, words };
		}
	}

	return null;
};

export const dictatedParamOf = (action: ActionSpec): string | null =>
	dictationOf(action)?.field ?? null;

/**
 * The param speech goes to when it is no other request, when the action takes any. An action that asks first
 * never does: a sentence nobody meant as a command would leave a question open.
 */
export const directParamOf = (action: ActionSpec): string | null => {
	if (action.confirm) {
		return null;
	}

	const field = unboundVerbatimOf(action).find((name) => {
		const param = action.params[name];

		return param?.type === 'text' && param.direct === true;
	});

	return field ?? null;
};

/** `label` is what a request is matched against ("Kofi Mensah (row 3)"); `spoken` is how a confirmation names it ("Kofi Mensah"). */
export const entitySchema = z.object({
	id: z.string(),
	label: z.string(),
	spoken: z.string().optional(),
});
export type Entity = z.infer<typeof entitySchema>;

export const toolRefSchema = z.object({ tool: z.string(), args: argsSchema });
export type ToolRef = z.infer<typeof toolRefSchema>;

/**
 * `urgent` goes first in line and is not held by a waiting confirmation, but never interrupts anyone talking;
 * `low` is dropped if it finds no quiet moment within 30s, the others within 5 minutes.
 */
export const announcePrioritySchema = z.enum(['urgent', 'normal', 'low']);
export type AnnouncePriority = z.infer<typeof announcePrioritySchema>;

/**
 * Speech nobody asked for: crew's news of a finished turn.
 * `id` makes a resend harmless; `open` is what "open it" right after shows.
 */
export const announcementSchema = z.object({
	id: z.string().min(1).max(200),
	text: z.string().min(1).max(300),
	priority: announcePrioritySchema,
	open: toolRefSchema.optional(),
});
export type Announcement = z.infer<typeof announcementSchema>;

export const paneSizeSchema = z.enum(['wide', 'narrow']);
export type PaneSize = z.infer<typeof paneSizeSchema>;

/** A pane's text keeps its newest part up to here: a long transcript's last few pages */
export const MAX_PANE_TEXT = 16000;

/** What the voice is told of a pane beyond its context: a few short lines, never a transcript */
export const MAX_OBSERVED_LINES = 8;
export const MAX_OBSERVED_CHARS = 400;

/** What a view tool tells the server; the full data stays in the browser, cached under the result id. */
export const paneResultSchema = z.object({
	title: z.string(),
	/** How people say it: "the admins", used for "go back to …" */
	spokenTitle: z.string(),
	subtitle: z.string(),
	summary: z.string(),
	speech: z.string(),
	size: paneSizeSchema,
	context: jsonSchema,
	entities: z.array(entitySchema),
	actions: z.array(actionSpecSchema),
	/** Open this instead, in the same place: a search with exactly one match opens the profile */
	redirect: toolRefSchema.optional(),
	/**
	 * What the pane holds as plain text (a transcript, a log), newest last: read only to answer a question about
	 * the pane, never to choose an action
	 */
	text: z.string().max(MAX_PANE_TEXT).optional(),
	/**
	 * What lately went on in the pane, newest last, for the voice to talk about it. Other people's words can be
	 * in it, so the models that choose an action or fill its values never read it (they read `context`, and
	 * `text` when asked about the pane)
	 */
	observed: z.array(z.string().max(MAX_OBSERVED_CHARS)).max(MAX_OBSERVED_LINES).optional(),
	/**
	 * While it is the big card nothing else is open to the person: what they say never means a root action, only
	 * what the panes offer. Clicks on a root still run it
	 */
	isAlone: z.boolean().optional(),
});
export type PaneResult = z.infer<typeof paneResultSchema>;

/** A pane described again from data it fetched itself. Never a redirect: only a load may send it elsewhere. */
export const reportedPaneSchema = z.object({
	paneId: z.string(),
	resultId: z.string(),
	result: paneResultSchema.omit({ redirect: true }),
});
export type ReportedPane = z.infer<typeof reportedPaneSchema>;

/** As many panes as one `report` carries: more than a screen ever shows at once */
export const MAX_REPORTED_PANES = 16;
/** A dictation stops taking words here: long enough for a page of instructions, short enough to send whole */
export const MAX_DICTATION_CHARS = 8000;

export const mutationResultSchema = z.discriminatedUnion('status', [
	z.object({
		status: z.literal('done'),
		speech: z.string(),
		toast: z.string().optional(),
		/** Reverses this change; carries the version the mutation produced */
		undo: toolRefSchema.optional(),
		/** Replace the source pane with this view, e.g. the form becomes the new user's profile */
		open: toolRefSchema.optional(),
		/** Nothing to take back, a page opened in a new tab: undo passes over it to the step before */
		isStepless: z.boolean().optional(),
		/** What it changed reaches the cards by itself: none is read again, so a click on its way still holds */
		keepsScreen: z.boolean().optional(),
	}),
	z.object({ status: z.literal('conflict'), speech: z.string() }),
	z.object({
		status: z.literal('invalid'),
		speech: z.string(),
		errors: z.record(z.string(), z.string()),
	}),
]);
export type MutationResult = z.infer<typeof mutationResultSchema>;

export const toolRunResultSchema = z.discriminatedUnion('kind', [
	z.object({ kind: z.literal('view'), result: paneResultSchema }),
	z.object({ kind: z.literal('mutation'), result: mutationResultSchema }),
]);
export type ToolRunResult = z.infer<typeof toolRunResultSchema>;

export const toolKindSchema = z.enum(['view', 'mutation']);
export type ToolKind = z.infer<typeof toolKindSchema>;

export const manifestSchema = z.object({
	tools: z.array(
		z.object({
			name: z.string().min(1),
			kind: toolKindSchema,
			/** Side panes of the same slot replace each other; defaults to the tool name */
			slot: z.string().optional(),
		}),
	),
	roots: z.array(actionSpecSchema),
});
export type Manifest = z.infer<typeof manifestSchema>;

export const toolErrorCodeSchema = z.enum([
	'UNKNOWN_TOOL',
	'INVALID_ARGS',
	'LOAD_FAILED',
	'TIMEOUT',
	'LINK_CLOSED',
	'DEADLINE_PASSED',
	/** The tool returned something the protocol refuses: a bug in the tool, never retried */
	'INVALID_RESULT',
]);
export type ToolErrorCode = z.infer<typeof toolErrorCodeSchema>;

export const sourceSchema = z.enum(['transcript', 'typed', 'click', 'model_request']);
export type TurnSource = z.infer<typeof sourceSchema>;

export const clientMessageSchema = z.discriminatedUnion('type', [
	z.object({ type: z.literal('hello'), protocolVersion: z.number(), manifest: manifestSchema }),
	z.object({
		type: z.literal('tool_result'),
		requestId: z.string(),
		outcome: z.discriminatedUnion('ok', [
			z.object({ ok: z.literal(true), result: toolRunResultSchema }),
			z.object({
				ok: z.literal(false),
				error: z.object({ code: toolErrorCodeSchema, message: z.string() }),
			}),
		]),
	}),
	z.object({
		type: z.literal('run_action'),
		paneId: z.string(),
		resultId: z.string(),
		actionId: z.string(),
		args: argsSchema.optional(),
		/**
		 * Clicked outside the pane (the sidebar), on what every big card offers alike: it holds though the pane
		 * reloaded meanwhile or another took its place
		 */
		isOnAnyCard: z.boolean().optional(),
	}),
	/** Names the confirmation it answers: a yes never lands on a different one that replaced it */
	z.object({ type: z.literal('confirm'), answer: z.enum(['yes', 'no']), pendingId: z.string() }),
	z.object({ type: z.literal('focus'), groupId: z.string() }),
	z.object({ type: z.literal('close'), paneId: z.string() }),
	/** From a toast: undo only if that toast's step is still the latest */
	z.object({ type: z.literal('undo'), historyDepth: z.number().optional() }),
	/** The Open button on an announcement's toast; refused once newer news replaced its target */
	z.object({ type: z.literal('open_announced'), announcementId: z.string() }),
	/**
	 * Panes that fetch for themselves, described again from their fresh data: each swaps that pane's result
	 * without running its tool. Refused per pane once the result it names was replaced
	 */
	z.object({
		type: z.literal('report'),
		panes: z.array(reportedPaneSchema).min(1).max(MAX_REPORTED_PANES),
	}),
	/** A chip clicked: runs the way a click does, refused once what it was made for has changed */
	z.object({
		type: z.literal('run_suggestion'),
		key: z.string(),
		stamp: z.string().nullable(),
	}),
	z.object({
		type: z.literal('say'),
		text: z.string().min(1).max(500),
		source: z.enum(['typed', 'click']),
	}),
	/**
	 * The buttons and the text box of a dictation: send it, drop it, or replace its text with what the person
	 * typed over it. Ignored when nothing is being dictated
	 */
	z.object({
		type: z.literal('dictation'),
		op: z.enum(['send', 'cancel', 'set']),
		/** With `set`: the whole text, as the person edited it */
		text: z.string().max(MAX_DICTATION_CHARS).optional(),
	}),
	/** "Listen", clicked */
	z.object({ type: z.literal('listen') }),
	z.object({
		type: z.literal('voice'),
		on: z.boolean(),
		/** The mic turned it on to write one message: nothing heard outside that dictation is acted on */
		isForDictation: z.boolean().optional(),
	}),
	z.object({
		type: z.literal('position'),
		message_index: z.number(),
		played_s: z.number(),
		done: z.boolean(),
	}),
	/** The tab came on screen: news goes to the one looked at last */
	z.object({ type: z.literal('seen') }),
	/**
	 * The page is on its device's screen, said again every 5 s while it is, or no longer is. Not `seen`:
	 * that one says where the person was last, and a page left open would keep taking the news
	 */
	z.object({ type: z.literal('on_screen'), on: z.boolean() }),
]);
export type ClientMessage = z.infer<typeof clientMessageSchema>;

export const viewPaneSchema = z.object({
	id: z.string(),
	tool: z.string(),
	args: argsSchema,
	resultId: z.string(),
	title: z.string(),
	subtitle: z.string(),
	summary: z.string(),
	// Display-only fields read tolerantly: a value added later shows as the default, never drops the frame
	size: paneSizeSchema.catch('wide'),
	stale: z.boolean(),
	/** Set while a confirmation for this pane waits for a yes */
	confirm: z.string().nullable(),
	confirmDestructive: z.boolean(),
	/** Per-field problems from the last save this pane ran (an invalid mutation result), shown on its form */
	errors: z.record(z.string(), z.string()).optional(),
});
export type ViewPane = z.infer<typeof viewPaneSchema>;

export const suggestionSchema = z.object({
	label: z.string(),
	/** The candidate it runs as when clicked (`run_suggestion`); the label is what to say instead */
	key: z.string(),
	/** What it was made for: a pane's result, the active pane, the waiting confirmation; null when nothing */
	stamp: z.string().nullable(),
	from: z.enum(['pane', 'workspace', 'root']).catch('workspace'),
	placement: z.string(),
	destructive: z.boolean(),
});
export type Suggestion = z.infer<typeof suggestionSchema>;

/**
 * A dictation in progress: speech goes into this field word for word, nothing is picked and nothing is said
 * back, so the layout has to show it. `text` is what was taken so far; the words still being heard are the
 * turn's `heard`.
 */
export const captureSchema = z.object({
	paneId: z.string(),
	actionId: z.string(),
	/** The param of the action the text fills */
	field: z.string(),
	/** The action's label, to name what is being dictated ("Message the session") */
	label: z.string(),
	text: z.string(),
	/** Its words, for the layout to say what sends and what cancels */
	words: dictationWordsSchema.optional(),
});
export type Capture = z.infer<typeof captureSchema>;

/** What the browser renders: groups[0] is the centre, the rest orbit in recency order. */
export const workspaceViewSchema = z.object({
	groups: z.array(z.object({ id: z.string(), title: z.string(), panes: z.array(viewPaneSchema) })),
	active: z.string().nullable(),
	pendingLabel: z.string().nullable(),
	pendingId: z.string().nullable(),
	/** True whenever there is history: an irreversible step still answers, with the reason */
	canUndo: z.boolean(),
	/** Grows with every recorded step; a toast's Undo only applies while it is unchanged */
	historyDepth: z.number(),
	suggestions: z.array(suggestionSchema),
	/** Set while a dictation runs */
	capture: captureSchema.nullable().catch(null).default(null),
	/** "Stop listening" was said: voice is on, and only "listen" is heard */
	isPaused: z.boolean().optional(),
});
export type WorkspaceView = z.infer<typeof workspaceViewSchema>;

export const turnPhaseSchema = z.enum(['listening', 'thinking', 'speaking', 'idle']);
export type TurnPhase = z.infer<typeof turnPhaseSchema>;

export const serverMessageSchema = z.discriminatedUnion('type', [
	z.object({ type: z.literal('welcome'), sessionId: z.string() }),
	z.object({
		type: z.literal('state'),
		view: workspaceViewSchema,
		/** Result ids the server can still show (live view and undo history); evict the rest */
		retain: z.array(z.string()),
		turnId: z.string().nullable(),
	}),
	z.object({
		type: z.literal('run_tool'),
		requestId: z.string(),
		turnId: z.string().nullable(),
		resultId: z.string(),
		tool: z.string(),
		args: argsSchema,
	}),
	z.object({
		type: z.literal('turn'),
		turnId: z.string(),
		phase: turnPhaseSchema.catch('idle'),
		heard: z.string(),
		reply: z.string(),
		via: sourceSchema.catch('typed'),
		call: z.string(),
	}),
	z.object({
		type: z.literal('toast'),
		id: z.string(),
		text: z.string(),
		undoable: z.boolean(),
		historyDepth: z.number(),
	}),
	/** Shown whether or not voice is on; `openLabel` is the chip that opens its target, when it has one */
	z.object({
		type: z.literal('announce'),
		id: z.string(),
		text: z.string(),
		priority: announcePrioritySchema.catch('normal'),
		openLabel: z.string().nullable(),
	}),
	z.object({
		type: z.literal('voice_status'),
		status: z.enum(['connecting', 'on', 'off', 'error']),
		message: z.string(),
		/** The error is a key's: the page links to where it is set */
		isKeyProblem: z.boolean().optional(),
	}),
	/** Words that were to run an action and did not: its bound args name what they were for, so the page keeps them */
	z.object({ type: z.literal('unsent'), args: argsSchema, text: z.string() }),
	z.object({ type: z.literal('voice_audio'), messageIndex: z.number(), audio: z.string() }),
	z.object({ type: z.literal('voice_cancel'), messageIndex: z.number() }),
	z.object({ type: z.literal('voice_end'), messageIndex: z.number() }),
	z.object({ type: z.literal('error'), code: z.string(), message: z.string() }),
]);
export type ServerMessage = z.infer<typeof serverMessageSchema>;
