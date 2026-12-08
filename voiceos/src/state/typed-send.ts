// Typed words for one session, as the page's box and the chat API send them: the one rule both
// follow (router/router.ts routeTyped, api/act.ts). Pure.
import { canRun, isActive } from '../shared/active.js';
import { isSetupRef, isTaskRef } from '../shared/machine-ref.js';
import { isReachable } from '../shared/machines.js';
import type { Input, State } from '../shared/protocol.js';
import { holdsTypedWords } from './asks.js';
import { decideDelivery } from './delivery.js';

export type TypedSendRefusal = 'empty' | 'no_session' | 'ask_waiting' | 'task_gone';

// isQueued: the words wait in the session's queue, until its machine is back or its start (the
// activate that comes with them) sends them.
export type TypedSendPlan =
	| { ok: true; inputs: Input[]; isQueued: boolean }
	| { ok: false; reason: TypedSendRefusal };

export const planTypedSend = (state: State, ref: string, raw: string): TypedSendPlan => {
	const text = raw.trim();

	if (!text) {
		return { ok: false, reason: 'empty' };
	}

	const session = Object.hasOwn(state.sessions, ref) ? state.sessions[ref] : undefined;

	if (!session) {
		return { ok: false, reason: 'no_session' };
	}

	// What it waits on is answered with its buttons: typed words never approve, deny or cancel it.
	// A "by the way" still goes: it is asked aside, and the ask keeps waiting.
	if (holdsTypedWords(state, ref, text)) {
		return { ok: false, reason: 'ask_waiting' };
	}

	// A task is never active: it runs while its workstream is known, and is never activated.
	if (isTaskRef(ref) && !canRun(state, ref)) {
		return { ok: false, reason: 'task_gone' };
	}

	// Typing is writing to that Claude: it goes aside only when the developer says "by the way".
	const isAside = decideDelivery({ status: session.status, utterance: text }) === 'aside';
	const send: Input = { type: 'send', ref, text, ...(isAside ? { aside: true as const } : {}) };

	// A workstream's session out of the active set is activated, and its start sends the words. A
	// setup session runs for Set up's chat and is never in the set.
	if (!isTaskRef(ref) && !isSetupRef(ref) && !isActive(state, ref)) {
		return { ok: true, inputs: [send, { type: 'activate', ref }], isQueued: true };
	}

	return { ok: true, inputs: [send], isQueued: !isReachable(state, ref) };
};
