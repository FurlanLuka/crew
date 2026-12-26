// How the tab opens where it should, pure. A fresh workspace opens where it starts; a kept one opens
// the address when it names another screen. The address root opens a session only when the
// workspace was made for that address (its roots are fixed then): any other session or task opens
// through the pane in play, by its ref, and with no pane to act on, Sessions opens instead.
import { SETUP_REF } from '../../../shared/machine-ref.js';
import type { Screen } from '../nav.js';
import { screenPath } from '../nav.js';
import { ROOT, rootOfScreen } from './registry.js';
import { openByRefActionOf } from './session-tools.js';

export type Opening =
	{ kind: 'root'; id: string } | { kind: 'action'; actionId: string; ref: string } | null;

interface OpeningParams {
	start: Screen;
	address: Screen | null;
	// The screen in play now, null when nothing is.
	inPlay: Screen | null;
	hasPane: boolean;
	// The session the workspace's address root opens.
	builtFor: string | null;
}

export const openingOf = ({
	start,
	address,
	inPlay,
	hasPane,
	builtFor,
}: OpeningParams): Opening => {
	const where = !hasPane
		? start
		: address && screenPath(address) !== screenPath(inPlay)
			? address
			: null;

	if (!where) {
		return null;
	}

	if (where.kind !== 'session' || where.ref === SETUP_REF) {
		return { kind: 'root', id: rootOfScreen(where) };
	}

	if (where.ref === builtFor) {
		return { kind: 'root', id: ROOT.address };
	}

	return hasPane
		? { kind: 'action', actionId: openByRefActionOf(where.ref), ref: where.ref }
		: { kind: 'root', id: ROOT.sessions };
};
