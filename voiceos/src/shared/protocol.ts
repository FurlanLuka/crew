// Shared by the server and the browser: every type here must stay serializable.

import type { TaskInfo, TaskStatus, ToolInfo, ToolWhere } from './tasks.js';

export type SessionStatus = 'stopped' | 'starting' | 'idle' | 'running' | 'blocked';

// A user item's isApproval: Voice OS's retry of a call the developer allowed once; still the turn's
// opening words. Its attachments: the files that went with these words.
export type StreamItem = {
	id: string;
	at: number;
} & ( // from: another session's label, when its words came from that session (a tell), not the developer.
	| { kind: 'user'; text: string; isApproval?: true; attachments?: Attachment[]; from?: string }
	// spoken: the line the session wrote to be said aloud, when the message opened with one.
	| { kind: 'text'; text: string; spoken?: string }
	// toolUseId: the call's own id, so the row of an Agent call can open its sub-agent's transcript.
	| { kind: 'tool'; name: string; summary: string; toolUseId?: string }
	| { kind: 'tool_result'; ok: boolean; summary: string }
	| { kind: 'diff'; filePath: string; lines: string[] }
	| { kind: 'notice'; text: string }
	// An image the session showed: its name in Voice OS's media folder, loaded through /media.
	| { kind: 'image'; name: string; alt: string }
	// A document or artifact the session made or linked (claude.ai, Google Docs, Notion).
	| { kind: 'doc'; url: string; title: string }
	// A question answered by a fork of the session while it worked, beside its turn.
	| {
			kind: 'aside';
			question: string;
			answer: string | null;
			status: AsideStatus;
			// Voice OS context that came with the question: the fork reads it, and so does the turn it may become.
			note?: string;
	  }
	// This session asked another, asked a secret of it, or opened a task for a workstream: the
	// exchange lives here, where its answer is. The asked session shows it as a PeerRun in its side panel, never in its conversation.
	| {
			kind: 'session_ask';
			requestId: string;
			request: PeerRequestKind;
			// The other session's label.
			peer: string;
			// The other session's full ref: its PeerRun holds the copy's steps. Absent when no session
			// was found by that name.
			peerRef?: string;
			// When it settled: an answer says how long the copy took.
			settledAt?: number;
			text: string;
			status: PeerRequestStatus;
			// The answer, or why it was refused or failed.
			answer?: string;
			files?: Attachment[];
			// What the copy that answered read.
			read?: string[];
	  }
);

// ask: answered by a read-only copy of the other session (a workstream's main session).
// secret: a value or file copied into a private temp file, only with the developer's OK.
// task: a task opened for a workstream (the open_task tool), which waits there.
export type PeerRequestKind = 'ask' | 'secret' | 'task';
export type PeerRequestStatus = 'asking' | 'answered' | 'waiting_ok' | 'refused' | 'failed';

export interface PeerRequest {
	id: string;
	kind: PeerRequestKind;
	from: string;
	to: string;
	at: number;
}

// What another session's copy reported back for an ask.
export type PeerForkStatus = 'answered' | 'needs_work' | 'failed';

// What a sub-agent said or did, as the session's own stream lines are kept.
export type SubagentItem = Extract<StreamItem, { kind: 'text' | 'tool' | 'tool_result' }>;
export type SubagentItemContent = SubagentItem extends infer Item
	? Item extends unknown
		? Omit<Item, 'id' | 'at'>
		: never
	: never;

// A sub-agent's transcript, kept after it ends. It runs while its taskId is in Session.subagents.
export interface SubagentRun {
	taskId: string;
	// The Agent call that started it: its row in the session's history opens this transcript.
	toolUseId: string | null;
	agentType: string | null;
	description: string;
	startedAt: number;
	items: SubagentItem[];
}

// Another session's ask or secret request, as the asked session shows it: a row in its side panel
// whose steps (a read-only copy's Read, Grep and Glob) open like a sub-agent's. Its conversation never
// saw it. Kept in memory only.
export interface PeerRun {
	requestId: string;
	kind: 'ask' | 'secret';
	fromRef: string;
	fromLabel: string;
	// The question, or the secret's name.
	text: string;
	status: PeerRequestStatus;
	startedAt: number;
	settledAt: number | null;
	// The copy's latest tool call; null until it makes one, and once it settles.
	step: string | null;
	items: SubagentItem[];
	answer: string | null;
}

export type AsideStatus = 'asking' | 'answered' | 'queued' | 'failed';

export interface Subagent {
	taskId: string;
	agentType: string | null;
	description: string;
	startedAt: number;
	// Its latest tool call, as a short line; null until it makes one.
	step: string | null;
	// A background agent outlives the turn that started it.
	isBackground: boolean;
}

export type GuardedCommand = 'clear' | 'compact';

// A file the developer attached (pasted, dropped or picked), stored on the server by content:
// id is `<sha16>/<safe name>`, which every machine's store resolves to its own path. mediaName: an
// image's copy in the media folder, for its thumbnail.
export interface Attachment {
	id: string;
	name: string;
	kind: 'image' | 'file';
	bytes: number;
	mediaName?: string;
}

// The most files waiting on one session, and the biggest one.
export const MAX_ATTACHMENTS = 10;
export const MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024;
export const TOO_BIG_REASON = `over ${MAX_ATTACHMENT_BYTES / (1024 * 1024)} MB`;

export interface QueuedMessage {
	id: string;
	text: string;
	at: number;
	// Voice OS context for that Claude alone, never shown as the developer's words.
	note?: string;
	// Voice OS's own words (a denied call's retry), not the developer's: "send them all now" leaves it.
	isRetry?: true;
	// The files that go with these words.
	attachments?: Attachment[];
	// Voice OS's own information (a task's hand-over), labelled with where it is from: never the
	// developer's words.
	info?: string;
}

export interface QuestionOption {
	label: string;
	description?: string;
}

export interface Question {
	question: string;
	header?: string;
	options: QuestionOption[];
	multiSelect: boolean;
}

export type PermissionSuggestion = Record<string, unknown>;

export type PendingAsk = { id: string; ref: string; at: number } & (
	| {
			kind: 'permission';
			toolName: string;
			summary: string;
			input: Record<string, unknown>;
			suggestions: PermissionSuggestion[];
	  }
	| {
			kind: 'question';
			input: Record<string, unknown>;
			questions: Question[];
			// Answered so far, by question text: several questions are answered one at a time.
			answers?: Record<string, string>;
	  }
	| { kind: 'plan'; input: Record<string, unknown>; plan: string }
	// Voice OS's own: a /clear or /compact held until the developer says yes. The SDK knows nothing of it.
	| { kind: 'command'; command: GuardedCommand; text: string }
	// Voice OS's own: an instruction that would change a working session's course, held until the
	// developer says whether to stop that work (target: the turn to stop) and switch to it.
	| {
			kind: 'redirect';
			text: string;
			note?: string;
			target: string | null;
			attachments?: Attachment[];
	  }
	// Voice OS's own, for another session (ref: the session that asked; to: the one that has it): a
	// secret it wants copied.
	| {
			kind: 'secret';
			to: string;
			fromLabel: string;
			toLabel: string;
			// An env variable name or a file path in that session's folders.
			what: string;
			requestId: string;
	  }
);

export type HeldAsk = Extract<PendingAsk, { kind: 'command' | 'redirect' | 'secret' }>;
export type PeerAsk = Extract<PendingAsk, { kind: 'secret' }>;
export type SdkAsk = Exclude<PendingAsk, HeldAsk>;

export const isPeerAsk = (ask: PendingAsk): ask is PeerAsk => ask.kind === 'secret';

export const isHeldAsk = (ask: PendingAsk): ask is HeldAsk =>
	ask.kind === 'command' || ask.kind === 'redirect' || isPeerAsk(ask);

export const isSdkAsk = (ask: PendingAsk): ask is SdkAsk => !isHeldAsk(ask);

// A held command lapses, so a stray "yes" much later clears nothing.
export const COMMAND_TTL_MS = 2 * 60_000;

export interface Denial {
	id: string;
	ref: string;
	toolName: string;
	summary: string;
	at: number;
}

export interface NeedsUser {
	text: string;
	at: number;
}

export interface AllowOnce {
	toolName: string;
	summary: string;
	// Asks already open when it was given: answering one of them does not use it up.
	earlierAskIds: string[];
}

export interface Session {
	ref: string;
	label: string;
	branch: string;
	cwd: string;
	dirs: string[];
	// The setup session (crew setup, cwd home): not the active set. The name is on the wire to remotes.
	isPinned: boolean;
	// A plain Claude session (crew chat): no worktree, no crew orientation, no dev servers.
	isChat?: true;
	// The name it was given when made (crew chat add --name).
	chatName?: string;
	// The workstream's folder and whether it has no repos (WorktreeInfo); a task's are its
	// workstream's.
	root?: string;
	isRepoless?: true;
	status: SessionStatus;
	queue: QueuedMessage[];
	stream: StreamItem[];
	draft: string;
	needsUser: NeedsUser | null;
	// "Allow it" after auto mode blocked a call: that one call, retried, is approved without asking.
	allowOnce: AllowOnce | null;
	costUsd: number;
	error: string | null;
	// No message sent to it since it started: the next one is its first (see buildSessionNote in state/delivery.ts).
	isFresh: boolean;
	// Its last few messages, oldest first: the last is what a reply answers (the tab's news).
	requests: { text: string; at: number }[];
	subagents: Subagent[];
	// The last few sub-agents' transcripts, newest last: running ones and ended ones.
	subagentRuns: SubagentRun[];
	// Other sessions' asks and secret requests of this one, newest last.
	peerRuns: PeerRun[];
	// A task stopped to be closed: crew closes it once its claim is released (task_released).
	closeWhenReleased?: true;
	// Which message the running turn is working on: a redirect replaces it.
	currentSendId: string | null;
	// Asks, secret requests and tasks this session made during its running turn: a few at most.
	peerRequestsInTurn: number;
	// When its context compaction began; null when none runs. The SDK reports no progress.
	compactingSince: number | null;
	// How full its context is, as Claude Code last reported it; null before the first reading and
	// right after a clear.
	context: ContextUsage | null;
	// The model it runs on, as Claude Code reports it (an id, "claude-opus-5-5[1m]"); null before its
	// first report.
	model: string | null;
	// The last turn this session reported (remote sessions only): a reconnect reports a newer one once.
	lastTurnId: string | null;
	// Its slash commands as Claude Code lists them (built-ins usable here, skills, plugin and project
	// commands), for the box's "/" menu; absent until it has started once. Not persisted.
	commands?: SessionCommand[];
	// The models its Claude Code offers, as /model lists them, for the model chip's menu; absent until
	// it has started once. Not persisted.
	models?: SessionModel[];
}

export interface SessionCommand {
	name: string;
	description: string;
	argumentHint: string;
}

export interface SessionModel {
	// What set_model sends: an alias ("opus", "default") or a full id.
	id: string;
	// The full id an alias runs on ("claude-opus-5-5"), to match what the session reports.
	resolved?: string;
	name: string;
	description: string;
}

// active: the developer's active sessions, across machines (home). activate: every worktree to
// activate, on every machine or one (LOCAL_MACHINE for this Mac). settings: Voice OS's own.
// A session's from: opened from Active, so its tabs are the active sessions and Esc goes back there.
export type View =
	| { kind: 'active' }
	| { kind: 'session'; ref: string; from?: 'active' }
	| { kind: 'activate'; machine?: string }
	| { kind: 'settings' };

// Another machine whose sessions this Voice OS drives, as machines.json keeps it.
export interface MachineConfig {
	// Prefixes its sessions' refs ("vm1:store-front/wrk1"); from the SSH host (machineIdFor).
	id: string;
	host: string;
	// What the developer calls it ("build box"); shown.
	name: string;
}

// syncing: connected, its snapshot being applied; nothing is sent to it until that is done.
export type MachineStatus = 'connecting' | 'syncing' | 'connected' | 'unreachable' | 'error';

export interface Machine extends MachineConfig {
	status: MachineStatus;
	// Why it is unreachable or failed, for the card and the developer ("run ssh vm1 once").
	detail: string | null;
	since: number;
}

export interface Limits {
	fiveHour: number | null;
	sevenDay: number | null;
	resetsAt: number | null;
}

// The most text one message carries: the gateway refuses more, so the page never sends it.
export const MAX_TEXT_CHARS = 20_000;

// Tokens in a session's context and the model's window they are measured against; compactAt is
// where Claude Code compacts on its own, when it does.
export interface ContextUsage {
	used: number;
	max: number;
	compactAt?: number;
}

// A session's permission mode, as the developer picks it (the chip, /mode). Each is a Claude
// Code mode: Auto its classifier, Plan plans only, Ask brings every permission to the developer,
// Skip runs everything unchecked. Absent from State.modes is Auto.
export const SESSION_MODES = ['auto', 'plan', 'ask', 'skip'] as const;
export type SessionMode = (typeof SESSION_MODES)[number];
// The mode Claude Code runs: what a SessionMode is on the wire to a worker.
export type SdkMode = 'auto' | 'plan' | 'default' | 'bypassPermissions';

// A group of active sessions in the top bar: one chip, in its own colour, until it is opened.
export const GROUP_COLORS = ['blue', 'violet', 'pink', 'teal', 'sand', 'slate'] as const;
export type GroupColor = (typeof GROUP_COLORS)[number];

export interface SessionGroup {
	id: string;
	name: string;
	color: GroupColor;
	// In the active set's order, one block there (state/groups.ts keeps them together).
	refs: string[];
}

export interface SessionModeEntry {
	mode: SessionMode;
	// The mode before Plan: what an approved plan returns to.
	beforePlan?: SessionMode;
}

// A model the box's /model may name: an alias or a full id ("opus", "claude-opus-5-5[1m]"). The page
// checks it before sending, the gateway again.
export const MODEL_ID_PATTERN = /^[\w.\-[\]]{1,80}$/;

export interface Setup {
	missing: string[];
}

export type DevServerState = 'running' | 'died' | 'not listening' | 'starting';

export interface DevServer {
	name: string;
	port: number;
	url: string | null;
	// crew reports alive/listening; "starting" is Voice OS's own word for a start it is still watching.
	state: DevServerState;
	detail: string | null;
}

export interface DevOffer {
	ref: string;
	servers: string[];
	at: number;
}

// Only the newest offer counts, and it goes stale: a Fix clicked on an old one fixes nothing.
export const OFFER_TTL_MS = 2 * 60_000;

export const isOfferFresh = (offer: DevOffer | null, now: number): offer is DevOffer =>
	offer !== null && now - offer.at <= OFFER_TTL_MS;

export interface State {
	seq: number;
	// Asks and secret copies between sessions still in flight: what a settle or expiry is matched to.
	peerRequests: PeerRequest[];
	sessions: Record<string, Session>;
	order: string[];
	view: View;
	focus: string | null;
	asks: PendingAsk[];
	denials: Denial[];
	limits: Limits;
	setup: Setup;
	devServers: Record<string, DevServer[]>;
	devStarting: string[];
	devOffer: DevOffer | null;
	// Other machines, by id. Empty: Voice OS drives this Mac alone, as before machines existed.
	machines: Record<string, Machine>;
	// What the last change to the machines could not do (an add or remove refused, machines.json not
	// saved), shown on the page until dismissed; null when nothing went wrong.
	machineNotice: string | null;
	// Active session refs, in the order activated, from any machine; read through shared/active.ts.
	// An active ref outlives its session (a machine out of reach): it starts when it is back.
	active: string[];
	// The developer's own names for sessions, by full ref; Voice OS's alone, crew never sees them.
	names: Record<string, string>;
	// The top bar's groups, and the one open (the bar shows only it); kept across restarts (groups.json).
	groups: SessionGroup[];
	openGroup: string | null;
	// Each session's permission mode the developer picked, by full ref; absent is Auto. Kept across
	// restarts (modes.json).
	modes: Record<string, SessionModeEntry>;
	// Files attached to a session, waiting for the next words that reach it.
	// Not kept across restarts.
	attachments: Record<string, Attachment[]>;
	// This Mac went through Set up's first run, or skipped it: it never opens again, even with no
	// worktree. Kept across restarts.
	onboarded: boolean;
	// Activations of worktrees crew has made but Voice OS has not listed yet (Set up's "Open in
	// Chat" right after creating one): applied when a worktrees list has them, dropped after a while.
	pendingActivations: PendingActivation[];
	// Each workstream's tasks as crew last listed them (crew task ls --json on its machine), by the
	// workstream's full ref; a task's session is <ref>#<n>. Closed ones are kept while recent or
	// while a report from them is owed elsewhere.
	tasks: Record<string, TaskInfo[]>;
	// This machine's saved prompts (crew tool ls --json).
	tools: ToolInfo[];
	// Reports from a closed task on one machine to a workstream on another, on their way (keys of
	// shared/tasks.ts readPendingReport): a listing that still shows one pending sends nothing twice.
	reportsInFlight: { key: string; at: number }[];
	// Each handed task's hand-over already given to its main session: the task's full ref → its
	// handed time then. A listing with a newer one delivers it (from the page, a task's tool or the
	// CLI alike). null until loaded (hands.json): nothing is delivered twice across a restart.
	handsDelivered: Record<string, string> | null;
	// What 8.0 changed, shown once on its first start (memory/upgrade-notice.ts); null once read.
	upgradeNotice: string | null;
}

export interface PendingActivation {
	ref: string;
	at: number;
	isOpening: boolean;
}

export type PermissionDecision = 'allow' | 'always' | 'deny';

export type Action =
	// Clicks dispatch exactly these, which keeps every browser in sync.
	// note: set only by the server; the gateway schema drops it from clients.
	// aside: a question a running session answers beside its work ("by the way").
	| { type: 'send'; ref: string; text: string; note?: string; aside?: boolean }
	| { type: 'cancel_queued'; ref: string; queuedId: string }
	// The page's Send now: the queued words cut the running work and go first.
	| { type: 'promote_queued'; ref: string; queuedId: string }
	// Send all now: every queued message of the developer's goes now, merged into one, in order.
	| { type: 'promote_all_queued'; ref: string }
	// A file taken off a session before any words took it (the chip's ✕).
	| { type: 'attachment_removed'; ref: string; id: string }
	// The box's /reload-plugins and /reload-skills; force: apply even when it costs the cached context.
	| { type: 'reload_session'; ref: string; kind: 'plugins' | 'skills'; force?: true }
	// The box's /model: the session's model, switched without a restart.
	| { type: 'set_model'; ref: string; model: string }
	// The chip or /mode: the session's permission mode, kept until changed.
	| { type: 'set_mode'; ref: string; mode: SessionMode; by: 'page' }
	| { type: 'answer_permission'; askId: string; decision: PermissionDecision; message?: string }
	| { type: 'answer_question'; askId: string; answers: Record<string, string> }
	// The page's X on a question: Claude's AskUserQuestion is denied, saying the developer declined.
	| { type: 'decline_question'; askId: string }
	| { type: 'answer_plan'; askId: string; isApproved: boolean; message?: string }
	| { type: 'answer_command'; askId: string; isApproved: boolean }
	// message: words added to the answer ("yes, and use staging"; "no, do the seed script instead").
	| { type: 'answer_redirect'; askId: string; isApproved: boolean; message?: string }
	// Allow or refuse what another session asked for: work for a third session, or a secret copied.
	| { type: 'answer_peer'; askId: string; isApproved: boolean }
	| { type: 'switch_view'; view: View }
	// open: show it too (Set up's "Open in Chat"); a worktree Voice OS has not listed yet is held
	// until it has.
	| { type: 'activate'; ref: string; open?: true }
	| { type: 'deactivate'; ref: string }
	// A tab dragged (or moved with Alt+arrow) in the top bar: ref goes just before another active
	// ref, or to the end with null.
	| { type: 'move_active'; ref: string; before: string | null }
	// The top bar's groups. create_group: a tab dropped on a loose tab (refs: [that tab, the dropped one]).
	| { type: 'create_group'; refs: [string, string]; name: string; color: GroupColor }
	| { type: 'join_group'; id: string; ref: string }
	| { type: 'leave_group'; ref: string }
	| { type: 'update_group'; id: string; name?: string; color?: GroupColor }
	| { type: 'ungroup'; id: string }
	// null closes the open one.
	| { type: 'open_group'; id: string | null }
	// The whole group goes just before another active ref, or to the end with null.
	| { type: 'move_group'; id: string; before: string | null }
	| { type: 'interrupt'; ref: string }
	| { type: 'allow_denied'; denialId: string }
	| { type: 'dismiss_denial'; denialId: string }
	| { type: 'dev_start'; ref: string }
	| { type: 'dev_stop'; ref: string }
	| { type: 'dev_restart'; ref: string }
	| { type: 'fix_dev'; ref: string }
	// Fix these servers now, with no offer: the chat API names them itself (api/act.ts).
	| { type: 'fix_dev_servers'; ref: string; servers: string[] }
	| { type: 'dismiss_dev_offer' }
	| { type: 'add_machine'; host: string; name?: string }
	| { type: 'rename_machine'; id: string; name: string }
	| { type: 'remove_machine'; id: string }
	// The machines notice read (its ✕).
	| { type: 'dismiss_machine_notice' }
	// An empty name clears it: the session shows its crew label again.
	| { type: 'rename_session'; ref: string; name: string }
	// The first run finished or skipped, or crew already had worktrees (and loaded at boot).
	| { type: 'set_onboarded'; onboarded: boolean }
	// The page's debug note: saved to debug-notes.jsonl with what Voice OS showed (memory/debug-notes.ts).
	// ref: the session the note is about, when it is not the one Chat shows.
	| { type: 'save_debug_note'; text: string; ref?: string }
	| TaskAction;

// Tasks and tools from the page. Each runs one crew command on the workstream's machine; the next
// listing shows what it did, and a refusal is a notice on the workstream's main session.
//   task_add        {workstream, title, body?,  crew task add <ref> <title> --body=…, Not started;
//                    forkMain?}                 forkMain: --fork-main, its first run starts from
//                                               the main session's conversation, compacted
//   task_start      {ref: <ref>#<n>}            claims it (crew task start --owner) and starts its
//                                               session in the workstream folder; a limit refuses
//   task_stop       {ref}                       stops its session (crew task stop)
//   task_close      {ref}                       crew task close: copy trashed, branches decided,
//                                               its report delivered (another machine's by the main);
//                                               a running one is stopped first, closed once released
//   task_hand       {ref}                       crew task hand; the text goes to the main session
//                                               as information, never an instruction
//   task_reopen     {ref}                       crew task reopen
//   task_set_status {ref, status, summary?}     crew task set --status [--summary]
//   tool_run        {toolId, where, workstream} main: the prompt sent to the main session;
//                                               task: a new task with the prompt, started. Saves
//                                               where it ran as the tool's last.
//   tool_add        {name, prompt}              crew tool add
//   tool_set        {id, name?, prompt?}        crew tool set
//   tool_rm         {id}                        crew tool rm
//   dismiss_upgrade_notice {}                   the 8.0 notice read
export type TaskAction =
	| { type: 'task_add'; workstream: string; title: string; body?: string; forkMain?: true }
	| { type: 'task_start'; ref: string }
	| { type: 'task_stop'; ref: string }
	| { type: 'task_close'; ref: string }
	| { type: 'task_hand'; ref: string }
	| { type: 'task_reopen'; ref: string }
	| { type: 'task_set_status'; ref: string; status: TaskStatus; summary?: string }
	| { type: 'tool_run'; toolId: string; where: ToolWhere; workstream: string }
	| { type: 'tool_add'; name: string; prompt: string }
	| { type: 'tool_set'; id: string; name?: string; prompt?: string }
	| { type: 'tool_rm'; id: string }
	| { type: 'dismiss_upgrade_notice' };

export interface WorktreeInfo {
	ref: string;
	label: string;
	branch: string;
	cwd: string;
	dirs: string[];
	// The setup session; see Session.isPinned.
	isPinned: boolean;
	// A plain Claude session (crew chat): no worktree, no crew orientation, no dev servers.
	isChat?: true;
	// The name it was given when made (crew chat add --name): its given name unless Voice OS has one.
	chatName?: string;
	// The workstream's own folder (~/.crew/workspaces/<project>/<workstream>, or a folder
	// workstream's dir): where its task sessions start.
	root?: string;
	// A workstream with no repos: its tasks work in its folder, with no scratch copy to enter.
	isRepoless?: true;
	// Its tasks, as crew lists them on its machine. Moved into State.tasks, never kept on a Session.
	tasks?: TaskInfo[];
}

// What the reducer does with a task command's output (Observation crew_task_done).
export type CrewTaskNext =
	| { kind: 'none' }
	// A task was added for a tool run: start it (its ref is the first column crew printed).
	| { kind: 'start'; workstream: string; title: string; body: string }
	// crew task hand's text, queued to the workstream's main session as information.
	| { kind: 'hand'; to: string }
	// A report was left on the sender's machine: mark the closed task delivered on its own.
	| { kind: 'report_left'; origin: string; key: string }
	// The closed task is marked delivered: the report is done.
	| { kind: 'report_marked'; key: string }
	// A session's open_task call: its answer.
	| { kind: 'answer'; ref: string; id: string }
	// crew task close: a refusal is a notice on the task's workstream.
	| { kind: 'closed' };

export type Observation =
	// What the server observes: never sent by a client.
	| { type: 'worktrees'; worktrees: WorktreeInfo[] }
	// A file attached to a session, once the server has stored it (POST /api/attach).
	| { type: 'attachment_added'; ref: string; attachment: Attachment }
	// A session's slash commands, at its start and whenever Claude Code's list changes.
	| { type: 'commands_listed'; ref: string; commands: SessionCommand[] }
	| { type: 'models_listed'; ref: string; models: SessionModel[] }
	| { type: 'session_started'; ref: string }
	// How full its context is now: after each turn, a compaction, a clear, or a start.
	| { type: 'context_usage'; ref: string; used: number; max: number; compactAt?: number }
	// The model it runs on: at its start, after a /clear and after a switch.
	| { type: 'session_model'; ref: string; model: string }
	// A worker could not run the mode it was asked for (Skip as root: Claude Code refuses it); kept is
	// the mode it runs instead.
	| { type: 'mode_refused'; ref: string; mode: SdkMode; kept: SdkMode; reason: 'root' }
	| { type: 'turn_started'; ref: string }
	| { type: 'text_delta'; ref: string; text: string }
	| { type: 'assistant_text'; ref: string; text: string }
	| { type: 'tool'; ref: string; name: string; summary: string; toolUseId?: string }
	| { type: 'tool_result'; ref: string; ok: boolean; summary: string }
	| { type: 'diff'; ref: string; filePath: string; lines: string[] }
	| { type: 'image'; ref: string; name: string; alt: string }
	| { type: 'doc'; ref: string; url: string; title: string }
	// turnId: from a remote session, so a reconnect reports a turn once.
	| {
			type: 'turn_ended';
			ref: string;
			// The SDK's running total for the session's query (total_cost_usd), not this turn's cost.
			costUsd: number;
			text: string;
			// Claude Code ended the turn at the run's maxBudgetUsd.
			isBudgetSpent?: true;
			// The sends Claude Code still holds for later turns (queued_turn_count): 0 when none is left,
			// however many sends this turn answered.
			queuedSends?: number;
			// How many of Voice OS's sends this turn answered (user_message_uuids): one, or more when
			// Claude Code folded queued ones in. Absent from older producers.
			answeredSends?: number;
			turnId?: string;
	  }
	| { type: 'denied'; ref: string; toolName: string; summary: string }
	| { type: 'ask_opened'; ask: PendingAsk }
	| { type: 'ask_closed'; askId: string }
	| { type: 'worker_exited'; ref: string; error: string | null }
	| { type: 'limits'; limits: Limits }
	| { type: 'setup'; missing: string[] }
	// The view saved before a restart, put back without a word: nobody asked to look anywhere.
	| { type: 'restore_view'; view: View }
	| { type: 'history_restored'; ref: string; items: StreamItem[] }
	// isSettled: a start's watcher reached its verdict, or a routine look.
	| { type: 'dev_servers'; ref: string; servers: DevServer[]; isSettled: boolean }
	| { type: 'dev_offer'; offer: DevOffer }
	| {
			type: 'subagent_started';
			ref: string;
			taskId: string;
			agentType: string | null;
			description: string;
			isBackground: boolean;
			// The Agent call that started it (absent from an older remote).
			toolUseId?: string;
	  }
	| { type: 'subagent_step'; ref: string; taskId: string; step: string }
	// One line of a sub-agent's own conversation: what its transcript on the page shows.
	| { type: 'subagent_item'; ref: string; taskId: string; item: SubagentItemContent }
	| { type: 'subagent_backgrounded'; ref: string; taskId: string }
	| { type: 'subagent_ended'; ref: string; taskId: string }
	// A side question settled: answered, or handed back to the session's queue.
	| {
			type: 'aside_settled';
			ref: string;
			itemId: string;
			// Carried here too: the item may have left the stream by the time the answer comes.
			question: string;
			status: Exclude<AsideStatus, 'asking'>;
			answer: string | null;
			// The fork found the question means the current work should change: a switch, not a queue.
			isChangingWork?: boolean;
	  }
	// A session's tool asked another session, requested a secret from it, or opened a task (ref: the
	// asker). toMain: ask_main, the asker's own workstream's main session whatever session says.
	| {
			type: 'session_ask_requested';
			ref: string;
			id: string;
			kind: PeerRequestKind;
			// The other session (or for a task, the workstream; '' its own) as the asking Claude wrote it.
			session: string;
			// The question, the secret's name, or the task's title.
			text: string;
			files: Attachment[];
			toMain?: true;
			// A task's body.
			body?: string;
	  }
	// The copy of the asked session (ref) settled an ask.
	| {
			type: 'session_fork_settled';
			ref: string;
			id: string;
			status: PeerForkStatus;
			answer: string;
			files: Attachment[];
			read: string[];
	  }
	// One step of the copy answering an ask (ref: the asked session; id: the request), as it happens.
	| { type: 'session_fork_item'; ref: string; id: string; item: SubagentItemContent }
	// A secret the developer allowed was copied (or not) into a temp file on the asker's machine.
	| { type: 'secret_transferred'; ref: string; id: string; path: string | null; reason?: string }
	// /clear (or /reset, /new) started a new conversation in the same process.
	| { type: 'conversation_reset'; ref: string }
	// The session's context is being compacted (true), or that ended (false).
	| { type: 'compacting'; ref: string; isCompacting: boolean }
	| { type: 'session_notice'; ref: string; text: string }
	// This machine's tools as crew lists them.
	| { type: 'tools'; tools: ToolInfo[] }
	// What 8.0 changed, on its first start (memory/upgrade-notice.ts).
	| { type: 'upgrade_notice'; text: string }
	// A task or tool command ran (effect crew_task): what it printed, or why it failed. ref: the task
	// or workstream it was for (full ref); then: what the reducer does next with its output.
	| {
			type: 'crew_task_done';
			id: string;
			ref: string;
			ok: boolean;
			stdout: string;
			error: string | null;
			next: CrewTaskNext;
	  }
	// A task session handed its work over (its hand_over tool): the text goes to its main session.
	| { type: 'task_handed'; ref: string; text: string }
	// crew refused a task's start (a limit, a live run elsewhere): it does not run.
	| { type: 'task_start_refused'; ref: string; reason: string }
	// A task's claim was released (crew task stop ran, or gave up): a close waiting for it goes on.
	| { type: 'task_released'; ref: string }
	// A held /clear or /compact went unanswered for COMMAND_TTL_MS.
	| { type: 'command_expired'; askId: string }
	// A request between sessions, or the developer's Allow for one, ran out of time.
	| { type: 'peer_expired'; key: string }
	// machines.json as it now stands.
	| { type: 'machines'; machines: MachineConfig[] }
	| { type: 'machine_status'; id: string; status: MachineStatus; detail?: string | null }
	// A change to the machines did not make it into machines.json: crew's reason, for the page.
	| { type: 'machine_notice'; text: string }
	// A machine came back: what its snapshot says, applied as one step, then its
	// queues move again (remote/resync.ts plans the inputs).
	| { type: 'machine_resynced'; id: string; inputs: Observation[] }
	// The active set saved before a restart, merged with any activated since boot.
	| { type: 'active_loaded'; refs: string[] }
	// The names saved before a restart.
	| { type: 'names_loaded'; names: Record<string, string> }
	// The groups saved before a restart; loaded after the active set.
	| { type: 'groups_loaded'; groups: SessionGroup[]; openGroup: string | null }
	// The modes saved before a restart; loaded before the active set, so sessions start in theirs.
	| { type: 'modes_loaded'; modes: Record<string, SessionModeEntry> }
	// The hand-overs delivered before a restart; isFresh: no record yet, so those listed now count
	// as delivered (they were, by the Voice OS before this one).
	| { type: 'hands_loaded'; delivered: Record<string, string>; isFresh: boolean };

export type Input = Action | Observation;

export interface Stamped {
	// The store stamps every input, so a browser replaying the same stamped inputs reaches the same state.
	seq: number;
	at: number;
	id: string;
	input: Input;
}

export type ServerMessage =
	// serverId: this server process. A tab that sees it change is talking to a restarted, possibly
	// newer Voice OS while still running the old page, and reloads.
	| { type: 'snapshot'; state: State; serverId?: string }
	| { type: 'input'; stamped: Stamped }
	// A dictation ended (released, or a press whose release never came): its words, as heard, go
	// into this tab's input alone, to send from there.
	| { type: 'dictation_kept'; text: string }
	// A dictation's words so far, to the tab that dictates alone; null when they stop showing.
	| { type: 'dictation_words'; text: string | null }
	// A dictation that could not run (no key, Soniox failed): that tab shows why and ends it.
	| { type: 'dictation_error'; message: string }
	| { type: 'error'; message: string };

export type ClientLogLevel = 'debug' | 'info' | 'warn' | 'error';

// Handled by the gateway alone, as connection state and logging: never the reducer's.
export type GatewayClientMessage =
	// The page's own facts into Voice OS's log (cat ≤ 40, msg ≤ 300 chars, fields ≤ 2 KB as JSON).
	{
		type: 'client_log';
		level: ClientLogLevel;
		cat: string;
		msg: string;
		fields?: Record<string, unknown>;
	};

export type ClientMessage =
	| { type: 'action'; action: Action }
	// Typed into the session on screen.
	| { type: 'utterance'; text: string }
	// A dictation: the press opens speech-to-text for this tab, its words come back as dictation_kept.
	| { type: 'ptt_start'; sampleRate?: number }
	| { type: 'ptt_stop' }
	// Throws away the dictation under way: nothing comes back.
	| { type: 'ptt_cancel' }
	// Debug only (VOICEOS_DEBUG_SPEECH=1): words taken as heard, for demos and screenshots.
	| { type: 'simulate_speech'; text: string; holdMs?: number }
	| GatewayClientMessage;

export type AppClientMessage = Exclude<ClientMessage, GatewayClientMessage>;
