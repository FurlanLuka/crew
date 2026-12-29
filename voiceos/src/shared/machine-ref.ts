// A session on another machine is known by its ref there, prefixed with the machine's id:
// "vm1:store-front/wrk1". crew never allows ':' in a workspace or worktree name, so the prefix
// cannot be confused with a local ref, and an ask id ("ask-<ref>-…") takes the same prefix.
// A task's session is its workstream's ref and the task's number: "vm1:store-front/wrk1#3"
// (crew never allows '#' in a name either).

// The setup session's ref (sessions/setup-session.ts re-exports it for the server side). Its
// conversation is filed under this word, so a new one would lose Setup's history.
export const SETUP_REF = 'setup';

// The id used in views for this Mac's own sessions: never a machine id (crew's MachineIDFor refuses it).
export const LOCAL_MACHINE = 'local';

// What `crew server logs --machine=main` names: never a machine id either.
export const MAIN_MACHINE = 'main';

const SEPARATOR = ':';
const TASK_MARK = '#';

export interface RefParts {
	// null: this Mac.
	machine: string | null;
	// The ref as the machine that runs the session knows it (a task's keeps its #n).
	local: string;
	workspace: string;
	// '' for the setup session; never the #n.
	worktree: string;
	// A task session's number; null for every other session.
	task: number | null;
}

const readTaskNumber = (text: string): number | null => {
	const n = Number(text);

	return Number.isInteger(n) && n > 0 ? n : null;
};

export const splitRef = (ref: string): RefParts => {
	const at = ref.indexOf(SEPARATOR);
	const machine = at < 0 ? null : ref.slice(0, at);
	const local = at < 0 ? ref : ref.slice(at + 1);
	const mark = local.lastIndexOf(TASK_MARK);
	const task = mark < 0 ? null : readTaskNumber(local.slice(mark + 1));
	const path = task === null ? local : local.slice(0, mark);
	const [workspace = '', worktree = ''] = path.split('/');

	return { machine, local, workspace, worktree, task };
};

// The workstream a ref is of: a task's ref without its #n, any other ref as it is. Everything keyed
// by workstream — crew's ref, dev servers, per-ref files — goes through it.
export const baseRef = (ref: string): string => {
	const { machine, local, task } = splitRef(ref);

	return task === null ? ref : joinRef(machine, local.slice(0, local.lastIndexOf(TASK_MARK)));
};

export const isTaskRef = (ref: string): boolean => splitRef(ref).task !== null;

export const taskNumberOf = (ref: string): number | null => splitRef(ref).task;

// A task's session ref from its workstream's ref (machine prefix kept) and its number.
export const toTaskRef = (workstream: string, n: number): string =>
	`${baseRef(workstream)}${TASK_MARK}${n}`;

export const joinRef = (machine: string | null, local: string): string =>
	machine ? `${machine}${SEPARATOR}${local}` : local;

// A session's ref from the machine a view is on: LOCAL_MACHINE means this Mac, unprefixed.
export const refOn = (machine: string, local: string): string =>
	machine === LOCAL_MACHINE ? local : joinRef(machine, local);

// Works on refs and on ask ids alike: the prefix is always outermost.
export const machineOf = (refOrId: string): string | null => splitRef(refOrId).machine;

export const toLocalRef = (refOrId: string): string => splitRef(refOrId).local;

export const isSetupRef = (ref: string): boolean => splitRef(ref).local === SETUP_REF;

// Another machine's own setup session. The Crew session is this Mac's and works for every machine, so
// a remote's never runs or shows.
export const isRemoteSetupRef = (ref: string): boolean =>
	isSetupRef(ref) && machineOf(ref) !== null;

// A plain Claude session (crew chat): chat/<id>. crew reserves the workspace name, so no worktree
// ref looks like one.
export const CHAT_WORKSPACE = 'chat';

export const isChatRef = (ref: string): boolean => splitRef(ref).workspace === CHAT_WORKSPACE;

// Which sessions a changelog is kept for: Crew's own and plain chats have no workstream.
export const hasChangelog = (ref: string): boolean => !isSetupRef(ref) && !isChatRef(ref);

// Where a session lives, for views: LOCAL_MACHINE for this Mac.
export const readMachine = (ref: string): string => machineOf(ref) ?? LOCAL_MACHINE;
