// Whether a newer crew is out, for the Updates row.
import { useEffect, useState } from 'react';
import { LOCAL_MACHINE } from '../../../shared/machine-ref.js';
import { isOk, runCrew } from '../../crew/api.js';
import { describeUpdate, type UpdateCheck, type UpdateState } from '../../crew/settings.js';
import {
	keepUpdateCheck,
	needsUpdateCheck,
	readUpdateCheck,
	watchUpdateCheck,
} from '../../crew/update-check.js';
import { useOsActions } from '../os-context.js';

export const useUpdateState = (): UpdateState | null => {
	const { serverVersion } = useOsActions();
	const [check, setCheck] = useState(readUpdateCheck);

	useEffect(() => watchUpdateCheck(setCheck), []);

	useEffect(() => {
		if (!needsUpdateCheck()) {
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
