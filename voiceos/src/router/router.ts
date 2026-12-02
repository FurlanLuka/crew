import type { Store } from '../state/store.js';
import { createLogger } from '../log.js';
import { canRun, isActive } from '../shared/active.js';
import { isTaskRef } from '../shared/machine-ref.js';
import { holdsTypedWords } from '../state/asks.js';
import { decideDelivery } from '../state/delivery.js';
import { readScreenRef } from '../state/helpers.js';

const log = createLogger('router');

/**
 * Typed text goes to the session on screen, and nowhere else: off a session's screen it is dropped.
 * An inactive session keeps the words in its queue and is activated, and its start sends them.
 */
export const routeTyped = (store: Store, text: string): void => {
	const trimmed = text.trim();
	const ref = readScreenRef(store.state);

	if (!trimmed) {
		return;
	}

	if (!ref || !store.state.sessions[ref]) {
		log.info('typed text with no session on screen: dropped', { chars: trimmed.length });

		return;
	}

	// What it waits on is answered with its buttons: typed words never approve, deny or cancel it.
	// A "by the way" still goes: it is asked aside, and the ask keeps waiting.
	if (holdsTypedWords(store.state, ref, trimmed)) {
		log.info('typed text while an ask is open: dropped', { ref, chars: trimmed.length });

		return;
	}

	// A task is never active: it runs while its workstream is known, and is never activated.
	if (isTaskRef(ref)) {
		if (!canRun(store.state, ref)) {
			log.info('typed text for a task whose workstream is gone: dropped', { ref });

			return;
		}
	} else if (!isActive(store.state, ref)) {
		log.info('words for an inactive session: queued and activated', { ref });
		store.dispatch({ type: 'send', ref, text: trimmed });
		store.dispatch({ type: 'activate', ref });

		return;
	}

	// Typing is writing to that Claude: it goes aside only when the developer says "by the way".
	const status = store.state.sessions[ref]?.status ?? 'stopped';
	const isAside = decideDelivery({ status, utterance: trimmed }) === 'aside';

	log.info('route', { to: ref, aside: isAside, chars: trimmed.length });
	store.dispatch({ type: 'send', ref, text: trimmed, ...(isAside ? { aside: true } : {}) });
};
