// The address the page was opened at, once it can be shown. A link, a notification above all, may name a
// session that is gone by the time it is tapped, or one crew does not list yet: it opens on nothing then,
// so the page says why and starts where it otherwise would.
import { useEffect, useRef, useState } from 'react';
import type { ApiSessionSummary, ApiTask } from '../../api/schema.js';
import { baseRef, isSetupRef, toLocalRef } from '../../shared/machine-ref.js';
import type { Screen } from './nav.js';
import { type Overview, useOsActions, useOverview } from './os-context.js';
import { type GoneRef, useGone } from './use-close-removed.js';
import { useIsLate } from './use-is-late.js';

// A crew that just started, or another machine's link, lists its sessions within this.
const LISTED_MS = 8_000;
// Waiting longer than this is said: a card kept from before looks as if the tap did nothing.
const SAID_MS = 1_200;

// left: another card was opened meanwhile, and stays.
type AddressState = { kind: 'open' | 'waiting' | 'left' } | { kind: 'missing'; words: string };

interface AddressParams {
	address: Screen | null;
	sessions: Pick<ApiSessionSummary, 'ref'>[];
	tasks: Pick<ApiTask, 'ref' | 'isClosed'>[];
	// The workstreams crew said it no longer has.
	gone: GoneRef[];
	isLate: boolean;
}

export const readAddress = ({
	address,
	sessions,
	tasks,
	gone,
	isLate,
}: AddressParams): AddressState => {
	const isListed = (ref: string) => sessions.some((session) => session.ref === ref);

	if (address?.kind !== 'session' || isSetupRef(address.ref) || isListed(address.ref)) {
		return { kind: 'open' };
	}

	const { ref } = address;
	const base = baseRef(ref);
	const name = toLocalRef(ref);

	if (tasks.some((task) => task.ref === ref && task.isClosed)) {
		return { kind: 'missing', words: `Task ${name} is closed.` };
	}

	const found = gone.find((each) => each.ref === base);

	if (found) {
		return {
			kind: 'missing',
			words:
				found.movedTo === null
					? `${name} is no longer in crew.`
					: `${toLocalRef(base)} is called ${toLocalRef(found.movedTo)} now. Open it from Sessions.`,
		};
	}

	if (!isLate) {
		return { kind: 'waiting' };
	}

	const why = isListed(base) ? '' : ' Its machine may be out of reach.';

	return { kind: 'missing', words: `Couldn't open ${name}: crew doesn't list it now.${why}` };
};

const missingOf = (address: Screen | null, { sessions }: Pick<Overview, 'sessions'>): string[] => {
	if (address?.kind !== 'session') {
		return [];
	}

	const base = baseRef(address.ref);

	return sessions.some((session) => session.ref === base) ? [] : [base];
};

export interface OpeningAddress {
	// null: Home, unless a screen was kept.
	screen: Screen | null;
	// Not known yet: nothing opens until it is.
	isWaiting: boolean;
}

// mainId: the card in play, null for none, undefined before the workspace is there.
export const useAddress = (
	address: Screen | null,
	mainId: string | null | undefined,
): OpeningAddress => {
	const overview = useOverview();
	const { toast } = useOsActions();
	// Settled once: a session that goes later is use-close-removed.ts's.
	const [settled, setSettled] = useState<AddressState | null>(null);
	const isAsking = settled === null;
	const gone = useGone(isAsking ? missingOf(address, overview) : []);
	const isLate = useIsLate(isAsking, LISTED_MS);
	const { sessions, tasks } = overview;
	const state = settled ?? readAddress({ address, sessions, tasks, gone, isLate });

	const isWaiting = state.kind === 'waiting';
	const isSaid = useIsLate(isWaiting, SAID_MS);
	const name = address?.kind === 'session' ? toLocalRef(address.ref) : '';
	const firstId = useRef<string | null | undefined>(undefined);

	useEffect(() => {
		if (isSaid) {
			toast(`Opening ${name} once crew lists it…`);
		}
	}, [isSaid, name, toast]);

	useEffect(() => {
		if (firstId.current === undefined) {
			firstId.current = mainId;
		}

		if (isWaiting && mainId !== undefined && mainId !== firstId.current) {
			setSettled({ kind: 'left' });
		}
	}, [isWaiting, mainId]);

	useEffect(() => {
		if (settled !== null || state.kind === 'waiting') {
			return;
		}

		setSettled(state);

		if (state.kind === 'missing') {
			toast(state.words);
		}
	}, [settled, state, toast]);

	return { screen: state.kind === 'open' ? address : null, isWaiting };
};
