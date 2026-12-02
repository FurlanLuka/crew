// What a task session's file tools may write: only its own folder (its scratch copy, or a repo-less
// workstream's folder), read as the file system resolves it — symlinks and .. followed — so a path
// that only looks inside never passes. Claude Code's own plan files stay writable: Plan mode writes
// one. The real checkouts are the main session's. Like task-shell.ts, a nudge that keeps the task on
// its copy, not a security boundary: Bash can still write anywhere it is not caught.
import { realpathSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, resolve, sep } from 'node:path';

// Claude Code's file-writing tools and where each names its file. MultiEdit is an older CLI's.
const WRITE_TOOLS: Record<string, 'file_path' | 'notebook_path'> = {
	Edit: 'file_path',
	MultiEdit: 'file_path',
	Write: 'file_path',
	NotebookEdit: 'notebook_path',
};

export const WRITE_TOOL_MATCHER = Object.keys(WRITE_TOOLS).join('|');

export const describeEditRefusal = (folder: string, path: string): string =>
	`Not in a task: it edits only its own folder, ${folder}. ${path} is outside it (the real checkouts are the main session's): make the change in your copy, or ask the main session with ask_main.`;

// The path a write tool names, or null for any other tool. Pure.
export const readWriteTarget = (toolName: string, input: unknown): string | null => {
	const key = WRITE_TOOLS[toolName];
	const value = key ? (input as Record<string, unknown> | undefined)?.[key] : undefined;

	return typeof value === 'string' && value ? value : null;
};

// Whether path is root or under it, both already resolved. Pure.
export const isInside = (path: string, root: string): boolean =>
	path === root || path.startsWith(root.endsWith(sep) ? root : `${root}${sep}`);

// A path as the file system resolves it: the deepest part that exists through realpath, the rest
// (a file the tool is about to create) joined on. A missing folder never hides a symlink above it.
export const resolveReal = (path: string): string => {
	const missing: string[] = [];
	let at = resolve(path);

	for (;;) {
		try {
			return join(realpathSync(at), ...missing.reverse());
		} catch {
			const parent = dirname(at);

			if (parent === at) {
				return resolve(path);
			}

			missing.push(basename(at));
			at = parent;
		}
	}
};

export interface EditGuard {
	// The task's own folder: what the message names.
	folder: string;
	// Every folder it may write in, the task's first.
	allowed: string[];
}

// Why a write tool's call is refused, or null when it writes inside an allowed folder. A relative
// path is read against the task's folder, where its Claude runs.
export const refuseEdit = (guard: EditGuard, toolName: string, input: unknown): string | null => {
	const target = readWriteTarget(toolName, input);

	if (target === null) {
		return null;
	}

	const real = resolveReal(isAbsolute(target) ? target : join(guard.folder, target));
	const isAllowed = guard.allowed.some((root) => isInside(real, resolveReal(root)));

	return isAllowed ? null : describeEditRefusal(guard.folder, target);
};
