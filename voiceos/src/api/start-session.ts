// POST /api/v1/sessions: a plain Claude session (crew chat) in a folder on one machine. crew makes it
// there; its ref is then activated, held until that machine lists it.
import { z } from 'zod';
import type { RunSetupCommand } from '../crew/api.js';
import { readReply } from '../crew/task-effects.js';
import { CHAT_WORKSPACE, LOCAL_MACHINE, refOn } from '../shared/machine-ref.js';
import { isMachineReachable, readMachineTitle } from '../shared/machines.js';
import type { State } from '../shared/protocol.js';
import { findNamedRef, toSessionName } from '../state/names.js';
import { normalizeName } from '../state/refs.js';
import { ApiFailure, parseJson } from './request.js';

const addedSchema = z.object({ id: z.string().min(1) });

interface StartSessionParams {
	state: State;
	// Without it sessions cannot be made: 503.
	runCrew: RunSetupCommand | undefined;
	machine: string;
	dir?: string | undefined;
	name?: string | undefined;
	// The names of the sessions being made now, normalized: held here while this one is.
	names: Set<string>;
}

export const addPlainSession = async ({
	state,
	runCrew,
	machine,
	dir,
	name: rawName = '',
	names,
}: StartSessionParams): Promise<string> => {
	const name = toSessionName(rawName);

	if (machine !== LOCAL_MACHINE && !isMachineReachable(state, machine)) {
		throw new ApiFailure('UNAVAILABLE', `${readMachineTitle(state, machine)} is out of reach.`);
	}

	const key = normalizeName(name);

	if (name && !key) {
		throw new ApiFailure('INVALID_BODY', 'A name needs a letter or a digit.');
	}

	if (name && (findNamedRef(state, name) || names.has(key))) {
		throw new ApiFailure('NAME_TAKEN', `A session is already called ${name}.`);
	}

	if (!runCrew) {
		throw new ApiFailure('UNAVAILABLE', 'crew is not available here');
	}

	names.add(key);

	const reply = readReply(
		await runCrew(machine, {
			type: 'chat_add',
			...(dir ? { dir } : {}),
			...(name ? { name } : {}),
		}).finally(() => names.delete(key)),
	);

	if (!reply.ok) {
		throw new ApiFailure('CREW_FAILED', reply.error ?? 'crew failed');
	}

	const added = addedSchema.safeParse(parseJson(reply.stdout)?.value);

	if (!added.success) {
		throw new ApiFailure('CREW_FAILED', 'crew answered something other than a session');
	}

	return refOn(machine, `${CHAT_WORKSPACE}/${added.data.id}`);
};
