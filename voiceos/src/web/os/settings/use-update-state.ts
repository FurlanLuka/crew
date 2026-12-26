// Whether a newer crew is out, for the Updates row. crew asks its release page each time, so one answer
// serves every opening of Settings for an hour. The Updates card asks for itself and leaves its answer
// here, so the row never says a release is out that was just installed.
import { useEffect, useState } from 'react';
import { LOCAL_MACHINE } from '../../../shared/machine-ref.js';
import { isOk, runCrew } from '../../crew/api.js';
import { describeUpdate, type UpdateCheck, type UpdateState } from '../../crew/settings.js';
import { useOsActions } from '../os-context.js';

const FRESH_MS = 60 * 60_000;

let last: { at: number; check: UpdateCheck } | null = null;
const listeners = new Set<(check: UpdateCheck) => void>();

export const keepUpdateCheck = (check: UpdateCheck): void => {
	last = { at: Date.now(), check };

	for (const listen of listeners) {
		listen(check);
	}
};

export const useUpdateState = (): UpdateState | null => {
	const { serverVersion } = useOsActions();
	const [check, setCheck] = useState<UpdateCheck | null>(last?.check ?? null);

	useEffect(() => {
		listeners.add(setCheck);

		return () => {
			listeners.delete(setCheck);
		};
	}, []);

	useEffect(() => {
		if (last && Date.now() - last.at < FRESH_MS) {
			return;
		}

		void runCrew(LOCAL_MACHINE, { type: 'update_check' }).then((reply) => {
			if (isOk(reply) && reply.json) {
				keepUpdateCheck(reply.json as UpdateCheck);
			}
		});
	}, []);

	return check ? describeUpdate(check, serverVersion) : null;
};
