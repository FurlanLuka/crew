import type { Store } from '../state/store.js';
import { createLogger } from '../log.js';
import { readScreenRef } from '../state/helpers.js';
import { planTypedSend, type TypedSendRefusal } from '../state/typed-send.js';

const log = createLogger('router');

const DROPPED: Record<TypedSendRefusal, string> = {
	empty: 'blank typed text: dropped',
	no_session: 'typed text with no session on screen: dropped',
	ask_waiting: 'typed text while an ask is open: dropped',
	task_gone: 'typed text for a task whose workstream is gone: dropped',
};

/**
 * Typed text goes to the session on screen, and nowhere else: off a session's screen it is dropped.
 * An inactive session keeps the words in its queue and is activated, and its start sends them.
 */
export const routeTyped = (store: Store, text: string): void => {
	const ref = readScreenRef(store.state);
	const plan = ref ? planTypedSend(store.state, ref, text) : null;

	if (!plan?.ok) {
		const reason = plan?.reason ?? (text.trim() ? 'no_session' : 'empty');

		if (reason !== 'empty') {
			log.info(DROPPED[reason], { ref, chars: text.trim().length });
		}

		return;
	}

	log.info('route', {
		to: ref,
		aside: plan.inputs.some((input) => input.type === 'send' && input.aside === true),
		queued: plan.isQueued,
		chars: text.trim().length,
	});

	for (const input of plan.inputs) {
		store.dispatch(input);
	}
};
