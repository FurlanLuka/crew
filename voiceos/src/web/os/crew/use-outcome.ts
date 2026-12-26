// What came of an add that can take a while (a clone, a pull): its card opens what was made, and once
// that card is closed or replaced, a toast says it instead.
import { useCallback, useEffect, useRef } from 'react';
import { type CrewReply, describeRefusal, isOk } from '../../crew/api.js';
import { useOsActions } from '../os-context.js';

interface Outcome {
	reply: CrewReply;
	name: string;
	open: () => void;
}

export const useOutcome = (): ((outcome: Outcome) => void) => {
	const { toast } = useOsActions();
	const isShown = useRef(false);

	useEffect(() => {
		isShown.current = true;

		return () => {
			isShown.current = false;
		};
	}, []);

	return useCallback(
		({ reply, name, open }) => {
			if (!isShown.current) {
				toast(
					isOk(reply) ? `Added ${name}` : `${name} was not added: ${describeRefusal(reply)}`,
					isOk(reply) ? 'good' : 'needs',
				);
			} else if (isOk(reply)) {
				open();
			}
		},
		[toast],
	);
};
