// What waits on the developer, pure: the rules Home's list (web/os/needs.ts) and a phone's notifications
// (push/push-needs.ts) share. The phone's leaves some of Home's out on purpose, said at its top.
import type { ApiMachine, ApiSessionSummary, ApiTask } from './schema.js';

// This Mac is always in reach; another machine only while connected.
export const isOffline = (
	machines: Pick<ApiMachine, 'id' | 'status'>[],
	id: string | null,
): boolean => id !== null && machines.find((machine) => machine.id === id)?.status !== 'connected';

// Its Claude should be running: an active session, a task's, and Setup. Any other is stopped on purpose.
export const isMeantToRun = (session: Pick<ApiSessionSummary, 'kind' | 'isActive'>): boolean =>
	session.isActive || session.kind === 'task' || session.kind === 'setup';

// Why its Claude stopped by itself, while it should be running; null when it did not.
export const crashOf = (
	session: Pick<ApiSessionSummary, 'kind' | 'isActive' | 'status' | 'error'>,
): string | null => (session.status === 'stopped' && isMeantToRun(session) ? session.error : null);

// What its last turn ended by asking; null once it is at work again, whatever it asked before.
export const openQuestionOf = (
	session: Pick<ApiSessionSummary, 'status' | 'needsUser'>,
): ApiSessionSummary['needsUser'] => (session.status === 'idle' ? session.needsUser : null);

// A task handed over is the main session's work now: it waits on no one here.
export const isTaskNeedingYou = (
	task: Pick<ApiTask, 'isClosed' | 'isHanded' | 'status'>,
): boolean => !task.isClosed && !task.isHanded && task.status === 'needs_you';
