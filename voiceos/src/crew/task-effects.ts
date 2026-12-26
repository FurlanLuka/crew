// The reducer's task and tool commands, run: each on its workstream's machine through the page's command door
// (a remote's link runs it there), its result reported back as crew_task_done. Tools are this
// machine's: listed again on refresh_tools and with every worktree refresh (the poll included), so
// a tool added with crew tool add outside the page shows without a restart.
import { createLogger } from '../log.js';
import { LOCAL_MACHINE, readMachine } from '../shared/machine-ref.js';
import type { Observation } from '../shared/protocol.js';
import type { ToolInfo } from '../shared/tasks.js';
import type { Effect } from '../state/reducer.js';
import type { RunSetupCommand, SetupReply } from './api.js';
import { readCrewReason } from './reason.js';

const log = createLogger('tasks');

export interface CreateTaskEffectsParams {
	runSetupCommand: RunSetupCommand;
	dispatch: (input: Observation) => void;
	listTools: () => Promise<ToolInfo[]>;
}

// What a reply says, as crew_task_done carries it. Pure.
export const readReply = (
	reply: SetupReply,
): { ok: boolean; stdout: string; error: string | null } => {
	if (reply.kind === 'failed') {
		return { ok: false, stdout: '', error: reply.error };
	}

	if (reply.kind === 'started') {
		return { ok: true, stdout: '', error: null };
	}

	const { code, stdout, stderr } = reply.result;

	return code === 0
		? { ok: true, stdout, error: null }
		: { ok: false, stdout, error: readCrewReason(stderr, code) };
};

export const createTaskEffects = ({
	runSetupCommand,
	dispatch,
	listTools,
}: CreateTaskEffectsParams) => {
	// What was dispatched last: an unchanged listing is not sent again on every poll.
	let listed: string | null = null;

	const refreshTools = async (): Promise<void> => {
		try {
			const tools = await listTools();
			const text = JSON.stringify(tools);

			if (text !== listed) {
				listed = text;
				dispatch({ type: 'tools', tools });
			}
		} catch (error) {
			// An older crew has no tools: none, never a broken page.
			log.debug('tools not listed', { error: String(error) });
		}
	};

	return async (effect: Effect): Promise<void> => {
		if (effect.type === 'refresh_tools' || effect.type === 'refresh_worktrees') {
			return refreshTools();
		}

		if (effect.type !== 'crew_task') {
			return;
		}

		const machine = effect.ref ? readMachine(effect.ref) : LOCAL_MACHINE;
		const reply = await runSetupCommand(machine, effect.command).catch(
			(error: unknown): SetupReply => ({ kind: 'failed', reason: 'offline', error: String(error) }),
		);
		const read = readReply(reply);

		// The command's type and machine only: titles, bodies and prompts are the developer's.
		log.info('crew task', { type: effect.command.type, machine, ok: read.ok });
		dispatch({
			type: 'crew_task_done',
			id: effect.id,
			ref: effect.ref,
			ok: read.ok,
			stdout: read.stdout,
			error: read.error,
			next: effect.next,
		});
	};
};
