import { COMMAND_TTL_MS } from '../shared/protocol.js';
import type { Store } from './store.js';

type SetTimer = (run: () => void, ms: number) => unknown;

/** The reducer's timers: a held command, a request between sessions and its Allow each lapse. */
export const connectTimers = (store: Store, setTimer: SetTimer = setTimeout): void => {
	store.onEffect((effect) => {
		switch (effect.type) {
			case 'expire_peer':
				setTimer(() => store.dispatch({ type: 'peer_expired', key: effect.key }), effect.ms);

				return;
			case 'expire_command':
				setTimer(
					() => store.dispatch({ type: 'command_expired', askId: effect.askId }),
					COMMAND_TTL_MS,
				);

				return;
		}
	});
};
