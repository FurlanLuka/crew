// How the phone moves between screens, as a native app does: how deep a screen is, which way a
// change of screen slides, and whether a swipe from the left edge goes back.
import { isTaskRef } from '../shared/machine-ref.js';
import type { State, View } from '../shared/protocol.js';
import { readParentView } from './workstream.js';

// Home is the root; Settings and a machine's page one level in; a workstream one deeper when it was
// opened from a machine's page (back returns there), else one; a task one below its workstream.
export const readDepth = (view: View): number => {
	switch (view.kind) {
		case 'active':
			return 0;
		case 'session':
			return isTaskRef(view.ref) ? 2 : view.from === 'active' ? 1 : 2;
		default:
			return 1;
	}
};

export const readViewKey = (view: View): string =>
	view.kind === 'session'
		? `session:${view.ref}`
		: view.kind === 'activate'
			? `activate:${view.machine ?? ''}`
			: view.kind;

export type Transition = 'push' | 'pop' | null;

// Deeper slides in from the right, back from the left; a sideways move (one session to another) just
// shows, as a tab change does.
export const readTransition = (previous: View, next: View): Transition => {
	if (readViewKey(previous) === readViewKey(next)) {
		return null;
	}

	const from = readDepth(previous);
	const to = readDepth(next);

	return to > from ? 'push' : to < from ? 'pop' : null;
};

// The screen one level up: what the top bar's back, the edge swipe and the phone's back gesture all
// go to.
export const readBackView = (state: State): View | null =>
	readDepth(state.view) === 0 ? null : readParentView(state);

// Only a touch that starts at the very edge can be a back swipe; inside, it scrolls or taps.
export const EDGE_PX = 24;

interface SwipeMove {
	dx: number;
	dy: number;
}

// Mostly sideways and to the right: the screen follows the finger. Mostly vertical: a scroll, left
// alone for good.
export const decideSwipeStart = ({ dx, dy }: SwipeMove): 'track' | 'scroll' | 'wait' => {
	if (Math.abs(dx) < 8 && Math.abs(dy) < 8) {
		return 'wait';
	}

	return dx > 0 && Math.abs(dx) > Math.abs(dy) * 1.2 ? 'track' : 'scroll';
};

interface SwipeEnd {
	dx: number;
	// px per ms at the moment of letting go.
	velocity: number;
	width: number;
}

// Past a third of the screen, or flicked: back. Otherwise the screen springs home.
export const decideSwipeEnd = ({ dx, velocity, width }: SwipeEnd): 'back' | 'cancel' =>
	dx > width / 3 || (velocity > 0.5 && dx > 30) ? 'back' : 'cancel';

// A screen the phone moved to before the server said so: shown at once, so a tap or a swipe never
// waits on the round trip. Each move the server has yet to answer is a key in `expected`, in order:
// quick moves (a tap, then back) stay on the last one while the answers come in one by one. The
// server always wins: a view it reaches that the phone didn't ask for drops the pending one, and a
// move it never answers is dropped after PENDING_MS (usePendingView's timer).
export const PENDING_MS = 3_000;

export interface PendingView {
	view: View;
	expected: string[];
}

// A move to `view` while the server shows `serverKey`. Moving to where it already is, or will be,
// adds nothing to wait for.
export const addPending = (
	pending: PendingView | null,
	view: View,
	serverKey: string,
): PendingView | null => {
	const expected = pending?.expected ?? [];
	const key = readViewKey(view);

	if (key === (expected.at(-1) ?? serverKey)) {
		return expected.length > 0 ? { view, expected } : null;
	}

	return { view, expected: [...expected, key] };
};

// The server's view changed to `serverKey`: the next answer it was waiting for, or something else.
export const advancePending = (
	pending: PendingView | null,
	serverKey: string,
): PendingView | null => {
	if (!pending || pending.expected[0] !== serverKey) {
		return null;
	}

	const expected = pending.expected.slice(1);

	return expected.length > 0 ? { ...pending, expected } : null;
};

export const readShownView = (pending: PendingView | null, serverView: View): View =>
	pending && pending.expected.length > 0 ? pending.view : serverView;
