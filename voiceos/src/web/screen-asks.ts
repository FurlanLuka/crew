import type { PendingAsk, State } from '../shared/protocol.js';

// What one session waits on, whoever draws it: Set up's chat reads its setup session's ask here.
export const readSessionAsk = (state: State, ref: string): PendingAsk | null =>
	state.asks.find((ask) => ask.ref === ref) ?? null;
