// The address the page was opened at, once it can be shown. A link, a notification above all, may name a
// session that is gone by the time it is tapped, or one crew does not list yet: it opens on nothing then,
// so the page says why and starts where it otherwise would.
import { useEffect, useState } from 'react';
import type { ApiSessionSummary, ApiTask } from '../../api/schema.js';
import { baseRef, isSetupRef, isTaskRef, toLocalRef } from '../../shared/machine-ref.js';
import type { Screen } from './nav.js';
import { type Overview, useOsActions, useOverview } from './os-context.js';
import { type GoneRef, useGone } from './use-close-removed.js';
import { useIsLate } from './use-is-late.js';

// A crew that just started, or another machine's link, lists its sessions within this.
const LISTED_MS = 8_000;

type AddressState = { kind: 'open' | 'waiting' } | { kind: 'missing'; words: string };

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

	// Tasks are listed with their workstream.
	if (isTaskRef(ref) && isListed(base)) {
		const isClosed = tasks.some((task) => task.ref === ref && task.isClosed);

		return {
			kind: 'missing',
			words: isClosed ? `Task ${name} is closed.` : `Task ${name} is no longer in crew.`,
		};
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

	return isLate
		? {
				kind: 'missing',
				words: `Couldn't open ${name}: crew doesn't list it now. Its machine may be out of reach.`,
			}
		: { kind: 'waiting' };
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

export const useAddress = (address: Screen | null): OpeningAddress => {
	const overview = useOverview();
	const { toast } = useOsActions();
	// Settled once: a session that goes later is use-close-removed.ts's.
	const [settled, setSettled] = useState<AddressState | null>(null);
	const isAsking = settled === null;
	const gone = useGone(isAsking ? missingOf(address, overview) : []);
	const isLate = useIsLate(isAsking, LISTED_MS);
	const { sessions, tasks } = overview;
	const state = settled ?? readAddress({ address, sessions, tasks, gone, isLate });

	useEffect(() => {
		if (settled !== null || state.kind === 'waiting') {
			return;
		}

		setSettled(state);

		if (state.kind === 'missing') {
			toast(state.words);
		}
	}, [settled, state, toast]);

	return { screen: state.kind === 'open' ? address : null, isWaiting: state.kind === 'waiting' };
};
