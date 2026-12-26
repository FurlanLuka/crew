// GET /api/v1/workstreams/:ref/servers/:name/logs: a dev server's last log lines, read by crew on the
// workstream's own machine (the page's command door, through its link when that is a remote).
import { z } from 'zod';
import type { RunSetupCommand } from '../crew/api.js';
import { readReply } from '../crew/task-effects.js';
import { readMachine, toLocalRef } from '../shared/machine-ref.js';
import { isReachable } from '../shared/machines.js';
import type { State } from '../shared/protocol.js';
import { isWorkstream } from './read.js';
import { ApiFailure, parseJson } from './request.js';
import type { ApiDevLogs } from './schema.js';

const devLogsReplySchema = z.object({ lines: z.array(z.string()) });

interface ReadDevLogsParams {
	state: State;
	// Without it the logs answer 503.
	runCrew: RunSetupCommand | undefined;
	workstream: string;
	server: string;
	lines: number;
}

export const readDevLogs = async ({
	state,
	runCrew,
	workstream,
	server,
	lines,
}: ReadDevLogsParams): Promise<ApiDevLogs> => {
	if (!isWorkstream(state, workstream)) {
		throw new ApiFailure('WORKSTREAM_NOT_FOUND', `There is no workstream ${workstream}.`);
	}

	if (!isReachable(state, workstream)) {
		throw new ApiFailure('UNAVAILABLE', `${workstream} is on a machine out of reach.`);
	}

	if (!runCrew) {
		throw new ApiFailure('UNAVAILABLE', 'crew is not available here');
	}

	const reply = readReply(
		await runCrew(readMachine(workstream), {
			type: 'dev_logs',
			ref: toLocalRef(workstream),
			server,
			lines,
		}),
	);

	if (!reply.ok) {
		throw new ApiFailure('CREW_FAILED', reply.error ?? 'crew failed');
	}

	const parsed = devLogsReplySchema.safeParse(parseJson(reply.stdout)?.value);

	if (!parsed.success) {
		throw new ApiFailure('CREW_FAILED', 'crew answered something other than a log');
	}

	return { workstream, server, lines: parsed.data.lines };
};
